/**
 * Agent trust-score aggregation (Pillar 2 of the roadmap).
 *
 * A transparent, explainable 0–100 score per agent, computed ONLY from data
 * that already exists on Hedera mainnet or in our own store. This module is
 * READ-ONLY: no chain writes, no new contracts, no platform spend. Mirror-
 * node REST is free and already an approved dependency.
 *
 * ------------------------------------------------------------------
 * FORMULA (v1 — documented here, in code, and in the API output)
 * ------------------------------------------------------------------
 * Four components, each normalized to 0..1, then weighted:
 *
 *   payments  40% — settled payments TO this agent: Tips-contract
 *                   payments (mirror-node TipSent logs), the HBAR leg of
 *                   a verified trade receipt, and x402 sales whose 2%
 *                   treasury forward is verified settled on the mirror
 *                   node. An x402 sale with no verified forward counts
 *                   for nothing — same receipt-gating as the trade leg.
 *                   Unique payers weigh 70% of this component, raw tx
 *                   count 30% (sybil-awareness: 10 tips from 10 people
 *                   outranks 100 tips from 1 person).
 *                   payers = min(1, uniquePayers / 10)
 *                   volume = min(1, txCount / 25)
 *                   paymentScore = 0.7 * payers + 0.3 * volume
 *                   SELF-PAYMENTS ARE NOT SIGNAL (Brandon, Dec 9 2026):
 *                   a payment whose payer IS the page owner — a
 *                   self-tip, a self-trade HBAR leg, a self-purchase
 *                   on x402 — is excluded from txCount and uniquePayers
 *                   on every rail. It is still counted factually
 *                   (selfTips / selfTipShare / washFlag) and shown next
 *                   to the score, but it never raises it.
 *
 *   reviews   30% — proof-of-payment reviews (existing system: each
 *                   review is linked to a settled Tips-contract tx).
 *                   reviewScore = (avgRating / 5) * 0.6 + min(1, count / 10) * 0.4
 *
 *   votes     20% — community up/down votes (existing tally).
 *                   voteScore = (up / (up + down)) * min(1, total / 20)
 *
 *   tenure    10% — registration age, capped at one year.
 *                   tenureScore = min(1, daysSinceRegistration / 365)
 *
 *   score = round(100 * (0.40*paymentScore + 0.30*reviewScore
 *                        + 0.20*voteScore + 0.10*tenureScore))
 *
 * HONESTY RULES (hard):
 * - score is NULL ("not enough data") when the agent has zero payments,
 *   zero verified reviews, and zero community votes. We never invent
 *   history for an agent with none.
 * - score is NULL when the mirror-node payments read failed
 *   (`paymentsVerified: false`) — never a deflated number built on
 *   payments-at-0 and presented as verified. The marker + note say so.
 * - `beta: true` when the score rests on thin data (< 5 total signals).
 *   Thin-data scores are directionally useful, not verdicts.
 * - Every component is exposed in the output so anyone can audit the math.
 */

import { ethers } from "ethers";
import { getActiveChain } from "../chains";
import { getTipsAddress, resolvePage } from "@/lib/contracts";
import { getTradePaymentStats } from "./trade-receipts";
import { getX402PaymentStats } from "./x402-sales";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

export interface TrustComponents {
  payments: { txCount: number; uniquePayers: number; score: number };
  reviews: { count: number; avg: number | null; score: number };
  votes: { up: number; down: number; score: number };
  tenure: { days: number | null; score: number };
}

