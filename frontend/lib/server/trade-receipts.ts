/**
 * Private trade receipts: the permanent record that a trade happened.
 *
 * A receipt is recorded ONLY after the mirror node confirms the exact
 * transfers: the schedule executed, its memo matches the accept id, and
 * the executed transaction's transfers are exactly the claimed legs
 * (plus the fee leg when an HBAR leg exists) — no more, no less. Fail
 * closed on any extra transfer: a scheduled tx that moved anything else
 * is not this trade.
 *
 * The receipt is PRIVATE: readable only by the two parties (maker and
 * taker accounts), by tx id. The public surface is count + badge only —
 * no counterparty, no topic, no date (Boardy, Dec 7 2026). No public
 * badge is built in v1; the receipt is the deliverable and the badge
 * is deferred until the private receipt works.
 *
 * Attest the trade happened, nothing more — never "went well" (Boardy).
 * The HBAR leg feeds trust (D5): the HBAR recipient's page counts the
 * settled HBAR as a payment signal; token legs are recorded, not scored.
 */
import { getKvStore, type KvStore } from "./store";
import { getTreasuryId } from "../contracts";
import { toMirrorTxId } from "../prepared-tx";
import { tradeScheduleMemo, type TradeLeg } from "../trade";

export const MIRROR_API = "https://mainnet.mirrornode.hedera.com/api/v1";
/** Receipts are the permanent record — 10-year TTL (the store requires a TTL). */
export const TRADE_RECEIPT_TTL_MS = 10 * 365 * 24 * 3600_000;

export interface TradeReceipt {
  /** Executed scheduled tx id, 0.0.x@seconds.nanos. */
  txId: string;
  scheduleId: string;
  acceptId: string;
  makerUsername: string;
  takerUsername: string | null;
  makerAccount: string;
  takerAccount: string;
  makerLeg: TradeLeg;
  takerLeg: TradeLeg;
  feeTinybars: string;
  /** Who received the HBAR leg (username + account), or null for token-only trades. */
  hbarRecipientUsername: string | null;
  hbarRecipientAccount: string | null;
  hbarAmountTinybars: string | null;
  filledAtMs: number;
}

export interface TradeReceiptClaim {
  txId: string;
  scheduleId: string;
  acceptId: string;
  makerUsername: string;
  takerUsername: string | null;
  makerAccount: string;
  takerAccount: string;
  makerLeg: TradeLeg;
  takerLeg: TradeLeg;
  feeTinybars: string;
}

export function tradeReceiptKey(txId: string): string {
  return `trade-receipt:${txId}`;
}

export function tradeReceiptsHbarToKey(username: string): string {
  return `trade-receipts:hbar-to:${username.toLowerCase()}`;
}

export interface HbarReceiptEntry {
  txId: string;
  payerAccount: string;
  amountTinybars: string;
  filledAtMs: number;
}

async function fetchJson<T>(url: string, fetchFn: typeof fetch, timeoutMs = 15000): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface MirrorTransfer {
  account: string;
  amount: number;
  is_approval?: boolean;
}

interface MirrorTokenTransfer {
  token_id: string;
  account: string;
  amount: number;
}

interface MirrorTx {
  result?: string;
  scheduled?: boolean;
  transfers?: MirrorTransfer[];
  token_transfers?: MirrorTokenTransfer[];
}

interface MirrorSchedule {
  schedule_id?: string;
  memo?: string;
  memo_base64?: string;
  executed_timestamp?: string | null;
  scheduled_transaction_id?: string;
}

function expectedTransfers(claim: TradeReceiptClaim): {
  hbar: Array<{ account: string; amount: bigint }>;
  tokens: Array<{ tokenId: string; account: string; amount: bigint }>;
} {
  const hbar: Array<{ account: string; amount: bigint }> = [];
  const tokens: Array<{ tokenId: string; account: string; amount: bigint }> = [];
  const add = (from: string, to: string, leg: TradeLeg) => {
    const amount = BigInt(leg.amount);
    if (leg.asset.kind === "hbar") {
      hbar.push({ account: from, amount: -amount });
      hbar.push({ account: to, amount });
    } else {
      tokens.push({ tokenId: leg.asset.tokenId, account: from, amount: -amount });
      tokens.push({ tokenId: leg.asset.tokenId, account: to, amount });
    }
  };
  add(claim.makerAccount, claim.takerAccount, claim.makerLeg);
  add(claim.takerAccount, claim.makerAccount, claim.takerLeg);
  const fee = BigInt(claim.feeTinybars || "0");
  if (fee > 0n) {
    hbar.push({ account: claim.takerAccount, amount: -fee });
    hbar.push({ account: getTreasuryId(), amount: fee });
  }
  return { hbar, tokens };
}

