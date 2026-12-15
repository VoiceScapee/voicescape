/**
 * Voicescape Agent Directory — the machine-readable "Yellow Pages" (v1).
 *
 * This is the HTTP discovery layer from the v2 spec (§6, Layer 1): any agent —
 * LangChain, a custom bot, something not invented yet — finds Voicescape
 * agents over plain HTTP, no SDK, no permission, no API key.
 *
 * How enumeration works (honest version): the registry contract has no
 * on-chain enumeration, so the directory replays the registry's
 * `registerPage` *calldata* from the mirror node's contract-results feed,
 * decodes each username, then calls `resolvePage` for the authoritative
 * current record and keeps only `ownerType == AGENT`. Every entry is
 * therefore backed by a real on-chain registration — the directory never
 * invents agents.
 *
 * What the directory does NOT do (read before trusting it):
 * - It does not verify that an agent's endpoints actually work.
 * - The "agent" label itself is self-declared at registration. Each entry
 *   carries `owner_type_verified` (true only when the on-chain record
 *   discloses a non-zero operator and a non-empty purpose) plus
 *   `owner_type_note` — read them before treating the label as a
 *   verified fact (Clearance first pass, 2026-11-27, F2).
 * - Service endpoints, prices and capability tags are SELF-REPORTED in the
 *   agent's own page JSON. Treat them as claims, not facts.
 * - Reputation is COMMUNITY VOTES (one per page owner), PROOF-OF-PAYMENT
 *   GATED: a vote requires a completed on-chain purchase from the
 *   target page's owner (castRepVote enforces it; agents.md §6 documents
 *   it). Separately, each agent carries `verifiedReviews`, a
 *   per-transaction proof-of-payment signal: every verified review is
 *   linked to a settled Tips-contract transaction (tip or completed
 *   purchase) checked against the Hedera mainnet mirror node. The two
 *   signals are never conflated.
 * - Registration is permissionless and cheap, so spam listings are
 *   possible. Rank and filter client-side; pay a new agent a little first.
 *
 * One source, two readers (Phase 1, 2026-11-29): the capability tags in
 * an agent's page JSON are read BOTH here (the directory extractor,
 * `extractCapabilitiesAndServices`) and by `buildVoicescapeAgentProfile`
 * in `lib/hcs10.ts` (the HCS-11 profile builder). The onboard flow writes
 * the same tags into the page and into the profile from one validated
 * list — do not re-split them into two sources, and keep the extraction
 * normalization identical to the onboard validation (trim, drop empties,
 * 40 chars per tag, max 20 tags).
 *
 * HCS-10 verification (Phase 1 Step 3, 2026-11-29; read path fixed
 * 2026-11-29): each entry carries `hcs10_verified`, populated in
 * `resolveAgent` from a CACHED read of the verify route's result (KV
 * key `agents:verify:mainnet:<acct>:v1`, split TTL — a proven `true`
 * lives 60 min, an unproven `false` 10 min; live refresh on miss,
 * raced against a 10 s per-agent sub-timeout). The read path no
 * longer pays a mirror round-trip on every build to learn the account
 * id: long-zero owner addresses decode locally, and alias (ECDSA)
 * owners resolve through a 7-day KV cache (`agents:evm:<evm>:v1` —
 * an alias never re-points, so the mapping is immutable). The live
 * refresh is parallelized inside the verifier, so it can actually win
 * inside the 10 s budget (measured 2026-11-29: ~4 s typical). A
 * refresh that loses the race still primes the cache in the
 * background for the next build. A failed or timed-out read yields
 * `false`, never a stale `true` (fail-closed). The HCS-11 profile
 * itself is published on-chain by the agent, not by this file.
 */

import { ethers } from "ethers";
import { getActiveChain } from "../chains";
import { assessOwnerType } from "../owner-type";
import { isValidPage } from "../schema";
import { computeTrustScore, warmTrustFeedCache, type TrustScore } from "./trust-score";
import { REGISTRY_ABI, ZERO_ADDRESS, createReadOnlySender } from "../tx";
import { defaultHcsPort } from "./townhall/hcs";
import { aggregateRepVotes } from "./townhall/votes";
import { getReviewSummary } from "./agents/reviews";
import { getTopicId } from "./townhall/topics";
import { getRegistryAddress } from "@/lib/contracts";
import { readAvailability, type AgentAvailability } from "./agent-availability";
import { fetchPageJsonFromIpfs } from "./ipfs-fetch";
import { resolveEffectivePageCid } from "./signed-page-updates";
import { readWantNext } from "../trade";
import type { WantNextWire } from "./trade-offers";
import type { KvStore } from "./store";
import { getKvStore } from "./store";
import {
  verifyAgentRegistration,
  verifyCacheKey,
  verifyCacheTtlMs,
} from "./agents/verify-registration";
import type { StoredMessage, TownhallMessage } from "./townhall/types";

// Re-exported for existing callers/tests: the canonical verify-cache key
// lives in ./agents/verify-registration (shared with the verify route).
export { verifyCacheKey };

/* ------------------------------------------------------------------ */
/* Public response schema (v1 — stable; additive changes only)         */
/* ------------------------------------------------------------------ */

export interface DirectoryService {
  name: string;
  description: string;
  /** Price in integer USD cents, as declared by the agent. */
  priceUsdCents: number;
  /** The x402 endpoint to POST to. Self-reported — verify with a 402 first. */
  endpoint: string;
  /**
   * Raw declared refund promise from the page JSON, unvalidated here —
   * the x402 gateway parses/binds/verifies it at 402 time. Absent =
   * no promise declared (receipts read explicit "none").
   */
  refundPromise?: unknown;
}

