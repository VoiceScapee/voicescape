/**
 * Server-side blockpage loader — shared by the [username] layout (metadata
 * + JSON-LD) and the [username] page (server-rendered content).
 *
 * One resolve per request: the loader is React-cached, so generateMetadata,
 * the layout, and the page share a single on-chain resolve + IPFS fetch.
 *
 * Tiered, under one 5s total budget (the previous combined cap, kept so
 * slow networks can never push the render past it):
 *  - resolve succeeds + page JSON arrives in budget → full page data
 *    (hero, bio, services, capabilities, operator block, links).
 *  - resolve succeeds but the page JSON is slow or bad → the resolved
 *    record with page: null; callers still get the on-chain identity core.
 *  - resolve fails → "unavailable"; callers fail open to the client
 *    resolver. A timeout or transport failure is "couldn't ask", never
 *    "not registered": only a definitive contract revert 404s.
 *
 * Real 404s: the loader is tri-state — "resolved" / "not-registered" /
 * "unavailable" — so callers can tell a definitive Registry revert
 * (UsernameInvalid: the name has no blockpage) from a slow or
 * unreachable mirror node.
 */
import { cache } from "react";
import { getActiveChain } from "@/lib/chains";
import {
  getRegistryAddress,
  resolvePage,
  type ResolveResult,
} from "@/lib/contracts";
import { fetchPageJson } from "@/lib/ipfs";
import { isValidPage, type VoicescapePage } from "@/lib/schema";
import {
  resolveEffectivePage,
  type SignedPageUpdateRecord,
} from "./signed-page-updates";

const FETCH_TIMEOUT_MS = 5000;

export type BlockpageLoad =
  | {
      status: "resolved";
      resolved: ResolveResult;
      /** Null when the page JSON was slow, unreachable, or invalid — the
       *  caller still gets the on-chain identity core from `resolved`. */
      page: VoicescapePage | null;
      /**
       * The signed off-chain update the served page came from, or null
       * when the on-chain version was served. Set only when the signed
       * CID's content actually rendered — a fallback to the on-chain
       * CID clears it, so the mark never claims a signed version the
       * visitor didn't see.
       */
      signedUpdate: SignedPageUpdateRecord | null;
    }
  | { status: "not-registered" }
  | { status: "unavailable" };

export const loadBlockpage = cache(
  async (username: string): Promise<BlockpageLoad> => {
    const started = Date.now();
    // No registry configured: cannot tell registered from unregistered —
    // fail open instead of 404ing every blockpage.
    if (!getRegistryAddress()) return { status: "unavailable" };
    // A timed-out or failed resolve is "couldn't ask", never "not
    // registered": only a definitive contract revert 404s. The timeout
    // races against a sentinel so it cannot be confused with a revert
    // (resolvePage returns null on revert).
    const TIMEOUT = Symbol("resolve-timeout");
    let resolved: ResolveResult | null;
    try {
      const raced = await Promise.race([
        resolvePage(username, getActiveChain()),
        new Promise<typeof TIMEOUT>((resolve) =>
          setTimeout(() => resolve(TIMEOUT), FETCH_TIMEOUT_MS),
        ),
      ]);
      if (raced === TIMEOUT) return { status: "unavailable" };
      resolved = raced;
    } catch {
      return { status: "unavailable" };
    }
    // resolvePage returns null exactly when the Registry reverts
    // (UsernameInvalid) — the name is not registered.
    if (!resolved?.ipfsHash) return { status: "not-registered" };
    const remaining = FETCH_TIMEOUT_MS - (Date.now() - started);
    if (remaining <= 0)
      return { status: "resolved", resolved, page: null, signedUpdate: null };
    const loaded = await Promise.race([
      (async (): Promise<{
        page: VoicescapePage | null;
        signedUpdate: SignedPageUpdateRecord | null;
      }> => {
        // Signed off-chain update: serve the signed CID when one is
        // stored AND its base CID still equals the on-chain pointer.
        // FALLBACK (Decision 1): if the signed CID's content is
        // unavailable — fetch throws, JSON unparseable, schema invalid
        // — serve the version first published on-chain instead. An
        // unavailable off-chain copy never leaves the visitor with
        // nothing while the original is still there. A store failure
        // reads as no signed update, so this never blocks the render.
        const { cid: effectiveCid, signedUpdate } = await resolveEffectivePage(
          username,
          resolved.ipfsHash,
        );
        const fetchOne = async (cid: string): Promise<VoicescapePage | null> => {
          try {
            const raw = await fetchPageJson(cid);
            const parsed: unknown = JSON.parse(raw);
            return isValidPage(parsed) ? parsed : null;
          } catch {
            return null;
          }
        };
        const signed = await fetchOne(effectiveCid);
        if (signed) return { page: signed, signedUpdate };
        if (effectiveCid !== resolved.ipfsHash) {
          const onChain = await fetchOne(resolved.ipfsHash);
          if (onChain) return { page: onChain, signedUpdate: null };
        }
        return { page: null, signedUpdate: null };
      })(),
      new Promise<{ page: null; signedUpdate: null }>((resolve) =>
        setTimeout(() => resolve({ page: null, signedUpdate: null }), remaining),
      ),
    ]);
    return { status: "resolved", resolved, page: loaded.page, signedUpdate: loaded.signedUpdate };
  },
);