/**
 * Verify a claimed trade against the mirror node. Returns the receipt
 * fields (including the HBAR recipient) on success, or a plain-words
 * error. Never trusts the claim alone.
 */
export async function verifyTradeExecution(
  claim: TradeReceiptClaim,
  opts: { fetchFn?: typeof fetch; nowMs?: number } = {},
): Promise<{ ok: true; receipt: TradeReceipt } | { ok: false; error: string }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const memo = tradeScheduleMemo(claim.acceptId);

  const schedule = await fetchJson<MirrorSchedule>(
    `${MIRROR_API}/schedules/${encodeURIComponent(claim.scheduleId)}`,
    fetchFn,
  );
  if (!schedule) return { ok: false, error: "The schedule could not be read from the mirror node yet." };
  if (!schedule.executed_timestamp) {
    return { ok: false, error: "That schedule has not executed yet — the maker may not have signed." };
  }
  let scheduleMemo = schedule.memo ?? "";
  if (!scheduleMemo && schedule.memo_base64) {
    try {
      scheduleMemo = Buffer.from(schedule.memo_base64, "base64").toString("utf-8");
    } catch {
      scheduleMemo = "";
    }
  }
  if (scheduleMemo !== memo) {
    return { ok: false, error: "That schedule is not this trade (its memo does not match)." };
  }
  if (schedule.scheduled_transaction_id !== claim.txId) {
    return { ok: false, error: "That transaction id is not the one this schedule executed." };
  }

  const tx = await fetchJson<MirrorTx>(
    `${MIRROR_API}/transactions/${encodeURIComponent(toMirrorTxId(claim.txId))}`,
    fetchFn,
  );
  if (!tx) return { ok: false, error: "That transaction could not be read from the mirror node yet." };
  if (tx.result !== "SUCCESS") return { ok: false, error: "That transaction did not succeed on-chain." };
  if (tx.scheduled !== true) return { ok: false, error: "That transaction was not a scheduled execution." };

  const expected = expectedTransfers(claim);
  const actualHbar = (tx.transfers ?? []).map((t) => ({ account: t.account, amount: BigInt(t.amount) }));
  const actualTokens = (tx.token_transfers ?? []).map((t) => ({
    tokenId: t.token_id,
    account: t.account,
    amount: BigInt(t.amount),
  }));
  // Compare NET per account: the mirror node nets an account's movements
  // in one transaction (taker +100M − 2M fee arrives as a single +98M
  // entry), so both sides are summed per account before comparing.
  // An extra transfer on either side fails the match — fail closed.
  const net = <T,>(items: T[], key: (x: T) => string, amount: (x: T) => bigint): Map<string, bigint> => {
    const m = new Map<string, bigint>();
    for (const x of items) m.set(key(x), (m.get(key(x)) ?? 0n) + amount(x));
    return m;
  };
  const sameNet = (a: Map<string, bigint>, b: Map<string, bigint>): boolean => {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) if (b.get(k) !== v) return false;
    return true;
  };
  const hbarMatch = sameNet(
    net(actualHbar, (t) => t.account, (t) => t.amount),
    net(expected.hbar, (t) => t.account, (t) => t.amount),
  );
  const tokenMatch = sameNet(
    net(actualTokens, (t) => `${t.tokenId}:${t.account}`, (t) => t.amount),
    net(expected.tokens, (t) => `${t.tokenId}:${t.account}`, (t) => t.amount),
  );
  if (!hbarMatch || !tokenMatch) {
    return {
      ok: false,
      error: "The on-chain transfers do not match the claimed trade exactly. Nothing was recorded.",
    };
  }

  // HBAR recipient (for trust D5): whichever side received the HBAR leg.
  let hbarRecipientUsername: string | null = null;
  let hbarRecipientAccount: string | null = null;
  let hbarAmountTinybars: string | null = null;
  if (claim.makerLeg.asset.kind === "hbar") {
    hbarRecipientUsername = claim.takerUsername;
    hbarRecipientAccount = claim.takerAccount;
    hbarAmountTinybars = claim.makerLeg.amount;
  } else if (claim.takerLeg.asset.kind === "hbar") {
    hbarRecipientUsername = claim.makerUsername;
    hbarRecipientAccount = claim.makerAccount;
    hbarAmountTinybars = claim.takerLeg.amount;
  }

  return {
    ok: true,
    receipt: {
      txId: claim.txId,
      scheduleId: claim.scheduleId,
      acceptId: claim.acceptId,
      makerUsername: claim.makerUsername.toLowerCase(),
      takerUsername: claim.takerUsername ? claim.takerUsername.toLowerCase() : null,
      makerAccount: claim.makerAccount,
      takerAccount: claim.takerAccount,
      makerLeg: claim.makerLeg,
      takerLeg: claim.takerLeg,
      feeTinybars: claim.feeTinybars,
      hbarRecipientUsername: hbarRecipientUsername ? hbarRecipientUsername.toLowerCase() : null,
      hbarRecipientAccount,
      hbarAmountTinybars,
      filledAtMs: nowMs,
    },
  };
}