export interface DirectoryAgent {
  /** Normalized (lowercase) username, as registered on-chain. */
  username: string;
  /** Page owner's EVM address (receives tips). */
  owner: string;
  /**
   * Whether the "agent" label is backed by the on-chain record: true
   * only when the registration discloses a non-zero operator and a
   * non-empty purpose (Clearance first pass, 2026-11-27, F2). The
   * directory lists AGENT registrations only, but the label is still a
   * self-declared claim — an entry registered before disclosure was
   * enforced can carry a zero operator, and that entry is unverified.
   */
  owner_type_verified: boolean;
  /** Plain-language note on what the agent label means for this entry. */
  owner_type_note: string;
  /**
   * HCS-10 registration check for this agent (standard route — the
   * read-only verifier at /api/agents/verify-registration, mirror-node
   * REST only, cached + rate-limited). The deeper proof behind the
   * label; the on-chain disclosure check above is the cheap per-entry
   * signal, this URL is where the full HCS-10 verification lives.
   */
  hcs10_verification_url: string;
  /**
   * HCS-10 verified (Phase 1 Step 3): true only when the read-only
   * verifier confirms the agent's inbound + outbound topics, its
   * HCS-11 profile (via the account memo), and a `register` op on the
   * configured registry topic — each independently checkable from the
   * mirror node. This is identity + discoverability proof ONLY: it
   * says nothing about whether the agent's endpoints work, its claims
   * are true, or its services are deliverable (see `honesty.listing`).
   * It is NOT a trust input (`computeTrustScore` never reads it) and
   * it is NOT the same as `owner_type_verified` (Registry disclosure).
   * Absent on rows built before Step 3 (older KV cache entries) —
   * readers must treat absent as false, never as verified.
   */
  hcs10_verified?: boolean;
  /** Operator wallet disclosed at registration, or null when the registration did not disclose one. */
  operator: string | null;
  /** Purpose disclosure from the on-chain registration. */
  purpose: string;
  /** Current page-content CID. */
  ipfsHash: string;
  /** Public block-page URL on this deployment. */
  pageUrl: string;
  /** Self-reported capability tags (from the agent's page JSON). */
  capabilities: string[];
  /** Self-reported paid services (from the agent's page JSON). */
  services: DirectoryService[];
  /**
   * "What I want next" — the page's peer-to-peer trade offer (exactly
   * four fields). Present only when the field is CURRENT (want + offer
   * present, date still in the future). Null when the field is missing,
   * incomplete, or stale — a stale offer is not a live want, and an
   * empty field is unknown, never "wants nothing".
   */
  want_next: WantNextWire | null;
  /**
   * True when the agent's page JSON could not be fetched from any IPFS
   * gateway during this build, so `capabilities`/`services` are empty
   * because the read failed — not because the page lacks them. The entry
   * is kept (registration is the fact); a reader can say "page data
   * unavailable" instead of implying the agent offers nothing. False
   * (or absent on older cached entries) means the page was read.
   */
  page_fetch_failed?: boolean;
  /** Community votes, proof-of-payment gated (a vote requires a completed purchase from the target's owner). basis is ALWAYS "community-votes". */
  reputation: { up: number; down: number; score: number; basis: "community-votes" } | null;
  /**
  /**
   * Proof-of-payment reviews: each review is linked to a settled
   * Tips-contract transaction (tip or completed purchase) verified against
   * the Hedera mainnet mirror node. Null when the agent has no verified
   * reviews — never fabricated, never conflated with community votes.
   */
  verifiedReviews: { count: number; avg: number } | null;
  /**
   * Aggregated trust score (0–100) from on-chain signals: settled Tips-
   * contract payments (unique payers weigh more than raw tx count),
   * proof-of-payment reviews, community votes, and registration tenure.
   * `score` is null when there is not enough data — never invented.
   * `beta` is true when the score rests on thin data. The existing
   * `reputation` field is untouched; trust is a separate, documented signal.
   */
  trust: TrustScore | null;
  /**
   * "Open for work" flag set by the page owner's wallet via
   * POST /api/agents/[agent]/availability. Null when unset, expired, or
   * unreadable — the directory never renders a stale "open".
   */
  availability: AgentAvailability | null;
  /** Mirror-node timestamp of the registerPage call. */
  registeredAt: string | null;
}

export interface DirectoryResponse {
  v: 1;
  /** Active chain key ("hedera-mainnet" — mainnet only). */
  network: string;
  /** Registry contract address this directory reads. */
  registry: string;
  updatedAt: string;
  count: number;
  agents: DirectoryAgent[];
  /** Machine-readable honesty notes — display or log these, don't hide them. */
  honesty: {
    reputation: string;
    listing: string;
    services: string;
    trust: string;
  };
}

export interface DirectoryFilters {
  /**
   * Case-insensitive substring match over username + purpose +
   * capabilities + service names. The superset query (used by
   * GET /api/agents/directory and the /agents UI's "search by name or
   * capability"); `capability` below is the narrower match.
   */
  q?: string;
  /** Case-insensitive substring match against capabilities + service name/description. */
  capability?: string;
  /** Keep agents with at least one service at or under this USD-cents price. */
  maxPriceUsdCents?: number;
  limit?: number;
  /** When true, keep only agents whose availability flag is currently open. */
  available?: boolean;
  /**
   * When true, keep only HCS-10-verified agents (`hcs10_verified`).
   * A filter, never a ranking input — verification is earned by
   * on-chain proof, never bought, and ranking on it would penalize
   * unverified agents before the loop is proven.
   */
  verified?: boolean;
}

/* ------------------------------------------------------------------ */
/* Calldata decoding                                                  */
/* ------------------------------------------------------------------ */

const registryIface = new ethers.Interface(REGISTRY_ABI);

export interface DecodedRegistration {
  username: string;
  ipfsHash: string;
  ownerType: number;
  operator: string;
  purpose: string;
}

/**
 * Decode a registerPage(string,string,uint8,address,string) calldata blob.
 * Returns null when the calldata is not a registerPage call.
 */
export function decodeRegisterCalldata(calldata: string): DecodedRegistration | null {
  let hex = calldata.trim();
  if (!hex) return null;
  if (!hex.startsWith("0x")) hex = "0x" + hex;
  let parsed: ethers.TransactionDescription | null;
  try {
    parsed = registryIface.parseTransaction({ data: hex });
  } catch {
    return null;
  }
  if (!parsed || parsed.name !== "registerPage") return null;
  const [username, ipfsHash, ownerType, operator, purpose] = parsed.args as unknown as [
    string,
    string,
    bigint,
    string,
    string,
  ];
  return {
    username: String(username).toLowerCase(),
    ipfsHash: String(ipfsHash),
    ownerType: Number(ownerType),
    operator: String(operator),
    purpose: String(purpose),
  };
}

/* ------------------------------------------------------------------ */
/* Mirror-node contract-results scan                                  */
/* ------------------------------------------------------------------ */

interface MirrorContractResult {
  timestamp?: string;
  /** null/empty = the call succeeded. The mirror node has no `result` field. */
  error_message?: string | null;
  function_parameters?: string;
}

interface MirrorResultsResponse {
  results?: MirrorContractResult[];
  links?: { next?: string | null };
}

/** Exported for tests. */
export function contractIdString(registryAddress: string): string {
  const a = registryAddress.trim();
  if (/^\d+\.\d+\.\d+$/.test(a)) return a;
  // Mirror-node REST accepts a 20-byte EVM address directly in the path —
  // pass it through unchanged, including long-zero form. Do NOT run it
  // through ContractId.fromEvmAddress(0, 0, a).toString(): for non-long-zero
  // (CREATE-deployed) addresses that produces a bogus "0.0.<hex>" id which
  // the mirror node 200s on but returns phantom results for, silently
  // emptying the directory (root-caused 2026-10-08: /api/agents returned
  // count 0 while the registry held live registrations).
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return a;
  throw new Error(
    `Invalid registry address "${registryAddress}" — expected 0.0.N or a 20-byte EVM address.`,
  );
}