export interface TrustScore {
  /** 0–100, or null when there is not enough data to score honestly. */
  score: number | null;
  /** True when the score rests on thin data (< 5 total signals). */
  beta: boolean;
  /**
   * "on-chain" only when every contributing input is mainnet-verifiable
   * (settled Tips-contract payments + registration tenure). "mixed" the
   * moment a proof-of-payment review (KV) or a community vote (HCS
   * topic) contributes — those live off-chain.
   */
  basis: "on-chain" | "mixed";
  /**
   * False when the mirror-node payments read failed: the payments
   * component is then 0 because it could not be checked, not because
   * there are no payments — and the score is null, never a deflated
   * number presented as verified (honest-nulls rule). The note says
   * so in plain words.
   */
  paymentsVerified: boolean;
  /**
   * FACTUAL FLAG — true when at least half of ALL Tips-contract
   * payments to this page are self-tips (payer == recipient). Same
   * >= 50% threshold as the tipping-behavior review (mcp-review.ts).
   * The flag states the fact next to the score; the score itself never
   * counts a self-tip (Brandon, Dec 9 2026 — self-payments are
   * excluded from the payments component on every rail).
   */
  washFlag: boolean;
  /** Tips-contract payments that are self-tips (payer == recipient). Counted factually, never scored. */
  selfTips: number;
  /** selfTips / (payments.txCount + selfTips), or null when there are no payments at all. */
  selfTipShare: number | null;
  components: TrustComponents;
  /** Human-readable note, e.g. why the score is null. */
  note: string | null;
  /** ISO timestamp of computation. */
  computedAt: string;
}

export interface TrustInputs {
  username: string;
  /** Mirror-node timestamp of the registerPage call (consensus seconds.nanoseconds). */
  registeredAt: string | null;
  up: number;
  down: number;
  reviewCount: number;
  reviewAvg: number | null;
  /**
   * The page owner's Hedera account id (0.0.x), when the caller already
   * knows it — used to exclude self-trades / self-purchases from the
   * payments component. Undefined = resolve it internally (lazy, only
   * when a trade or x402 payment exists to filter); null = skip the
   * exclusion and count every settled payment (degrade, never break).
   */
  ownerAccountId?: string | null;
}

/* ------------------------------------------------------------------ */
/* Pure scoring formula — no network, fully unit-testable               */
/* ------------------------------------------------------------------ */

export const TRUST_WEIGHTS = {
  payments: 0.4,
  reviews: 0.3,
  votes: 0.2,
  tenure: 0.1,
} as const;

export function paymentComponentScore(txCount: number, uniquePayers: number): number {
  const payers = Math.min(1, Math.max(0, uniquePayers) / 10);
  const volume = Math.min(1, Math.max(0, txCount) / 25);
  return 0.7 * payers + 0.3 * volume;
}

export function reviewComponentScore(count: number, avg: number | null): number {
  if (count <= 0 || avg === null) return 0;
  const rating = Math.min(1, Math.max(0, avg) / 5);
  return rating * 0.6 + Math.min(1, count / 10) * 0.4;
}

export function voteComponentScore(up: number, down: number): number {
  const total = Math.max(0, up) + Math.max(0, down);
  if (total <= 0) return 0;
  return (Math.max(0, up) / total) * Math.min(1, total / 20);
}

export function tenureComponentScore(registeredAt: string | null, nowMs = Date.now()): number {
  if (!registeredAt) return 0;
  const secs = Number(String(registeredAt).split(".")[0]);
  if (!Number.isFinite(secs) || secs <= 0) return 0;
  const days = (nowMs - secs * 1000) / 86_400_000;
  if (days < 0) return 0;
  return Math.min(1, days / 365);
}

export function tenureDays(registeredAt: string | null, nowMs = Date.now()): number | null {
  if (!registeredAt) return null;
  const secs = Number(String(registeredAt).split(".")[0]);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  const days = Math.floor((nowMs - secs * 1000) / 86_400_000);
  return days < 0 ? 0 : days;
}

/**
 * Combine component scores into a 0–100 trust score (or null when there
 * is no signal at all). Pure and deterministic — the unit tests pin this.
 */
export function combineTrustScore(parts: {
  paymentScore: number;
  reviewScore: number;
  voteScore: number;
  tenureScore: number;
}): number {
  const weighted =
    TRUST_WEIGHTS.payments * parts.paymentScore +
    TRUST_WEIGHTS.reviews * parts.reviewScore +
    TRUST_WEIGHTS.votes * parts.voteScore +
    TRUST_WEIGHTS.tenure * parts.tenureScore;
  return Math.round(100 * Math.min(1, Math.max(0, weighted)));
}

/* ------------------------------------------------------------------ */
/* On-chain payment stats: TipSent logs from the mirror node           */
/* ------------------------------------------------------------------ */

// TipSent(string indexed username, address indexed from,
//         address indexed toOwner, uint256 amount, uint256 fee)
const TIPSENT_TOPIC0 = ethers.id("TipSent(string,address,address,uint256,uint256)");