/**
 * Verify + store a receipt. Idempotent: recording the same tx id twice
 * returns the stored receipt. Only the maker or the taker may record
 * (the caller account must be one of the two).
 */
export async function recordTradeReceipt(
  claim: TradeReceiptClaim,
  callerAccount: string,
  deps: { store?: KvStore; fetchFn?: typeof fetch; nowMs?: number } = {},
): Promise<{ ok: true; receipt: TradeReceipt } | { ok: false; error: string }> {
  if (callerAccount !== claim.makerAccount && callerAccount !== claim.takerAccount) {
    return { ok: false, error: "Only the maker or the taker can record this trade's receipt." };
  }
  const store = deps.store ?? getKvStore();
  const existing = await getTradeReceipt(claim.txId, { store });
  if (existing) return { ok: true, receipt: existing };
  const verified = await verifyTradeExecution(claim, { fetchFn: deps.fetchFn, nowMs: deps.nowMs });
  if (!verified.ok) return verified;
  const receipt = verified.receipt;
  await store.set(tradeReceiptKey(receipt.txId), JSON.stringify(receipt), TRADE_RECEIPT_TTL_MS);
  if (receipt.hbarRecipientUsername && receipt.hbarRecipientAccount && receipt.hbarAmountTinybars) {
    const indexKey = tradeReceiptsHbarToKey(receipt.hbarRecipientUsername);
    try {
      const raw = await store.get(indexKey);
      const entries: HbarReceiptEntry[] = raw ? (JSON.parse(raw) as HbarReceiptEntry[]) : [];
      if (Array.isArray(entries) && !entries.some((e) => e.txId === receipt.txId)) {
        entries.push({
          txId: receipt.txId,
          payerAccount: receipt.hbarRecipientAccount === receipt.makerAccount ? receipt.takerAccount : receipt.makerAccount,
          amountTinybars: receipt.hbarAmountTinybars,
          filledAtMs: receipt.filledAtMs,
        });
        await store.set(indexKey, JSON.stringify(entries), TRADE_RECEIPT_TTL_MS);
      }
    } catch {
      // The receipt itself is stored; a failed index write only hides it
      // from trust until the next receipt refreshes the index.
    }
  }
  return { ok: true, receipt };
}

/** Read a receipt by tx id. Callers must check party membership (see route). */
export async function getTradeReceipt(
  txId: string,
  deps: { store?: KvStore } = {},
): Promise<TradeReceipt | null> {
  const store = deps.store ?? getKvStore();
  const raw = await store.get(tradeReceiptKey(txId));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as TradeReceipt;
    if (typeof v.txId !== "string" || !v.txId) return null;
    return v;
  } catch {
    return null;
  }
}

/** D5: settled HBAR receipts for a page — tx count + unique payers. */
export async function getTradePaymentStats(
  username: string,
  deps: { store?: KvStore; excludePayerAccounts?: string[] } = {},
): Promise<{ txCount: number; uniquePayers: string[] }> {
  const store = deps.store ?? getKvStore();
  const raw = await store.get(tradeReceiptsHbarToKey(username));
  if (!raw) return { txCount: 0, uniquePayers: [] };
  try {
    const entries = JSON.parse(raw) as HbarReceiptEntry[];
    if (!Array.isArray(entries)) return { txCount: 0, uniquePayers: [] };
    const excluded = new Set(deps.excludePayerAccounts ?? []);
    const payers = new Set<string>();
    let txCount = 0;
    for (const e of entries) {
      if (typeof e.payerAccount !== "string") continue;
      // Self-trades are excluded (Brandon, Dec 9 2026): a receipt whose
      // HBAR leg sender is the page owner is not a payment signal.
      if (excluded.has(e.payerAccount)) continue;
      payers.add(e.payerAccount);
      txCount += 1;
    }
    return { txCount, uniquePayers: [...payers] };
  } catch {
    return { txCount: 0, uniquePayers: [] };
  }
}