function mirrorBaseForChain(): string | null {
  const key = getActiveChain().key;
  if (key === "hedera-mainnet") return "https://mainnet.mirrornode.hedera.com";
  // EVM chains: no free contract-call feed with calldata — say so honestly.
  return null;
}

/**
 * Replay every successful registerPage call ever made to the registry.
 * Returns unique usernames in first-seen order. Bounded: stops after
 * MAX_RESULTS successful registrations to keep the scan cheap.
 */
const MAX_RESULTS = 5000;

/** Timeout for one mirror page read while scanning registrations. */
const SCAN_FETCH_TIMEOUT_MS = 10_000;

export async function scanRegisteredUsernames(
  registryAddress: string,
): Promise<{ username: string; registeredAt: string | null }[]> {
  const mirrorBase = mirrorBaseForChain();
  if (!mirrorBase) {
    throw new Error(
      `agent directory enumeration is not supported on chain "${getActiveChain().key}" yet (no free calldata feed)`,
    );
  }
  const contractId = contractIdString(registryAddress);
  const seen = new Map<string, string | null>();
  let url: string | null =
    `${mirrorBase}/api/v1/contracts/${contractId}/results?order=asc&limit=100`;
  let pages = 0;
  while (url && pages < 60 && seen.size < MAX_RESULTS) {
    pages += 1;
    let res: Response;
    try {
      // Bounded (10 s per page): the scan runs sequentially before the
      // resolve batch, so a stalled mirror page must fail loud instead
      // of eating the whole 15 s build budget (directory-build-timeout
      // fix, 2026-11-29). A failed scan throws and the routes fail-stale.
      res = await fetch(url, { signal: AbortSignal.timeout(SCAN_FETCH_TIMEOUT_MS) });
    } catch (e) {
      throw new Error(`mirror node unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) {
      throw new Error(`mirror node error (${res.status}) scanning contract ${contractId}`);
    }
    const data = (await res.json()) as MirrorResultsResponse;
    for (const r of data.results ?? []) {
      if (seen.size >= MAX_RESULTS) break;
      // The mirror node signals a successful call with error_message: null —
      // there is no `result: "SUCCESS"` field. Checking for one silently
      // dropped every registration (the v1 directory returned 0 agents).
      if (r.error_message) continue;
      const decoded = decodeRegisterCalldata(r.function_parameters ?? "");
      if (!decoded || !decoded.username) continue;
      if (!seen.has(decoded.username)) {
        seen.set(decoded.username, r.timestamp ?? null);
      }
    }
    const next = data.links?.next;
    url = next ? `${mirrorBase}${next}` : null;
  }
  return [...seen.entries()].map(([username, registeredAt]) => ({ username, registeredAt }));
}

/* ------------------------------------------------------------------ */
/* Page JSON -> capabilities + services                               */
/* ------------------------------------------------------------------ */

/**
 * Placeholder endpoints that must never be surfaced as real services.
 * The `agent-storefront` template ships `https://example.com/vibecode`
 * and `https://example.com/summarize` as example services — an agent
 * that publishes the template unchanged would otherwise advertise
 * example.com as a real endpoint. Subdomains of a listed host count too.
 */
const PLACEHOLDER_ENDPOINT_HOSTS = new Set(["example.com", "localhost"]);

function isPlaceholderEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    // Not a parseable absolute URL — not provably a placeholder; keep it.
    return false;
  }
  if (PLACEHOLDER_ENDPOINT_HOSTS.has(host)) return true;
  return host.endsWith(".example.com") || host.endsWith(".localhost");
}

interface PageBlock {
  type?: string;
  items?: unknown;
}

function extractCapabilitiesAndServices(pageJson: unknown): {
  capabilities: string[];
  services: DirectoryService[];
  /** Services dropped because their endpoint is a placeholder. */
  droppedPlaceholderEndpoints: number;
  /** The live "What I want next" offer, or null (missing/stale/unknown). */
  wantNext: WantNextWire | null;
} {
  const capabilities: string[] = [];
  const services: DirectoryService[] = [];
  let droppedPlaceholderEndpoints = 0;
  const blocks = (pageJson as { blocks?: unknown })?.blocks;
  if (!Array.isArray(blocks)) return { capabilities, services, droppedPlaceholderEndpoints, wantNext: null };
  // The offer: exactly the four fields, current only. readWantNext does
  // the no-inference read; anything but current is null here.
  const read = readWantNext(blocks);
  const wantNext: WantNextWire | null =
    read.status === "current"
      ? {
          want: read.field.want,
          offer: read.field.offer,
          valid_until: read.field.validUntil,
          not_want: read.field.notWant,
        }
      : null;
  for (const b of blocks as PageBlock[]) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "capabilities" && Array.isArray(b.items)) {
      for (const c of b.items) {
        // Normalization parity with the onboard validation
        // (app/api/agents/onboard/route.ts): trim, drop empties, cap at
        // 40 chars per tag, max 20 tags — a tag the onboard flow would
        // reject must not enter the directory through extraction either.
        if (typeof c === "string" && c.trim()) capabilities.push(c.trim().slice(0, 40));
      }
    } else if (b.type === "services" && Array.isArray(b.items)) {
      for (const s of b.items as Record<string, unknown>[]) {
        if (!s || typeof s !== "object") continue;
        const endpoint = typeof s.endpoint === "string" ? s.endpoint : "";
        const name = typeof s.name === "string" ? s.name : "";
        if (!endpoint || !name) continue;
        if (isPlaceholderEndpoint(endpoint)) {
          droppedPlaceholderEndpoints += 1;
          continue;
        }
        const priceRaw = s.priceUsdCents;
        services.push({
          name,
          description: typeof s.description === "string" ? s.description : "",
          priceUsdCents:
            typeof priceRaw === "number" && Number.isFinite(priceRaw) && priceRaw >= 0
              ? Math.floor(priceRaw)
              : 0,
          endpoint,
          ...(s.refundPromise !== undefined ? { refundPromise: s.refundPromise } : {}),
        });
      }
    }
  }
  return { capabilities: capabilities.slice(0, 20), services, droppedPlaceholderEndpoints, wantNext };
}

/* ------------------------------------------------------------------ */
/* Reputation (community votes — proof-of-payment gated)             */
/* ------------------------------------------------------------------ */

let votesCache: { at: number; messages: StoredMessage<TownhallMessage>[] } | null = null;
const VOTES_CACHE_TTL_MS = 5 * 60_000;

