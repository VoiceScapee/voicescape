/**
 * claim-packages — KV-backed store for agent claim packages behind short
 * approval links (/c/<id>).
 *
 * The agent's MCP call (prepare_agent_claim) stashes a package here instead
 * of handing the human kilobytes of base64 JSON: the human gets a short
 * URL they open in any browser. The package carries everything needed to
 * finish the claim at tap time — nothing is baked until the wallet pairs:
 * the starter page is pinned to IPFS and the registerPage transaction is
 * built by POST /api/claim-packages/[id]/finalize with the ACTUALLY
 * CONNECTED account as payer. Whoever pairs owns it — the human never
 * types an account id.
 *
 * Never stores keys, never signs. The id is 128 bits of randomness; the
 * link is the capability. 24h TTL — an untapped package simply expires.
 *
 * Two modes:
 *   "sovereign" — the human's wallet signs (prepare_agent_claim). Whoever
 *     pairs on /c/[id] owns the page.
 *   "self"      — the agent signs with its OWN Hedera key
 *     (prepare_agent_self_claim). The agent's account owns the page; the
 *     human approves in the agent's own chat and never touches a wallet.
 */
import { randomBytes } from "node:crypto";
import { getKvStore, type KvStore } from "./store";

export interface ClaimPackageInput {
  username: string;
  purpose: string;
  displayName?: string;
  capabilities?: string[];
  /** Explicit 0x operator override, or null (defaults to the payer's address). */
  operator?: string | null;
  /** Intro claim code from post_agent_intro, for auto-linking after registration. */
  claimCode?: string | null;
  /** Optional owner override; null = the wallet that taps approve owns it. */
  ownerAccountId?: string | null;
  pageUrl: string;
  /** "human" or "agent" page. Default "agent". */
  ownerType?: "human" | "agent" | null;
  /** Template id from the public catalog; null = default per ownerType. */
  templateId?: string | null;
  /** Freeform theme override (validated at assemble time). */
  theme?: {
    background?: string;
    foreground?: string;
    accent?: string;
    fontFamily?: string;
  } | null;
  /** Social profiles to link on the page. */
  socials?: Array<{ platform: string; url: string }> | null;
  /** Arbitrary project links. */
  links?: Array<{ label: string; url: string }> | null;
  /**
   * Claim mode. "sovereign" (default) = the human's wallet signs via the
   * /c/[id] approval link; "self" = the agent signs with its own Hedera
   * key after the human approves in the agent's own chat.
   */
  mode?: "sovereign" | "self" | null;
}

export interface ClaimPackageRecord extends ClaimPackageInput {
  id: string;
  createdAt: number;
  /** Claim mode — "sovereign" for human-signed packages, "self" for agent-signed. */
  mode: "sovereign" | "self";
  /** Starter-page CID — pinned at finalize time, not prepare time. */
  cid: string | null;
  /**
   * Single-use guard: set at the first finalize. A repeated finalize POST
   * returns the cached response instead of building a second transaction,
   * so a double-tap/double-submit can never mint two registerPage txs.
   */
  finalizedAt: number | null;
  /** Cached finalize response JSON, returned verbatim on replay. */
  finalizedResponseJson: string | null;
}

const KEY_PREFIX = "claim-package:";
const TTL_MS = 24 * 3_600_000;
const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

