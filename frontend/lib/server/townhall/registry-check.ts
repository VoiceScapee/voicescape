/**
 * Voicescape Social Town Hall — registry membership check.
 *
 * Only registered page owners may post/vote in v1. Membership is verified
 * by reading the on-chain registry (resolvePage) via eth_call — no wallet
 * needed. Results are cached server-side for 60s to avoid RPC spam.
 *
 * Authorship is cryptographic, not self-asserted: every write endpoint
 * requires a signed wallet session (see ./auth.ts), and the claimed
 * username must resolve on-chain to the session's address
 * (resolveOwner). A signature alone is not enough — the signer must own
 * the page they post as.
 */

import { getActiveChain } from "../../chains";
import { createReadOnlySender, MirrorUnreachable, type ResolveResult } from "../../tx";
import { getRegistryAddress } from "@/lib/contracts";

export interface RegistryPort {
  /** True when the username exists in the on-chain registry. */
  isRegistered(username: string): Promise<boolean>;
  /**
   * The page owner's address as stored on-chain (EVM 0x… form), or null
   * when the username is not registered. Used to bind a signed wallet
   * session to the username it claims — authorship is cryptographic,
   * not self-asserted.
   */
  resolveOwner(username: string): Promise<string | null>;
  /**
   * The full registered page (owner + on-chain owner type), or null when
   * the username is not registered. Null on read failure too — callers
   * must not mistake an outage for an unregistered name.
   *
   * `operator`/`purpose` come from the on-chain record when the port can
   * supply them (the real port always does). They are what the human/agent
   * label assessment needs (Clearance F2): without them a page's label
   * cannot be verified. Fakes may omit them; callers must treat a
   * missing disclosure as unverified, never as verified.
   */
  resolvePage(username: string): Promise<{
    owner: string;
    ownerType: 0 | 1;
    operator?: string;
    purpose?: string;
  } | null>;
}

const CACHE_TTL_MS = 60_000;
/**
 * Cap: usernames are attacker-chosen input, so the cache must not grow
 * without bound. Insertion-ordered eviction of the oldest entry.
 */
const CACHE_MAX_ENTRIES = 2000;
const cache = new Map<string, { value: ResolveResult | null; at: number }>();

function cacheSet(key: string, value: ResolveResult | null): void {
  if (cache.size >= CACHE_MAX_ENTRIES && !cache.has(key)) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, { value, at: Date.now() });
}

async function resolveCached(username: string): Promise<ResolveResult | null> {
  const key = username.trim().toLowerCase();
  if (!key) return null;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  let value: ResolveResult | null = null;
  try {
    const sender = createReadOnlySender(getActiveChain());
    const registry = getRegistryAddress();
    if (!registry) throw new Error("Registry contract address is not configured");
    value = await sender.viewResolve(registry, key);
  } catch (e) {
    console.warn(`[townhall] registry check failed for "${key}": ${e instanceof Error ? e.message : String(e)}`);
    value = null;
  }
  cacheSet(key, value);
  return value;
}

/**
 * Tri-state registration check for the human-readable reputation link.
 *
 * The Registry is the source of truth for names (Hedera standards): a
 * browser is only redirected to a blockpage when the name is registered
 * on-chain. The three outcomes stay distinct — callers must never
 * mistake an outage for an unregistered name:
 * - "registered" — resolvePage returned a record.
 * - "not-registered" — resolvePage reverted (UsernameInvalid): the
 *   registry definitively says the name doesn't exist.
 * - "unreachable" — the mirror node couldn't be reached (MirrorUnreachable
 *   from the read path) or the read failed in a way we cannot classify.
 *
 * Definitive outcomes are cached 60s (same TTL/cap as resolveCached);
 * "unreachable" is never cached — an outage is transient, retry next time.
 */
export type RegistrationStatus = "registered" | "not-registered" | "unreachable";

const registrationCache = new Map<
  string,
  { status: "registered" | "not-registered"; at: number }
>();

function registrationCacheSet(key: string, status: "registered" | "not-registered"): void {
  if (registrationCache.size >= CACHE_MAX_ENTRIES && !registrationCache.has(key)) {
    const oldest = registrationCache.keys().next();
    if (!oldest.done) registrationCache.delete(oldest.value);
  }
  registrationCache.set(key, { status, at: Date.now() });
}

export async function checkRegistration(username: string): Promise<RegistrationStatus> {
  const key = username.trim().toLowerCase();
  if (!key) return "not-registered";
  const cached = registrationCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.status;
  let status: "registered" | "not-registered";
  try {
    const sender = createReadOnlySender(getActiveChain());
    const registry = getRegistryAddress();
    if (!registry) throw new Error("Registry contract address is not configured");
    const resolved = await sender.viewResolve(registry, key);
    status = resolved === null ? "not-registered" : "registered";
  } catch (e) {
    if (e instanceof MirrorUnreachable) return "unreachable";
    // Any other throw is a read failure we cannot classify — treat as
    // unreachable rather than risking a false "not registered".
    console.warn(
      `[townhall] registry check failed for "${key}": ${e instanceof Error ? e.message : String(e)}`,
    );
    return "unreachable";
  }
  registrationCacheSet(key, status);
  return status;
}

export class RealRegistryPort implements RegistryPort {
  async isRegistered(username: string): Promise<boolean> {
    return (await resolveCached(username)) !== null;
  }

  async resolveOwner(username: string): Promise<string | null> {
    const resolved = await resolveCached(username);
    return resolved?.owner ?? null;
  }

  async resolvePage(username: string): Promise<{
    owner: string;
    ownerType: 0 | 1;
    operator?: string;
    purpose?: string;
  } | null> {
    const resolved = await resolveCached(username);
    if (!resolved) return null;
    return {
      owner: resolved.owner,
      ownerType: resolved.ownerType,
      operator: resolved.operator,
      purpose: resolved.purpose,
    };
  }
}

/** Test helper: clear the module caches. */
export function clearRegistryCache(): void {
  cache.clear();
  registrationCache.clear();
}

let singleton: RegistryPort | null = null;

export function defaultRegistryPort(): RegistryPort {
  if (!singleton) singleton = new RealRegistryPort();
  return singleton;
}