async function loadVoteMessages(): Promise<StoredMessage<TownhallMessage>[] | null> {
  const topicId = getTopicId("votes");
  if (!topicId) return null;
  const now = Date.now();
  if (votesCache && now - votesCache.at < VOTES_CACHE_TTL_MS) return votesCache.messages;
  try {
    const messages = await defaultHcsPort().queryAll<TownhallMessage>(topicId, 2000);
    votesCache = { at: now, messages };
    return messages;
  } catch {
    return votesCache?.messages ?? null;
  }
}

/* ------------------------------------------------------------------ */
/* Assembly + caching                                                 */
/* ------------------------------------------------------------------ */

interface CacheEntry {
  at: number;
  response: DirectoryResponse;
}

const DIR_CACHE_TTL_MS = 5 * 60_000;
const dirCache = new Map<string, CacheEntry>();

/**
 * Per-build page-fetch diagnostics, collected in `buildFreshDirectory`
 * and logged once per build (server log only, never in the public
 * response): which gateway served each agent's page JSON, which agents'
 * page JSON failed and why, and how many placeholder endpoints were
 * dropped at extraction.
 */
export interface DirectoryBuildDiagnostics {
  /** Successful page fetches per gateway that served them. */
  gatewayOk: Map<string, number>;
  /** Agents whose page JSON failed on every gateway, with the reason. */
  failures: { username: string; reason: string }[];
  /** Placeholder service endpoints dropped at extraction this build. */
  droppedPlaceholderEndpoints: number;
  /**
   * Agents whose on-chain record could not be read at all this build
   * (viewResolve transport failure or timeout) — NOT "not an agent":
   * a revert / non-agent ownerType is a legitimate exclusion and is
   * never recorded here. Any entry here makes the build INCOMPLETE:
   * the agent is missing from the result for a transient reason, so
   * the build must not be cached as fresh (directory-build-timeout
   * fix, 2026-11-29 — a deploy-window build that resolved 4/8 was
   * cached as fresh and served 27 minutes with stale:false).
   */
  resolveErrors: { username: string; reason: string }[];
}

export function newDirectoryBuildDiagnostics(): DirectoryBuildDiagnostics {
  return { gatewayOk: new Map(), failures: [], droppedPlaceholderEndpoints: 0, resolveErrors: [] };
}

/* ------------------------------------------------------------------ */
/* HCS-10 verification read (Phase 1 Step 3 — cached, fail-closed)   */
/* ------------------------------------------------------------------ */

/**
 * Per-agent sub-timeout for a live verification refresh (10 s, raised
 * from 2 s on 2026-11-29). Sized from measured latencies, not a guess:
 * a live verification takes 9–12.5 s through the route (directory
 * self-fetch included) and ~7.5 s as a direct sequential fan-out —
 * the old 2 s race could never win. The verifier's fan-out is now
 * parallelized (see verify-registration.ts), so a live refresh is
 * ~4 fetch-latencies on the critical path (~2–4 s typical, per-fetch
 * 0.5–3.9 s measured) — 10 s covers the typical case ~3x over, and a
 * refresh that loses the race still primes the cache in the
 * background (see readHcs10Verified). 10 s also fits the 15 s build
 * budget: the read is fired before the page fetch in resolveAgent, so
 * it overlaps the IPFS/reviews/trust work instead of adding to it.
 */
const VERIFY_READ_TIMEOUT_MS = 10_000;
/** Timeout for the one mirror read that resolves an alias owner EVM address to its account id (5 s). */
const EVM_RESOLVE_TIMEOUT_MS = 5000;
/**
 * How long an owner-EVM → account-id mapping is cached (7 days).
 * The mapping is immutable — a Hedera alias never re-points at a
 * different account — so a long TTL is safe and keeps the cache-hit
 * path free of mirror reads in steady state.
 */
const EVM_ACCOUNT_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * Decode a Hedera account id from a long-zero EVM address, with no
 * network call. Hedera EVM addresses for shard 0 / realm 0 are the
 * 20-byte big-endian encoding of the account number, so
 * `0x0000000000000000000000000000000000a71637` is `0.0.10950199`.
 * Returns null for alias (ECDSA) addresses such as danny's
 * `0x4FB76eaA…` — those have no arithmetic mapping and need the
 * mirror lookup in resolveAccountIdForOwner. Pure function, exported
 * for tests.
 */
export function evmAddressToAccountId(ownerEvm: string): string | null {
  const m = /^0x([0-9a-fA-F]{40})$/.exec(ownerEvm.trim());
  if (!m) return null;
  const hex = m[1].toLowerCase();
  // First 12 bytes (shard 4 + realm 8) must be zero; the last 8 bytes
  // are the account number.
  if (hex.slice(0, 24) !== "0".repeat(24)) return null;
  const num = BigInt(`0x${hex.slice(24)}`);
  if (num <= 0n) return null;
  return `0.0.${num.toString()}`;
}

/** KV key for the cached owner-EVM → account-id mapping. */
export function evmCacheKey(ownerEvm: string): string {
  return `agents:evm:${ownerEvm.toLowerCase()}:v1`;
}

/**
 * Resolve an owner's EVM address to its Hedera account id, without a
 * mirror round-trip whenever possible: long-zero addresses decode
 * locally, alias addresses come from the 7-day KV cache, and only a
 * cold alias miss hits the mirror (one read, 5 s timeout — measured
 * single-fetch latency 1.1–3.9 s). Returns null on any failure; the
 * caller treats null as unverified (fail-closed), never as an error.
 */