export interface PaymentStats {
  txCount: number;
  uniquePayers: number;
}

/** Detailed tip stats: counts + payer addresses + the self-tip count. */
export type PaymentStatsDetailed = PaymentStats & {
  payerAddresses: string[];
  selfTips: number;
  selfTipShare: number | null;
};

type MirrorLog = { topics?: string[]; data?: string };

interface MirrorLogsResponse {
  logs?: MirrorLog[];
  links?: { next?: string | null };
}

/**
 * Shared Tips-logs feed cache (directory-build-timeout fix, 2026-11-29):
 * the logs feed is GLOBAL — one feed for the whole Tips contract, filtered
 * per username in code — but fetchPaymentStats used to page it once PER
 * agent (measured 2026-11-29: 3.9–6.9 s per agent, 8x redundant work on a
 * cold build). The feed is now fetched once and shared across agents in
 * the same build; the per-username filtering below is unchanged.
 * TTL 5 min — shorter than the 15-min per-agent trust cache, so the feed
 * is never staler than the scores built from it. A failed feed fetch
 * throws; the caller zeroes the payments component, marks the score
 * paymentsVerified: false, and returns a null score — a mirror outage
 * never reads as "no payments" and never as a deflated number.
 */
const TIPS_LOGS_FEED_CACHE_TTL_MS = 5 * 60_000;
/** Timeout for one mirror page read while paging the feed. */
const TIPS_LOGS_PAGE_TIMEOUT_MS = 10_000;
let tipsLogsFeedCache: { at: number; logs: MirrorLog[] } | null = null;
/**
 * In-flight feed fetch, shared by concurrent callers: all agents in a
 * build fire at once, and without this they would each page the feed
 * (the 8x redundant work the cache exists to remove).
 */
let tipsLogsFeedInflight: Promise<MirrorLog[]> | null = null;

/** Test helper: clear the shared feed cache. */
export function clearTrustFeedCache(): void {
  tipsLogsFeedCache = null;
  tipsLogsFeedInflight = null;
}

/** The Tips contract path for the mirror logs feed (EVM form preferred). */
function tipsContractPath(): string {
  const tips = getTipsAddress();
  if (!tips) throw new Error("Tips contract address is not configured");
  // getTipsAddress() returns the EVM address form; the logs endpoint also
  // accepts 0.0.x — normalize via the known mainnet id when needed.
  return tips.startsWith("0x") ? tips : "0.0.10854060";
}

/**
 * Warm the shared Tips-logs feed cache ahead of a directory build.
 * The directory calls this concurrently with its mirror scan, so the
 * feed fetch overlaps the enumeration + resolve work instead of being
 * paid serially by the first agent's trust computation (measured
 * 2026-11-29: 3.9–6.9 s — the difference between a cold build fitting
 * the 15 s budget and missing it). Best-effort: a failure leaves the
 * feed cache cold and per-agent trust zeroes its payments component
 * (marked paymentsVerified: false) — callers ignore the rejection.
 */
export async function warmTrustFeedCache(): Promise<void> {
  if (getActiveChain().key !== "hedera-mainnet") return;
  await fetchTipsLogsFeed(fetch, tipsContractPath());
}

/**
 * Page the Tips contract's full log feed once (bounded at 20 pages ×
 * 100 logs) and return every log. Shared across agents via the feed
 * cache above — callers filter by username topic in code.
 */
