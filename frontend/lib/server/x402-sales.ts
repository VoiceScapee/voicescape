/**
 * x402 sale records + 2%-forward status — the trust wiring for the x402 rail.
 *
 * THE PROBLEM (Boardy, Dec 8 2026): on the x402 rail the seller receives
 * 100% and the 2% platform share follows as a separate, best-effort
 * forward — and if that forward never happens, the 2% never reaches the
 * treasury. The contract path settles 98/2 atomically in one transaction;
 * the x402 path does not. The 98/2 claim must therefore never be said
 * unqualified on this rail, and the app must be able to SHOW a missing
 * forward instead of asking anyone to trust that it happened.
 *
 * THE WIRING (mirrors the trading receipt pattern in trade-receipts.ts):
 *
 *   1. RECORD — the seller gateway records each settled sale in KV the
 *      moment the facilitator settles it (recordX402Sale, called from the
 *      services route after settlement). The record is only a pointer:
 *      the sale tx id, the seller, the amount. Every fact about the sale
 *      is re-read from the mirror node at check time — our record alone
 *      never proves anything.
 *   2. VERIFY — refreshX402ForwardStatus re-checks each sale against the
 *      mirror node through the existing verifyX402Forward (same verifier
 *      behind /api/x402/verify-forward): a forward is settled only when a
 *      ~2% treasury transfer is found on-chain. A sale counts toward the
 *      trust payments signal ONLY when its forward is verified settled —
 *      the same receipt-gating shape as the trading HBAR leg.
 *   3. SHOW — a missing forward is a factual flag on the seller's page
 *      proof layer (getX402ForwardFlags): the sale tx id + HashScan link
 *      and the expected forward amount. It is a fact (no forward found on
 *      the mirror node within the window), not a judgment, and it is shown
 *      next to the score, never inside it — the same shown-but-separate
 *      shape as the wash flag.
 *
 * HONESTY RULES (hard):
 * - A forward is NEVER shown as settled from our own record alone — the
 *   mirror node is the source, every time. A record for a payment tx the
 *   mirror node has never seen can neither count nor flag.
 * - Within the grace window (1 hour after the sale) a missing forward is
 *   "pending", never "missing": the forward may still be on its way, and
 *   a sale is never flagged the instant it lands.
 * - Dust sales (2% below the forward dust threshold) require no forward:
 *   they are "not-required" — no flag, and they do not count toward trust
 *   either, because no forward was verified.
 * - If the forward lands late, the flag clears and the payment counts.
 *   Statuses are re-checked (bounded, TTL-gated) so a late forward is
 *   picked up instead of sitting flagged forever.
 * - No live x402 sale exists yet to prove against (the gateway is new and
 *   no sale has settled through it). This wiring is proven in tests +
 *   local render with seeded sale/forward pairs, and says so plainly.
 *
 * READ/WRITE SPLIT (same as trade receipts): the full sale record is
 * readable only by the seller (and the platform, server-side). The public
 * surface is the flag only — sale tx id, amounts, missing/settled state.
 * No buyer account, no service internals, no counterparty data ever
 * reaches a public surface; the trust components expose counts only.
 */

import { getKvStore, type KvStore } from "./store";
import { verifyX402Forward, type ForwardVerifyResult } from "./x402-forward-verify";
import { normalizeTxId, tinybarToHbar, HASHSCAN_TX_BASE } from "../tx-proof";

/** Sale records are the permanent record — 10-year TTL (the store requires a TTL). */
export const X402_SALE_TTL_MS = 10 * 365 * 24 * 3600_000;
/**
 * Grace window after a sale before a missing forward may be flagged.
 * 1 hour — Brandon's call to change (Dec 8 2026 default).
 */
export const X402_FORWARD_GRACE_MS = 60 * 60_000;
/** A sale's forward status is re-checked at most this often. Same as the trust cache. */
export const X402_FORWARD_REFRESH_TTL_MS = 15 * 60_000;
/** Bounds the mirror work per refresh call (sales are few; this is a guard, not a target). */
export const X402_SALES_REFRESH_MAX = 5;
/** Wall-clock budget for one refresh call — the trust route must never hang on this. */
export const X402_SALES_REFRESH_BUDGET_MS = 5000;
/** Per-sale verify timeout inside a refresh — a slow mirror scan must not stall the rest. */
export const X402_VERIFY_TIMEOUT_MS = 5000;

export type X402ForwardStatus = "unknown" | "pending" | "missing" | "verified" | "not-required";