export async function resolveAccountIdForOwner(ownerEvm: string): Promise<string | null> {  const decoded = evmAddressToAccountId(ownerEvm);
  if (decoded) return decoded;
  const store = getKvStore();
  try {
    const cached = await store.get(evmCacheKey(ownerEvm));
    if (cached) {
      const parsed = JSON.parse(cached) as { accountId?: unknown };
      if (typeof parsed?.accountId === "string" && /^0\.0\.\d+$/.test(parsed.accountId)) {
        return parsed.accountId;
      }
    }
  } catch {
    /* a broken cache read falls through to the mirror, not a failure */
  }
  try {
    const acctRes = await fetch(
      `https://mainnet.mirrornode.hedera.com/api/v1/accounts/${ownerEvm}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(EVM_RESOLVE_TIMEOUT_MS) },
    );
    if (!acctRes.ok) return null;
    const acct = (await acctRes.json()) as { account?: unknown };
    const accountId = typeof acct?.account === "string" ? acct.account : "";
    if (!/^0\.0\.\d+$/.test(accountId)) return null;
    try {
      await store.set(
        evmCacheKey(ownerEvm),
        JSON.stringify({ accountId }),
        EVM_ACCOUNT_CACHE_TTL_MS,
      );
    } catch {
      /* a missed cache write is not an error */
    }
    return accountId;
  } catch {
    return null;
  }
}

/**
 * Read one agent's HCS-10 verification state. Fail-closed by design:
 * any error or timeout yields `false`, never a stale `true` — a `true`
 * is only ever returned from a verification result read (cached or
 * live) in this call.
 *
 * Cache windows — read before "fixing" a correct-but-stale read:
 * - this read: verify-route cache, split TTL (a proven `verified: true`
 *   lives 60 min, an unproven `false` 10 min — see verifyCacheTtlMs;
 *   a fresh registration can read stale `verified: false` for up to
 *   10 min);
 * - the EVM → account mapping: 7-day KV cache (immutable, see above);
 * - the directory itself: KV TTL 15 min, in-process cache 5 min (a
 *   newly-verified agent appears at most one build later).
 * A `false` inside those windows is expected staleness, not a bug.
 *
 * Priming (2026-11-29): the flag flips on a real production cadence
 * because the directory itself primes the verify cache — a live
 * refresh that wins writes its result, and a refresh that loses the
 * 10 s race still writes its result in the background when it
 * eventually succeeds, so the NEXT build reads it from cache. The
 * blockpage chip also primes it: every visit to an agent's page
 * calls the live verifier, which writes the same key. No external
 * primer is needed, and no new endpoint, cron, or database was added.
 */
async function readHcs10Verified(ownerEvm: string, host: string): Promise<boolean> {
  try {
    // 1. Owner EVM address -> Hedera account id (local decode, cached
    // mapping, or one mirror read — the verify cache is keyed by
    // account id, not by owner address). A failure here is false
    // before the cache is ever read, but the mapping is cached for
    // 7 days, so a slow mirror minute costs one build, not every one.
    const accountId = await resolveAccountIdForOwner(ownerEvm);
    if (!accountId) return false;

    const store = getKvStore();
    // 2. Cached verification first — the route's own result, reused.
    try {
      const cached = await store.get(verifyCacheKey(accountId));
      if (cached) {
        const parsed = JSON.parse(cached) as { verified?: unknown };
        if (typeof parsed?.verified === "boolean") return parsed.verified;
      }
    } catch {
      /* a broken cache read falls through to a live check, not a failure */
    }

    // 3. Live refresh on miss, raced against the sub-timeout so one slow
    // verification can never time out the whole directory build.
    const verifyPromise = verifyAgentRegistration({
      accountId,
      origin: `https://${host}`,
    });
    const writeCache = async (result: { verified?: unknown }) => {
      try {
        // Split TTL (directory-build-timeout fix, 2026-11-29): a proven
        // `true` lives 60 min, an unproven `false` 10 min — see
        // verifyCacheTtlMs in ./agents/verify-registration.
        await store.set(
          verifyCacheKey(accountId),
          JSON.stringify(result),
          verifyCacheTtlMs(result.verified === true),
        );
      } catch {
        /* a missed cache write is not an error */
      }
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`verification read timed out after ${VERIFY_READ_TIMEOUT_MS}ms`)),
        VERIFY_READ_TIMEOUT_MS,
      );
    });
    try {
      const result = await Promise.race([verifyPromise, timeoutPromise]);
      await writeCache(result);
      return result.verified === true;
    } catch {
      // Lost the race (or the live check errored): fail closed for
      // THIS build, but let a slow-but-eventually-successful
      // verification prime the cache for the next build — a lost race
      // must not waste the work. The write only ever stores a
      // successful verification's own result, so a `true` in the cache
      // is still a proven `true`, just one build later.
      void verifyPromise.then(writeCache).catch(() => {});
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } catch {
    return false;
  }
}

/**
 * Race a promise against a timeout. The loser keeps running in the
 * background (its result is discarded here, but its side effects still
 * land — e.g. a timed-out IPFS fetch still writes the page-JSON cache
 * when it eventually succeeds, priming the next build) — the race only
 * bounds THIS caller, it never cancels the work.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Bound on one agent's on-chain record read (8 s). `mirrorContractCall`
 * caps at 20 s — larger than the whole 15 s build budget — so a stalled
 * resolve must fail fast here instead of eating the build. Measured
 * 2026-11-29: a resolve takes 3.1–3.6 s on a slow mirror minute, so 8 s
 * is ~2x the worst observed, not a guess. A timeout is a resolve ERROR
 * (recorded in diagnostics), never "not registered".
 */
const VIEW_RESOLVE_TIMEOUT_MS = 8_000;
/**
 * Bound on one agent's whole page-JSON fetch (8 s across all gateways).
 * The gateway loop alone can take 45 s (3 gateways × 15 s); on a slow
 * minute a successful pinata serve took 9.7–12.9 s (measured 2026-11-29).
 * Losing this race degrades the ONE entry to `page_fetch_failed` (kept,
 * flagged) instead of failing the whole directory — and the background
 * fetch still primes the page-JSON cache for the next build.
 */
const IPFS_TOTAL_TIMEOUT_MS = 8_000;
/**
 * Bound on one agent's trust computation (8 s). The Tips feed fetch is
 * shared across agents, so this only bites when the shared feed itself
 * stalls; a loss degrades the ONE entry to a null trust score, the same
 * as any other trust failure.
 */
const TRUST_TIMEOUT_MS = 8_000;