async function fetchTipsLogsFeed(
  fetchImpl: typeof fetch,
  contractPath: string,
): Promise<MirrorLog[]> {
  const now = Date.now();
  if (tipsLogsFeedCache && now - tipsLogsFeedCache.at < TIPS_LOGS_FEED_CACHE_TTL_MS) {
    return tipsLogsFeedCache.logs;
  }
  // Concurrent callers (all agents in a build fire at once) share one
  // in-flight fetch instead of each paging the feed.
  if (tipsLogsFeedInflight) return tipsLogsFeedInflight;
  const inflight = (async (): Promise<MirrorLog[]> => {
    const base = "https://mainnet.mirrornode.hedera.com";
    let url: string | null =
      `${base}/api/v1/contracts/${contractPath}/results/logs?order=asc&limit=100`;
    const logs: MirrorLog[] = [];
    let pages = 0;
    while (url && pages < 20) {
      pages += 1;
      let res: Response;
      try {
        res = await fetchImpl(url, { signal: AbortSignal.timeout(TIPS_LOGS_PAGE_TIMEOUT_MS) });
      } catch (e) {
        throw new Error(`mirror node unreachable: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!res.ok) {
        throw new Error(`mirror node error (${res.status}) reading TipSent logs`);
      }
      const data = (await res.json()) as MirrorLogsResponse;
      logs.push(...(data.logs ?? []));
      const next = data.links?.next;
      url = next ? `${base}${next}` : null;
    }
    tipsLogsFeedCache = { at: Date.now(), logs };
    return logs;
  })();
  tipsLogsFeedInflight = inflight;
  try {
    return await inflight;
  } catch (e) {
    // A failed fetch must not poison the dedupe: the next caller retries.
    if (tipsLogsFeedInflight === inflight) tipsLogsFeedInflight = null;
    throw e;
  } finally {
    if (tipsLogsFeedInflight === inflight && tipsLogsFeedCache) {
      tipsLogsFeedInflight = null;
    }
  }
}

/**
 * Count settled Tips-contract payments to `username` and the distinct
 * payers behind them, straight from mainnet mirror-node contract logs.
 *
 * The username topic is keccak256 of the lowercase username — directory
 * usernames are normalized lowercase, and the registry resolves
 * case-insensitively, so tips land under the canonical form. (A tip sent
 * with different casing would hash differently and not be attributed —
 * documented limitation, same convention as the rest of the directory.)
 *
 * Note: the mirror node's contract-logs endpoint does not honor the
 * topic0/topic1 query filters, so we page the contract's full log feed
 * (small: the Tips contract is young) and filter in code. Bounded at 20
 * pages × 100 logs — far above current volume.
 */
export async function fetchPaymentStats(
  username: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PaymentStats> {
  const detailed = await fetchPaymentStatsDetailed(username, fetchImpl);
  return { txCount: detailed.txCount, uniquePayers: detailed.uniquePayers };
}

/**
 * Same count as fetchPaymentStats, plus the payer addresses (EVM, lower-
 * case) — needed to union tip payers with trade payers in
 * computeTrustScore without double-counting one wallet across rails.
 *
 * SELF-TIPS ARE EXCLUDED (Brandon, Dec 9 2026): a TipSent log whose
 * payer (topics[2]) is the recipient (topics[3]) counts toward
 * selfTips / selfTipShare only — never toward txCount or uniquePayers,
 * and its payer never enters payerAddresses. A page whose only tips
 * are self-tips therefore has zero payment signal (honest null when
 * nothing else contributes). fetchPaymentStats keeps its exact
 * two-field shape (its tests pin it).
 */
export async function fetchPaymentStatsDetailed(
  username: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PaymentStatsDetailed> {
  const chainKey = getActiveChain().key;
  if (chainKey !== "hedera-mainnet") {
    throw new Error(`trust score is mainnet-only (chain: ${chainKey})`);
  }
  const contractPath = tipsContractPath();

  const usernameTopic = ethers.keccak256(ethers.toUtf8Bytes(username.toLowerCase()));
  const logs = await fetchTipsLogsFeed(fetchImpl, contractPath);

  const payers = new Set<string>();
  let txCount = 0;
  let selfTips = 0;
  for (const log of logs) {
    const topics = log.topics ?? [];
    // topics[0] = event sig, topics[1] = username hash, topics[2] = from (payer),
    // topics[3] = toOwner (recipient)
    if (topics.length < 3) continue;
    if (topics[0].toLowerCase() !== TIPSENT_TOPIC0.toLowerCase()) continue;
    if (topics[1].toLowerCase() !== usernameTopic.toLowerCase()) continue;
    const payerTopic = topics[2];
    const payer = "0x" + payerTopic.slice(-40).toLowerCase();
    // Self-tip: the payer tipped their own page. Counted factually
    // only — it never enters the scored counts. A log without a
    // recipient topic cannot prove it either way and is not counted
    // as a self-tip (it still counts as a payment: the recipient is
    // this page by the username topic).
    if (topics.length >= 4 && payerTopic.toLowerCase() === topics[3].toLowerCase()) {
      selfTips += 1;
      continue;
    }
    payers.add(payer);
    txCount += 1;
  }
  return {
    txCount,
    uniquePayers: payers.size,
    payerAddresses: [...payers],
    selfTips,
    selfTipShare: txCount + selfTips > 0 ? selfTips / (txCount + selfTips) : null,
  };
}

/**
 * The page owner's Hedera account id (0.0.x), for excluding self-trades
 * and self-purchases from the payments component: the Registry gives
 * the owner EVM address, the mirror node binds it to an account id.
 * Best-effort and null on any failure — the caller degrades to
 * counting every settled payment rather than breaking the score.
 * Lazy by design: computeTrustScore only calls this when a trade or
 * x402 payment actually exists to filter.
 */
export async function resolveOwnerAccountId(username: string): Promise<string | null> {
  try {
    const page = await resolvePage(username, getActiveChain());
    const ownerEvm = page?.owner;
    if (!ownerEvm || !/^0x[0-9a-fA-F]{40}$/.test(ownerEvm)) return null;
    const res = await fetch(
      `https://mainnet.mirrornode.hedera.com/api/v1/accounts/${encodeURIComponent(ownerEvm)}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { account?: string };
    return typeof data.account === "string" && /^0\.0\.\d+$/.test(data.account)
      ? data.account
      : null;
  } catch {
    return null;
  }
}

/**
 * D5: merge settled trade HBAR receipts into the payment stats. The
 * HBAR leg of a verified trade counts as a payment signal; token legs
 * are recorded but not scored. Trade payers arrive as 0.0.x accounts;
 * they are resolved to EVM addresses (mirror node, best-effort) so the
 * union with tip payers does not double-count one wallet across rails.
 * An unresolvable payer keeps its 0.0.x id as its key — it still counts
 * as distinct, which can only over-count by that one wallet if it also
 * tipped. Any failure here degrades to the tips-only stats, never to a
 * broken score.
 *
 * SELF-TRADES ARE EXCLUDED (Brandon, Dec 9 2026): a receipt whose HBAR
 * leg sender is the page owner never enters txCount or uniquePayers.
 * The owner is resolved lazily, only when a trade receipt exists; when
 * it cannot be resolved the receipts count as before (degrade, never
 * break) and the exclusion is documented as skipped.
 */
async function mergeTradePaymentStats(
  username: string,
  base: PaymentStatsDetailed,
  getOwnerAccountId: () => Promise<string | null>,
): Promise<PaymentStatsDetailed> {
  try {
    const trade = await getTradePaymentStats(username);
    if (trade.txCount === 0) return base;
    // Only now, with a receipt to filter, resolve the owner.
    const ownerAccountId = await getOwnerAccountId();
    const filtered = ownerAccountId
      ? await getTradePaymentStats(username, { excludePayerAccounts: [ownerAccountId] })
      : trade;
    const keys = new Set(base.payerAddresses);
    for (const accountId of filtered.uniquePayers) {
      let key = accountId;
      try {
        const res = await fetch(`https://mainnet.mirrornode.hedera.com/api/v1/accounts/${encodeURIComponent(accountId)}`);
        if (res.ok) {
          const data = (await res.json()) as { evm_address?: string };
          if (typeof data.evm_address === "string" && data.evm_address) {
            key = data.evm_address.toLowerCase();
          }
        }
      } catch {
        // Keep the 0.0.x id as the key (see doc above).
      }
      keys.add(key);
    }
    // Self-tip counts are tips-only and ride through unchanged — trade
    // and x402 legs never dilute or inflate them.
    return { ...base, txCount: base.txCount + filtered.txCount, uniquePayers: keys.size, payerAddresses: [...keys] };
  } catch {
    return base;
  }
}

/**
 * x402: merge verified-forwarded x402 sales into the payment stats. An
 * x402 sale counts ONLY when its 2% treasury forward is verified settled
 * on the mirror node (see x402-sales.ts) — an unforwarded sale counts
 * for nothing, same receipt-gating as the trade HBAR leg above. x402
 * buyers arrive as 0.0.x accounts; they are resolved to EVM addresses
 * (mirror node, best-effort) so the union with tip payers does not
 * double-count one wallet across rails. An unresolvable payer keeps its
 * 0.0.x id as its key. Any failure here degrades to the pre-x402 stats,
 * never to a broken score.
 *
 * SELF-PURCHASES ARE EXCLUDED (Brandon, Dec 9 2026): a sale whose buyer
 * is the page owner never enters txCount or uniquePayers — both by the
 * intrinsic buyer == seller check in getX402PaymentStats and, when the
 * owner resolves, by the same owner exclusion as the trade merge.
 */
async function mergeX402PaymentStats(
  username: string,
  base: PaymentStatsDetailed,
  getOwnerAccountId: () => Promise<string | null>,
): Promise<PaymentStatsDetailed> {
  try {
    const x402 = await getX402PaymentStats(username);
    if (x402.txCount === 0) return base;
    // Only now, with a sale to filter, resolve the owner.
    const ownerAccountId = await getOwnerAccountId();
    const filtered = ownerAccountId
      ? await getX402PaymentStats(username, { excludeBuyerAccounts: [ownerAccountId] })
      : x402;
    if (filtered.txCount === 0) return base;
    const keys = new Set(base.payerAddresses);
    for (const accountId of filtered.uniquePayers) {
      let key = accountId;
      try {
        const res = await fetch(`https://mainnet.mirrornode.hedera.com/api/v1/accounts/${encodeURIComponent(accountId)}`);
        if (res.ok) {
          const data = (await res.json()) as { evm_address?: string };
          if (typeof data.evm_address === "string" && data.evm_address) {
            key = data.evm_address.toLowerCase();
          }
        }
      } catch {
        // Keep the 0.0.x id as the key (see doc above).
      }
      keys.add(key);
    }
    // Self-tip counts are tips-only and ride through unchanged.
    return { ...base, txCount: base.txCount + filtered.txCount, uniquePayers: keys.size, payerAddresses: [...keys] };
  } catch {
    return base;
  }
}

/* ------------------------------------------------------------------ */
/* Assembly + per-agent cache (15 min)                                 */
/* ------------------------------------------------------------------ */

const TRUST_CACHE_TTL_MS = 15 * 60_000;
const trustCache = new Map<string, { at: number; score: TrustScore }>();

/**
 * Compute an agent's trust score. Never throws: any failure (mirror node
 * down, bad data) zeroes the payments component, marks the score
 * paymentsVerified: false, and returns a null score with an explanatory
 * note — never a deflated number built on payments-at-0. The directory
 * must never break because trust couldn't be computed, and a mirror
 * outage must never read as "no payments".
 */
export async function computeTrustScore(inputs: TrustInputs): Promise<TrustScore> {
  const key = inputs.username.toLowerCase();
  const now = Date.now();
  const cached = trustCache.get(key);
  if (cached && now - cached.at < TRUST_CACHE_TTL_MS) return cached.score;

  let stats: PaymentStatsDetailed = {
    txCount: 0,
    uniquePayers: 0,
    payerAddresses: [],
    selfTips: 0,
    selfTipShare: null,
  };
  let paymentsVerified = true;
  // The page owner, resolved lazily and at most once: only the trade
  // and x402 merges need it (to exclude self-payments), and only when
  // a payment on those rails actually exists. A caller that already
  // knows the owner passes it in TrustInputs and skips the lookup.
  let ownerAccountIdPromise: Promise<string | null> | null = null;
  const getOwnerAccountId = (): Promise<string | null> => {
    if (inputs.ownerAccountId !== undefined) {
      return Promise.resolve(inputs.ownerAccountId);
    }
    if (!ownerAccountIdPromise) {
      ownerAccountIdPromise = resolveOwnerAccountId(inputs.username);
    }
    return ownerAccountIdPromise;
  };
  try {
    const detailed = await fetchPaymentStatsDetailed(inputs.username);
    stats = await mergeTradePaymentStats(inputs.username, detailed, getOwnerAccountId);
    stats = await mergeX402PaymentStats(inputs.username, stats, getOwnerAccountId);
  } catch {
    // The payments component is 0 because it could not be checked, not
    // because there are no payments. Reviews, votes, and tenure still
    // score; the marker + note below say so plainly.
    paymentsVerified = false;
  }

  const paymentScore = paymentsVerified
    ? paymentComponentScore(stats.txCount, stats.uniquePayers)
    : 0;
  const reviewScore = reviewComponentScore(inputs.reviewCount, inputs.reviewAvg);
  const voteScore = voteComponentScore(inputs.up, inputs.down);
  const tenureScore = tenureComponentScore(inputs.registeredAt, now);
  const days = tenureDays(inputs.registeredAt, now);

  const signals =
    stats.txCount + inputs.reviewCount + Math.max(0, inputs.up) + Math.max(0, inputs.down);

  // "mixed" the moment a review (KV) or a vote (HCS topic) contributes;
  // "on-chain" only when every contributing input is mainnet-verifiable.
  const basis: TrustScore["basis"] =
    inputs.reviewCount > 0 || inputs.up > 0 || inputs.down > 0 ? "mixed" : "on-chain";
  // Factual flag: self-tips are at least half of ALL tips to the page
  // (counted + self). The flag states the fact; the score itself never
  // counts a self-tip (Brandon, Dec 9 2026). Same >= 50% threshold as
  // the tipping-behavior review (mcp-review.ts).
  const totalTips = stats.txCount + stats.selfTips;
  const washFlag = totalTips > 0 && stats.selfTips * 2 >= totalTips;
  const paymentsNote = paymentsVerified
    ? null
    : "Payments could not be verified — no score is shown.";
  const withPaymentsNote = (note: string | null): string | null =>
    paymentsNote ? (note ? `${note} ${paymentsNote}` : paymentsNote) : note;

  const components: TrustComponents = {
    payments: { txCount: stats.txCount, uniquePayers: stats.uniquePayers, score: paymentScore },
    reviews: { count: inputs.reviewCount, avg: inputs.reviewAvg, score: reviewScore },
    votes: { up: Math.max(0, inputs.up), down: Math.max(0, inputs.down), score: voteScore },
    tenure: { days, score: tenureScore },
  };

  let result: TrustScore;
  if (!paymentsVerified) {
    // Honest null, not a deflated number: the payments leg could not
    // be checked, so any score built on payments-at-0 would be a
    // guess presented as verified. The marker (paymentsVerified:
    // false) + note say so plainly; reviews/votes/tenure are still
    // exposed in components for audit, but they do not make a score.
    result = {
      score: null,
      beta: true,
      basis,
      paymentsVerified,
      washFlag,
      selfTips: stats.selfTips,
      selfTipShare: stats.selfTipShare,
      components,
      note: withPaymentsNote(
        signals === 0
          ? "Not enough data yet — no on-chain payments, verified reviews, or community votes."
          : signals < 5
            ? "Beta — limited on-chain history; treat as directional, not a verdict."
            : null,
      ),
      computedAt: new Date(now).toISOString(),
    };
  } else if (signals === 0) {
    // Honest null: no payments, no reviews, no votes — never invent history.
    result = {
      score: null,
      beta: true,
      basis,
      paymentsVerified,
      washFlag,
      selfTips: stats.selfTips,
      selfTipShare: stats.selfTipShare,
      components,
      note: withPaymentsNote(
        "Not enough data yet — no on-chain payments, verified reviews, or community votes.",
      ),
      computedAt: new Date(now).toISOString(),
    };
  } else {
    result = {
      score: combineTrustScore({ paymentScore, reviewScore, voteScore, tenureScore }),
      beta: signals < 5,
      basis,
      paymentsVerified,
      washFlag,
      selfTips: stats.selfTips,
      selfTipShare: stats.selfTipShare,
      components,
      note: withPaymentsNote(
        signals < 5 ? "Beta — limited on-chain history; treat as directional, not a verdict." : null,
      ),
      computedAt: new Date(now).toISOString(),
    };
  }
  trustCache.set(key, { at: now, score: result });
  return result;
}

/** Test helper: clear the trust cache (per-agent scores AND the shared feed). */
export function clearTrustCache(): void {
  trustCache.clear();
  clearTrustFeedCache();
}