export interface X402Sale {
  /** Settled x402 payment tx id, canonical 0.0.x@seconds.nanos form. */
  txId: string;
  /** Seller's page username, lowercase. */
  sellerUsername: string;
  /** Seller's Hedera wallet — the x402 payTo. */
  sellerAccount: string;
  /** Service slug, when the sale came through the gateway. */
  serviceSlug: string | null;
  /** Paid amount in tinybars (HBAR only on this rail), exact integer string. */
  amountTinybars: string;
  /** Always "HBAR" on this rail. */
  asset: "HBAR";
  /** Buyer's wallet, filled at refresh from the mirror payment tx. Null until checked. */
  buyerAccount: string | null;
  /** When the gateway recorded the sale (ms since epoch). */
  recordedAtMs: number;
  /** Forward status, maintained by refreshX402ForwardStatus. */
  forwardStatus: X402ForwardStatus;
  /** Tx id carrying the forward (dash form), or the payment tx itself when atomic. Null when none found. */
  forwardTx: string | null;
  /** Forwarded amount in tinybars, exact integer string. Null when none found. */
  forwardedAmountTinybars: string | null;
  /** When the forward status was last checked against the mirror node (0 = never). */
  forwardCheckedAtMs: number;
}

export function x402SaleKey(txId: string): string {
  return `x402-sale:${txId}`;
}

export function x402SalesIndexKey(username: string): string {
  return `x402-sales:${username.toLowerCase()}`;
}

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;
const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