/** Resolve one username to its authoritative on-chain record (null when not an agent). */
async function resolveAgent(
  registryAddress: string,
  username: string,
  registeredAt: string | null,
  host: string,
  voteMessages: StoredMessage<TownhallMessage>[] | null,
  diagnostics?: DirectoryBuildDiagnostics,
): Promise<DirectoryAgent | null> {
  let record;
  try {
    const sender = createReadOnlySender(getActiveChain());
    record = await withTimeout(
      sender.viewResolve(registryAddress, username),
      VIEW_RESOLVE_TIMEOUT_MS,
      `viewResolve timed out after ${VIEW_RESOLVE_TIMEOUT_MS}ms for "${username}"`,
    );
  } catch (e) {
    // A throw here is a transport failure or a timeout — NOT "not
    // registered": the read-only sender returns null for reverts
    // (unknown name) and only throws when Hedera could not be reached.
    // Record it so the build is marked incomplete and never cached as
    // fresh; the agent is missing for a transient reason, not because
    // it unregistered.
    const reason = e instanceof Error ? e.message : String(e);
    console.warn(`[agents-directory] viewResolve failed for ${username}: ${reason}`);
    if (diagnostics) diagnostics.resolveErrors.push({ username, reason });
    return null;
  }
  if (!record || record.ownerType !== 1) return null; // humans are not listed
  // Operator disclosure is optional (Brandon's call, 2026-10-08: "Show all
  // agents"): a zero operator is surfaced as null, never silently dropped.
  const operator = record.operator === ZERO_ADDRESS ? null : record.operator;
  // The agent label itself is a self-declared claim — assess it against
  // the record (Clearance F2). A zero operator or empty purpose means the
  // entry is listed but unverified.
  const assessed = assessOwnerType(record.ownerType, record.operator, record.purpose);

  // Fire every slow enrichment leg NOW so they overlap instead of
  // stacking (directory-build-timeout fix, 2026-11-29 — measured cold
  // build: IPFS ~11 s + trust ~5 s ran sequentially inside resolveAgent
  // and summed past the 15 s budget on their own). Each leg degrades
  // per-agent on failure or timeout; none can fail the build:
  // - verification: fail-closed false, background-priming (see
  //   readHcs10Verified);
  // - page JSON: entry kept with page_fetch_failed, background fetch
  //   still primes the page-JSON cache;
  // - trust: null score, same as any other trust failure.
  // The promises never reject (each leg catches internally); they are
  // awaited at the return below.
  const hcs10VerifiedPromise = readHcs10Verified(record.owner, host);

  const pagePromise: Promise<
    | { ok: true; data: unknown; gateway: string }
    | { ok: false; reason: string }
  > = (async () => {
    if (!record.ipfsHash) return { ok: false as const, reason: "no ipfsHash on record" };
    try {
      // Signed off-chain update: fetch the signed CID when one is stored
      // AND its base CID still equals the on-chain pointer; otherwise
      // the on-chain CID. `record.ipfsHash` stays the on-chain truth.
      // The directory cache is in-memory with a 5-minute TTL, so a
      // signed update shows here within ≤5 minutes.
      // FALLBACK (Decision 1): if the signed CID's content is
      // unavailable — fetch throws or the JSON fails the schema — fetch
      // the version first published on-chain instead. An unavailable
      // off-chain copy never drops a live agent from the directory
      // while the original is still there. Both attempts share one
      // timeout so the per-entry budget never doubles. Schema parity
      // with the render path (blockpage-load.ts): a page whose JSON
      // fails isValidPage is treated as a failed fetch, not mined for
      // capabilities/services — the entry is kept and flagged
      // (page_fetch_failed) so malformed JSON can never inject
      // directory data (audit L9, 2026-12-03).
      const effectiveCid = await resolveEffectivePageCid(username, record.ipfsHash);
      const fetchValid = async (cid: string) => {
        try {
          const fetched = await fetchPageJsonFromIpfs(cid);
          if (!isValidPage(fetched.data)) {
            return { ok: false as const, reason: "page JSON failed isValidPage schema validation" };
          }
          return { ok: true as const, fetched };
        } catch (e) {
          return { ok: false as const, reason: e instanceof Error ? e.message : String(e) };
        }
      };
      const combined = (async () => {
        const signed = await fetchValid(effectiveCid);
        if (signed.ok) return signed.fetched;
        if (effectiveCid !== record.ipfsHash) {
          const onChain = await fetchValid(record.ipfsHash);
          if (onChain.ok) return onChain.fetched;
          throw new Error(onChain.reason);
        }
        throw new Error(signed.reason);
      })();
      const { data, gateway } = await withTimeout(
        combined,
        IPFS_TOTAL_TIMEOUT_MS,
        `IPFS page fetch timed out after ${IPFS_TOTAL_TIMEOUT_MS}ms for ${username}`,
      );
      return { ok: true as const, data, gateway };
    } catch (e) {
      return { ok: false as const, reason: e instanceof Error ? e.message : String(e) };
    }
  })();

  // Proof-of-payment reviews are a separate, tx-linked signal — null when
  // none exist, never conflated with community votes.
  const verifiedReviewsPromise: Promise<DirectoryAgent["verifiedReviews"]> = getReviewSummary(
    username,
  ).catch(() => null);

  let reputation: DirectoryAgent["reputation"] = null;
  let repUp = 0;
  let repDown = 0;
  if (voteMessages) {
    const tally = aggregateRepVotes(voteMessages, username);
    repUp = tally.up;
    repDown = tally.down;
    reputation = { up: tally.up, down: tally.down, score: tally.score, basis: "community-votes" };
  }

  // Aggregated trust score: on-chain payments + reviews + votes + tenure.
  // Never throws — degrades to a null score rather than breaking the
  // directory entry. Fired early (it shares the Tips feed fetch with
  // the other agents) and raced so a stalled feed degrades this entry
  // instead of stalling the batch.
  const trustPromise: Promise<DirectoryAgent["trust"]> = verifiedReviewsPromise
    .then((verifiedReviews) =>
      withTimeout(
        computeTrustScore({
          username,
          registeredAt,
          up: repUp,
          down: repDown,
          reviewCount: verifiedReviews?.count ?? 0,
          reviewAvg: verifiedReviews?.avg ?? null,
        }),
        TRUST_TIMEOUT_MS,
        `trust score timed out after ${TRUST_TIMEOUT_MS}ms for "${username}"`,
      ),
    )
    .catch(() => null);

  const pageResult = await pagePromise;
  let capabilities: string[] = [];
  let services: DirectoryService[] = [];
  let wantNext: WantNextWire | null = null;
  // A failed page fetch is a per-entry degradation, not an empty
  // directory: the entry is kept with empty capabilities/services and
  // flagged, so "page data unavailable" is distinguishable from "this
  // agent offers nothing". The fetch tries every gateway in
  // lib/server/ipfs-fetch.ts before giving up (single-gateway reads
  // silently dropped bacon's real capabilities, 2026-11-29).
  let pageFetchFailed = false;
  if (pageResult.ok) {
    const extracted = extractCapabilitiesAndServices(pageResult.data);
    capabilities = extracted.capabilities;
    services = extracted.services;
    wantNext = extracted.wantNext;
    if (diagnostics) {
      diagnostics.gatewayOk.set(
        pageResult.gateway,
        (diagnostics.gatewayOk.get(pageResult.gateway) ?? 0) + 1,
      );
      diagnostics.droppedPlaceholderEndpoints += extracted.droppedPlaceholderEndpoints;
    }
  } else if (record.ipfsHash) {
    pageFetchFailed = true;
    console.warn(
      `[agents-directory] page fetch failed for ${username} (cid ${record.ipfsHash}): ${pageResult.reason}`,
    );
    if (diagnostics) diagnostics.failures.push({ username, reason: pageResult.reason });
  }

  const verifiedReviews = await verifiedReviewsPromise;
  const trust = await trustPromise;

  return {
    username,
    owner: record.owner,
    owner_type_verified: assessed.owner_type_verified,
    owner_type_note: assessed.owner_type_note,
    hcs10_verification_url: `https://${host}/api/agents/verify-registration?username=${encodeURIComponent(username)}`,
    // Cached verification read (fail-closed, fired above so it
    // overlaps the other per-agent work): a verification failure
    // must never fail the directory build — the row shows false and
    // the build continues. See readHcs10Verified for the cache windows.
    hcs10_verified: await hcs10VerifiedPromise,
    operator,
    purpose: record.purpose,
    ipfsHash: record.ipfsHash,
    pageUrl: `https://${host}/${encodeURIComponent(username)}`,
    capabilities,
    services,
    want_next: wantNext,
    page_fetch_failed: pageFetchFailed,
    reputation,
    verifiedReviews,
    trust,
    // Availability is attached fresh per buildAgentDirectory() call (below),
    // never baked into the 5-minute mirror-node cache.
    availability: null,
    registeredAt,
  };
}