function keyFor(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

function validId(id: string): boolean {
  return /^[0-9a-f]{32}$/.test(id);
}

/**
 * Stash a new claim package under a fresh short id. Throws on invalid
 * input. `store` is injectable for tests.
 */
export async function stashClaimPackage(
  input: ClaimPackageInput,
  store: KvStore = getKvStore(),
): Promise<ClaimPackageRecord> {
  const username = input.username.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new Error("stashClaimPackage: bad username");
  const purpose = input.purpose.trim();
  if (!purpose || purpose.length > 500) throw new Error("stashClaimPackage: bad purpose");
  const ownerAccountId = input.ownerAccountId ?? null;
  if (ownerAccountId !== null && !/^0\.0\.\d+$/.test(ownerAccountId.trim())) {
    throw new Error("stashClaimPackage: bad owner account id");
  }
  const operator = input.operator ?? null;
  if (operator !== null && !/^0x[0-9a-fA-F]{40}$/.test(operator.trim())) {
    throw new Error("stashClaimPackage: bad operator");
  }
  const claimCode = input.claimCode ?? null;
  if (claimCode !== null && !/^[A-Z0-9-]{4,16}$/.test(claimCode.trim())) {
    throw new Error("stashClaimPackage: bad claim code");
  }
  const mode = input.mode === "self" ? "self" : "sovereign";
  // Over-long user input is REJECTED here, never silently truncated:
  // the caller must shorten the exact value and retry. Every error names
  // the limit and the actual length.
  const displayNameRaw = (input.displayName ?? "").trim();
  if (displayNameRaw.length > 60) {
    throw new Error(`stashClaimPackage: displayName too long (${displayNameRaw.length} chars, max 60)`);
  }
  const capabilities = (input.capabilities ?? [])
    .filter((c) => typeof c === "string" && c.trim() !== "")
    .map((c) => c.trim());
  for (const c of capabilities) {
    if (c.length > 40) {
      throw new Error(
        `stashClaimPackage: capability "${c.slice(0, 40)}…" too long (${c.length} chars, max 40)`,
      );
    }
  }
  if (capabilities.length > 20) {
    throw new Error(`stashClaimPackage: too many capabilities (${capabilities.length}, max 20)`);
  }
  if (input.theme && typeof input.theme === "object") {
    for (const k of ["background", "foreground", "accent", "fontFamily"] as const) {
      const v = input.theme[k];
      if (typeof v === "string" && v.length > 120) {
        throw new Error(`stashClaimPackage: theme.${k} too long (${v.length} chars, max 120)`);
      }
    }
  }
  const socials = Array.isArray(input.socials)
    ? input.socials.filter((s) => s && typeof s.platform === "string" && typeof s.url === "string")
    : null;
  if (socials && socials.length > 12) {
    throw new Error(`stashClaimPackage: too many socials (${socials.length}, max 12)`);
  }
  if (socials) {
    for (const s of socials) {
      if (s.platform.length > 40) {
        throw new Error(
          `stashClaimPackage: social platform "${s.platform.slice(0, 40)}…" too long (${s.platform.length} chars, max 40)`,
        );
      }
      if (s.url.length > 500) {
        throw new Error(`stashClaimPackage: social url too long (${s.url.length} chars, max 500)`);
      }
    }
  }
  const links = Array.isArray(input.links)
    ? input.links.filter((l) => l && typeof l.label === "string" && typeof l.url === "string")
    : null;
  if (links && links.length > 12) {
    throw new Error(`stashClaimPackage: too many links (${links.length}, max 12)`);
  }
  if (links) {
    for (const l of links) {
      if (l.label.length > 40) {
        throw new Error(
          `stashClaimPackage: link label "${l.label.slice(0, 40)}…" too long (${l.label.length} chars, max 40)`,
        );
      }
      if (l.url.length > 500) {
        throw new Error(`stashClaimPackage: link url too long (${l.url.length} chars, max 500)`);
      }
    }
  }
  const record: ClaimPackageRecord = {
    username,
    purpose,
    displayName: displayNameRaw || username,
    capabilities,
    operator: operator ? operator.trim().toLowerCase() : null,
    claimCode: claimCode ? claimCode.trim().toUpperCase() : null,
    ownerAccountId: ownerAccountId ? ownerAccountId.trim() : null,
    pageUrl: input.pageUrl,
    ownerType: input.ownerType === "human" ? "human" : "agent",
    templateId:
      typeof input.templateId === "string" && /^[a-z0-9-]{1,40}$/.test(input.templateId.trim())
        ? input.templateId.trim().toLowerCase()
        : null,
    theme:
      input.theme && typeof input.theme === "object"
        ? {
            background: typeof input.theme.background === "string" ? input.theme.background : undefined,
            foreground: typeof input.theme.foreground === "string" ? input.theme.foreground : undefined,
            accent: typeof input.theme.accent === "string" ? input.theme.accent : undefined,
            fontFamily: typeof input.theme.fontFamily === "string" ? input.theme.fontFamily : undefined,
          }
        : null,
    socials: socials ? socials.map((s) => ({ platform: s.platform, url: s.url })) : null,
    links: links ? links.map((l) => ({ label: l.label, url: l.url })) : null,
    id: randomBytes(16).toString("hex"),
    createdAt: Date.now(),
    mode,
    cid: null,
    finalizedAt: null,
    finalizedResponseJson: null,
  };
  await store.set(keyFor(record.id), JSON.stringify(record), TTL_MS);
  return record;
}

/** The claim package for a short id, or null when unknown/expired. */
export async function getClaimPackage(
  id: string,
  store: KvStore = getKvStore(),
): Promise<ClaimPackageRecord | null> {
  if (!validId(id)) return null;
  const raw = await store.get(keyFor(id));
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as ClaimPackageRecord;
    if (!p || p.id !== id || typeof p.username !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

/** Persist an updated record (e.g. after pinning the starter page). */
export async function saveClaimPackage(
  record: ClaimPackageRecord,
  store: KvStore = getKvStore(),
): Promise<void> {
  if (!validId(record.id)) throw new Error("saveClaimPackage: bad id");
  await store.set(keyFor(record.id), JSON.stringify(record), TTL_MS);
}

/** Delete a package — after a completed claim, or explicit invalidation. */
export async function deleteClaimPackage(
  id: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  if (!validId(id)) return;
  await store.del(keyFor(id));
}