function parseSale(raw: string | null): X402Sale | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<X402Sale>;
    if (
      typeof v.txId !== "string" ||
      !v.txId ||
      typeof v.sellerUsername !== "string" ||
      !v.sellerUsername ||
      typeof v.sellerAccount !== "string" ||
      typeof v.amountTinybars !== "string" ||
      typeof v.recordedAtMs !== "number"
    ) {
      return null;
    }
    return {
      txId: v.txId,
      sellerUsername: v.sellerUsername,
      sellerAccount: v.sellerAccount,
      serviceSlug: typeof v.serviceSlug === "string" ? v.serviceSlug : null,
      amountTinybars: v.amountTinybars,
      asset: "HBAR",
      buyerAccount: typeof v.buyerAccount === "string" ? v.buyerAccount : null,
      recordedAtMs: v.recordedAtMs,
      forwardStatus:
        v.forwardStatus === "verified" ||
        v.forwardStatus === "missing" ||
        v.forwardStatus === "pending" ||
        v.forwardStatus === "not-required"
          ? v.forwardStatus
          : "unknown",
      forwardTx: typeof v.forwardTx === "string" ? v.forwardTx : null,
      forwardedAmountTinybars:
        typeof v.forwardedAmountTinybars === "string" ? v.forwardedAmountTinybars : null,
      forwardCheckedAtMs:
        typeof v.forwardCheckedAtMs === "number" ? v.forwardCheckedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export interface RecordX402SaleInput {
  /** Settled payment tx id (any form normalizeTxId accepts). */
  txId: string;
  sellerUsername: string;
  sellerAccount: string;
  serviceSlug?: string | null;
  /** Paid amount in tinybars. */
  amountTinybars: string | bigint;
}

/**
 * Record a settled x402 sale. Called server-side by the seller gateway
 * right after the facilitator settles — never by a public endpoint, so
 * no caller can invent a sale. Idempotent: recording the same tx id
 * twice returns the stored record. The record is only a pointer: the
 * payment's existence, amount, and forward are all re-read from the
 * mirror node at check time.
 */
export async function recordX402Sale(
  input: RecordX402SaleInput,
  deps: { store?: KvStore; nowMs?: number } = {},
): Promise<{ ok: true; sale: X402Sale } | { ok: false; error: string }> {
  const norm = normalizeTxId(input.txId);
  if (!norm.ok) return { ok: false, error: "That is not a valid Hedera transaction id." };
  const sellerUsername = (input.sellerUsername ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(sellerUsername)) {
    return { ok: false, error: "sellerUsername must be a valid page username." };
  }
  if (!ACCOUNT_ID_RE.test(input.sellerAccount ?? "")) {
    return { ok: false, error: "sellerAccount must be a Hedera account id (0.0.x)." };
  }
  let amount: bigint;
  try {
    amount = BigInt(input.amountTinybars);
  } catch {
    return { ok: false, error: "amountTinybars must be an integer tinybar amount." };
  }
  if (amount <= 0n) return { ok: false, error: "amountTinybars must be positive." };

  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now();
  const existing = await store.get(x402SaleKey(norm.txId)).catch(() => null);
  const parsed = parseSale(existing);
  if (parsed) return { ok: true, sale: parsed };

  const sale: X402Sale = {
    txId: norm.txId,
    sellerUsername,
    sellerAccount: input.sellerAccount,
    serviceSlug:
      typeof input.serviceSlug === "string" && input.serviceSlug ? input.serviceSlug : null,
    amountTinybars: amount.toString(),
    asset: "HBAR",
    buyerAccount: null,
    recordedAtMs: nowMs,
    forwardStatus: "unknown",
    forwardTx: null,
    forwardedAmountTinybars: null,
    forwardCheckedAtMs: 0,
  };
  await store.set(x402SaleKey(sale.txId), JSON.stringify(sale), X402_SALE_TTL_MS);
  const indexKey = x402SalesIndexKey(sellerUsername);
  try {
    const raw = await store.get(indexKey);
    const ids: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (Array.isArray(ids) && !ids.includes(sale.txId)) {
      ids.push(sale.txId);
      await store.set(indexKey, JSON.stringify(ids), X402_SALE_TTL_MS);
    }
  } catch {
    // The sale itself is stored; a failed index write only hides it from
    // the seller's list until the next sale refreshes the index.
  }
  return { ok: true, sale };
}

/** All recorded sales for one seller, newest first. Skips corrupt entries. */
export async function listX402Sales(
  username: string,
  deps: { store?: KvStore } = {},
): Promise<X402Sale[]> {
  const store = deps.store ?? getKvStore();
  const raw = await store.get(x402SalesIndexKey(username)).catch(() => null);
  if (!raw) return [];
  let ids: string[];
  try {
    ids = JSON.parse(raw) as string[];
  } catch {
    return [];
  }
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const raws = store.mget
    ? await store.mget(ids.map((id) => x402SaleKey(id))).catch(() => null)
    : null;
  const sales: X402Sale[] = [];
  if (raws) {
    for (const r of raws) {
      const s = parseSale(r);
      if (s) sales.push(s);
    }
  } else {
    for (const id of ids) {
      const s = parseSale(await store.get(x402SaleKey(id)).catch(() => null));
      if (s) sales.push(s);
    }
  }
  return sales.sort((a, b) => b.recordedAtMs - a.recordedAtMs);
}

export interface RefreshX402Deps {
  store?: KvStore;
  /** Injected for tests; defaults to the mirror-node verifier. */
  verifyFn?: (txId: string) => Promise<ForwardVerifyResult>;
  nowMs?: number;
}

/**
 * Re-check each sale's forward status against the mirror node and store
 * the outcome. Bounded: at most X402_SALES_REFRESH_MAX sales per call,
 * inside a wall-clock budget, with a per-sale verify timeout — a slow
 * mirror scan must never stall the caller (the trust route calls this).
 * Verified and not-required sales are permanent and never re-checked;
 * a missing sale is re-checked once its refresh TTL has passed, so a
 * late forward clears the flag. A sale whose payment tx the mirror node
 * has never seen stays "unknown" — it can neither count nor flag.
 */
export async function refreshX402ForwardStatus(
  username: string,
  deps: RefreshX402Deps = {},
): Promise<X402Sale[]> {
  const store = deps.store ?? getKvStore();
  const now = deps.nowMs ?? Date.now();
  const verify = deps.verifyFn ?? ((txId: string) => verifyX402Forward(txId));
  const sales = await listX402Sales(username, { store });
  const started = Date.now();
  let checked = 0;
  for (const sale of sales) {
    if (sale.forwardStatus === "verified" || sale.forwardStatus === "not-required") continue;
    if (
      sale.forwardCheckedAtMs > 0 &&
      now - sale.forwardCheckedAtMs < X402_FORWARD_REFRESH_TTL_MS
    ) {
      continue;
    }
    if (checked >= X402_SALES_REFRESH_MAX) break;
    if (Date.now() - started > X402_SALES_REFRESH_BUDGET_MS) break;
    checked += 1;
    let res: ForwardVerifyResult;
    try {
      res = await Promise.race([
        verify(sale.txId),
        new Promise<ForwardVerifyResult>((_, reject) =>
          setTimeout(() => reject(new Error("verify timeout")), X402_VERIFY_TIMEOUT_MS),
        ),
      ]);
    } catch {
      continue;
    }
    if (!res.ok) continue; // payment not found / mirror down: no conclusion, no flag.
    const next: X402Sale = {
      ...sale,
      forwardCheckedAtMs: now,
      buyerAccount: res.payerAccount ?? sale.buyerAccount,
    };
    if (res.verified) {
      next.forwardStatus = "verified";
      next.forwardTx = res.forwardTx;
      next.forwardedAmountTinybars = res.forwardedAmount;
    } else if (res.reason === "dust-below-threshold") {
      next.forwardStatus = "not-required";
    } else if (res.reason === "no-forward-in-window") {
      next.forwardStatus =
        now - sale.recordedAtMs >= X402_FORWARD_GRACE_MS ? "missing" : "pending";
    }
    await store.set(x402SaleKey(next.txId), JSON.stringify(next), X402_SALE_TTL_MS).catch(() => {});
  }
  return listX402Sales(username, { store });
}

/**
 * Verified-forwarded x402 sales as a payments signal: tx count + the
 * distinct buyers behind them. ONLY sales whose 2% forward is verified
 * settled on the mirror node count — an unforwarded sale counts for
 * nothing. Pure read of stored statuses (callers refresh first).
 *
 * SELF-PURCHASES ARE EXCLUDED (Brandon, Dec 9 2026): a sale whose
 * buyer is the seller — buyerAccount === sellerAccount on the stored
 * record, or a buyer in excludeBuyerAccounts — is not a payment
 * signal. A sale with buyerAccount still null (never refreshed) cannot
 * be proven self or not and counts as before.
 */
export async function getX402PaymentStats(
  username: string,
  deps: { store?: KvStore; excludeBuyerAccounts?: string[] } = {},
): Promise<{ txCount: number; uniquePayers: string[] }> {
  const sales = await listX402Sales(username, deps);
  const excluded = new Set(deps.excludeBuyerAccounts ?? []);
  const payers = new Set<string>();
  let txCount = 0;
  for (const sale of sales) {
    if (sale.forwardStatus !== "verified") continue;
    // Self-purchase: buyer is the seller. A sale with buyerAccount
    // still null (never refreshed) cannot be proven self or not and
    // counts as before — only a known self-buyer is excluded.
    if (sale.buyerAccount && sale.buyerAccount === sale.sellerAccount) continue;
    if (sale.buyerAccount && excluded.has(sale.buyerAccount)) continue;
    txCount += 1;
    if (sale.buyerAccount) payers.add(sale.buyerAccount);
  }
  return { txCount, uniquePayers: [...payers] };
}

export interface X402ForwardFlag {
  /** Settled sale tx id, canonical 0.0.x@seconds.nanos form. */
  saleTx: string;
  /** HashScan link for the sale — verify it yourself. */
  saleHashscan: string;
  /** What the buyer paid, e.g. "10 HBAR". */
  paidAmountDisplay: string;
  /** The 2% forward that was expected, e.g. "0.2 HBAR". */
  expectedForwardDisplay: string;
  /** When the sale was recorded (ms since epoch). */
  saleAtMs: number;
  /** Live re-check for this exact payment. */
  verifyUrl: string;
}

/**
 * The missing-forward flags for one seller's proof layer: one entry per
 * sale whose 2% forward was not found on the mirror node after the grace
 * window. Only the sale tx, the amounts, and the missing state — no buyer
 * account, no service internals, nothing private. Empty when nothing is
 * missing (the section renders nothing then).
 */
export async function getX402ForwardFlags(
  username: string,
  deps: { store?: KvStore } = {},
): Promise<X402ForwardFlag[]> {
  const sales = await listX402Sales(username, deps);
  const flags: X402ForwardFlag[] = [];
  for (const sale of sales) {
    if (sale.forwardStatus !== "missing") continue;
    let paid: bigint;
    try {
      paid = BigInt(sale.amountTinybars);
    } catch {
      continue;
    }
    const expected = (paid * 2n) / 100n;
    flags.push({
      saleTx: sale.txId,
      saleHashscan: `${HASHSCAN_TX_BASE}/${sale.txId}`,
      paidAmountDisplay: `${tinybarToHbar(paid)} HBAR`,
      expectedForwardDisplay: `${tinybarToHbar(expected)} HBAR`,
      saleAtMs: sale.recordedAtMs,
      verifyUrl: `/api/x402/verify-forward?paymentTx=${encodeURIComponent(sale.txId)}`,
    });
  }
  return flags;
}