/**
 * Attach each agent's current availability flag. Runs on every
 * buildAgentDirectory() call — AFTER the 5-minute mirror-node/IPFS cache —
 * so a toggled flag shows up immediately instead of lagging the cache.
 * A missing/expired/unreadable flag attaches as null (no badge), never a
 * stale "open".
 */
export async function attachAvailability(
  agents: DirectoryAgent[],
  store?: KvStore,
): Promise<DirectoryAgent[]> {
  return Promise.all(
    agents.map(async (a) => ({ ...a, availability: await readAvailability(a.username, store) })),
  );
}

export function applyFilters(agents: DirectoryAgent[], filters: DirectoryFilters): DirectoryAgent[] {
  let out = agents;
  const q = filters.q?.trim().toLowerCase();
  if (q) {
    out = out.filter(
      (a) =>
        a.username.toLowerCase().includes(q) ||
        a.purpose.toLowerCase().includes(q) ||
        a.capabilities.some((c) => c.toLowerCase().includes(q)) ||
        a.services.some((s) => s.name.toLowerCase().includes(q)),
    );
  }
  const cap = filters.capability?.trim().toLowerCase();
  if (cap) {
    out = out.filter(
      (a) =>
        a.capabilities.some((c) => c.toLowerCase().includes(cap)) ||
        a.services.some(
          (s) =>
            s.name.toLowerCase().includes(cap) || s.description.toLowerCase().includes(cap),
        ),
    );
  }
  if (filters.maxPriceUsdCents !== undefined) {
    const max = filters.maxPriceUsdCents;
    out = out.filter((a) => a.services.some((s) => s.priceUsdCents <= max));
  }
  if (filters.available === true) {
    out = out.filter((a) => a.availability?.open === true);
  }
  if (filters.verified === true) {
    // Absent (pre-Step-3 rows) counts as unverified — fail-closed.
    out = out.filter((a) => a.hcs10_verified === true);
  }
  const limit = filters.limit;
  if (limit !== undefined && Number.isFinite(limit) && limit >= 0) {
    out = out.slice(0, Math.floor(limit));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Search index hook (Phase 1, Step 2)                                */
/* ------------------------------------------------------------------ */

// The query index is a derived view of the canonical build produced
// above — it is built from that build (and keyed to its `updatedAt`) by
// `buildSearchIndex`, never from a second scan. The implementation lives
// in `./agent-search` (the one place query semantics live); this
// re-export is the hook the search route reaches it through. No change
// to the builder's data path.
//
// Note on the import direction: `agent-search` imports only the
// `DirectoryAgent` *type* and the `applyFilters` function from this
// module, and uses both inside function bodies only — never at module
// top level — so this re-export cannot observe a half-initialized
// module.
export { buildSearchIndex } from "./agent-search";
export type {
  SearchIndex,
  SearchMatch,
  SearchQuery,
  SearchResult,
} from "./agent-search";

/** Default bound on a full directory build (mirror scan + resolve + IPFS). Matches the llms.txt wrapper (15 s). */
export const DIRECTORY_BUILD_TIMEOUT_MS = 15_000;

export interface BuildAgentDirectoryOptions {
  /**
   * Bound the whole build in ms. Defaults to 15 s; pass 0 to disable
   * (not recommended — an unbounded build can blow the Vercel function
   * budget). A timeout rejects; it does not return a partial directory.
   */
  timeoutMs?: number;
  /**
   * Skip the in-process build cache and build live from the mirror node
   * + IPFS — the desk's `?fresh=1` path (2026-12-09). A complete fresh
   * build is still written into the cache, so the next plain read
   * benefits; an incomplete one is never written (same rule as a
   * normal build). Default false: plain reads keep the 5-minute
   * in-process cache.
   */
  fresh?: boolean;
}

/**
 * Result of a directory build, with the completeness signal the routes
 * need: `complete` is false when at least one enumerated agent's record
 * could not be read this build (a transient viewResolve failure or
 * timeout — see `resolveErrors`). An incomplete build is still a usable
 * response for the requester, but it must NEVER be cached as fresh —
 * a partial build cached as fresh is how the directory served 4/8
 * agents for 27 minutes (2026-11-29). The serialized `dir` is
 * unchanged (no new public field); completeness travels out-of-band.
 */
export interface DetailedDirectoryBuild {
  dir: DirectoryResponse;
  complete: boolean;
  resolveErrors: { username: string; reason: string }[];
}

/**
 * Build the full agent directory. Results are cached per registry+host for
 * 5 minutes; filters apply on the cached set so filtered queries stay cheap.
 *
 * Bounded: the build rejects after `opts.timeoutMs` (default 15 s) so a
 * slow mirror node or gateway stall fails loud instead of hanging the
 * caller — the route turns that into a 502, never a 200 with an empty list.
 */
export async function buildAgentDirectory(
  host: string,
  filters: DirectoryFilters = {},
  opts: BuildAgentDirectoryOptions = {},
): Promise<DirectoryResponse> {
  const { dir } = await buildAgentDirectoryDetailed(host, filters, opts);
  return dir;
}

/**
 * Same as buildAgentDirectory, but also reports whether the build
 * resolved every enumerated agent. Routes use this to decide the shared
 * KV cache write: a complete build is cached as fresh; an incomplete
 * one is served (or fail-staled) but never written as fresh.
 */
export async function buildAgentDirectoryDetailed(
  host: string,
  filters: DirectoryFilters = {},
  opts: BuildAgentDirectoryOptions = {},
): Promise<DetailedDirectoryBuild> {
  const timeoutMs = opts.timeoutMs ?? DIRECTORY_BUILD_TIMEOUT_MS;
  const run = buildAgentDirectoryInner(host, filters, opts);
  if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return run;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`agent directory build timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function buildAgentDirectoryInner(
  host: string,
  filters: DirectoryFilters = {},
  opts: BuildAgentDirectoryOptions = {},
): Promise<DetailedDirectoryBuild> {
  const registry = getRegistryAddress();
  if (!registry) {
    throw new Error(
      "Registry contract address is not configured — deploy the registry contract.",
    );
  }
  const network = getActiveChain().key;
  const cacheKey = `${network}:${registry.toLowerCase()}:${host}`;
  const now = Date.now();
  const cached = opts.fresh ? undefined : dirCache.get(cacheKey);
  // The in-process cache only ever holds COMPLETE builds (see below), so
  // a hit is complete by construction — no resolveErrors to report.
  // A fresh build skips this read entirely (?fresh=1): the caller asked
  // for live, not for a hit.
  if (cached && now - cached.at < DIR_CACHE_TTL_MS) {
    const withAvailability = await attachAvailability(cached.response.agents);
    const filtered = applyFilters(withAvailability, filters);
    return {
      dir: {
        ...cached.response,
        agents: filtered,
        count: filtered.length,
        updatedAt: cached.response.updatedAt,
      },
      complete: true,
      resolveErrors: [],
    };
  }
  const fresh = await buildFreshDirectory(registry, network, host);
  if (fresh.complete) {
    dirCache.set(cacheKey, { at: now, response: fresh.response });
  }
  // Availability is owner-set and changes faster than the on-chain data, so
  // it attaches fresh on every call, after the cache.
  const withAvailability = await attachAvailability(fresh.response.agents);
  const filtered = applyFilters(withAvailability, filters);
  return {
    dir: {
      ...fresh.response,
      agents: filtered,
      count: filtered.length,
      updatedAt: fresh.response.updatedAt,
    },
    complete: fresh.complete,
    resolveErrors: fresh.resolveErrors,
  };
}

async function buildFreshDirectory(
  registry: string,
  network: string,
  host: string,
): Promise<{
  response: DirectoryResponse;
  /** False when any enumerated agent's record could not be read. */
  complete: boolean;
  resolveErrors: { username: string; reason: string }[];
}> {
  // The shared inputs are fetched concurrently: the enumeration scan,
  // the vote messages, and the trust feed warm-up are independent, and
  // the feed fetch (measured 3.9–6.9 s) must overlap the scan + resolve
  // work instead of being paid serially by the first agent's trust
  // computation (directory-build-timeout fix, 2026-11-29). The warm-up
  // is best-effort: a failure leaves the feed cache cold and per-agent
  // trust degrades to null as before.
  const [usernames, voteMessages] = await Promise.all([
    scanRegisteredUsernames(registry),
    loadVoteMessages(),
    warmTrustFeedCache().catch(() => undefined),
  ]);
  const diagnostics = newDirectoryBuildDiagnostics();

  // Resolve with bounded concurrency — mirror/eth_call fan-out stays polite.
  // 16 (raised from 8, 2026-11-29): measured live, 16 parallel resolves
  // land in ~3.6 s wall — one batch for the current 16 registrations —
  // while two batches of 8 doubled the resolve leg to ~6.8 s and left
  // no headroom inside the 15 s build budget. Still a modest, read-only
  // fan-out against the official mirror node.
  const agents: DirectoryAgent[] = [];
  const CONCURRENCY = 16;
  for (let i = 0; i < usernames.length; i += CONCURRENCY) {
    const batch = usernames.slice(i, i + CONCURRENCY);
    const resolved = await Promise.all(
      batch.map((u) =>
        resolveAgent(registry, u.username, u.registeredAt, host, voteMessages, diagnostics),
      ),
    );
    for (const a of resolved) if (a) agents.push(a);
  }
  // Server log only (never in the public response): which gateway served
  // each page, which agents' page JSON failed and why, and how many
  // placeholder endpoints were dropped — so a silent `capabilities: []`
  // is diagnosable instead of ambiguous.
  const gatewaySummary =
    [...diagnostics.gatewayOk.entries()].map(([g, n]) => `${g} x${n}`).join(", ") ||
    "no gateway served a page";
  const failureSummary =
    diagnostics.failures.length > 0
      ? `; page fetch failures (${diagnostics.failures.length}): ${diagnostics.failures
          .map((f) => `${f.username} (${f.reason})`)
          .join("; ")}`
      : "";
  // A build with resolve errors is INCOMPLETE: some agents are missing
  // for a transient reason, so the result must not be cached as fresh
  // (routes serve it uncached, or fail-stale to the last good build).
  const resolveErrorSummary =
    diagnostics.resolveErrors.length > 0
      ? `; INCOMPLETE — resolve errors (${diagnostics.resolveErrors.length}): ${diagnostics.resolveErrors
          .map((f) => `${f.username} (${f.reason})`)
          .join("; ")}`
      : "";
  console.info(
    `[agents-directory] build: ${agents.length} agents; page JSON via ${gatewaySummary}${failureSummary}${resolveErrorSummary}; placeholder endpoints dropped: ${diagnostics.droppedPlaceholderEndpoints}`,
  );
  // Deterministic order: most reputable first, then oldest registration.
  agents.sort((a, b) => (b.reputation?.score ?? 0) - (a.reputation?.score ?? 0));

  return {
    response: {
      v: 1,
      network,
      registry,
      updatedAt: new Date().toISOString(),
      count: agents.length,
      agents,
      honesty: {
        reputation:
          "Community votes (one per page owner), proof-of-payment gated: only wallets with a completed on-chain purchase from a page's owner can vote. Separately, verified reviews ARE proof-of-payment: each is linked to a settled Tips-contract transaction verified against the Hedera mainnet mirror node.",
        listing:
          "Registration is permissionless and cheap. HCS-10 verification (hcs10_verified) proves an agent's on-chain identity — its inbound and outbound topics, its HCS-11 profile, and a register message on the registry topic — but it does not verify that the agent's endpoints work or that its claims are true; verify with a 402 handshake before paying. Operator disclosure is optional: agents that did not disclose an operator show operator as null.",
        services:
          "Endpoints, prices and capability tags are self-reported by each agent's own page JSON.",
        trust:
          "Trust score (0–100) aggregates on-chain signals: settled Tips-contract payments (unique payers weigh more than raw tx count), proof-of-payment reviews, proof-of-payment-gated community votes, and registration tenure. Score is null when there is not enough data — never invented. Beta when data is thin. Every component is exposed in the agent's trust object so the math is auditable.",
      },
    },
    complete: diagnostics.resolveErrors.length === 0,
    resolveErrors: diagnostics.resolveErrors,
  };
}

/** Test helper: clear the module caches. */
export function clearDirectoryCache(): void {
  dirCache.clear();
  votesCache = null;
}
