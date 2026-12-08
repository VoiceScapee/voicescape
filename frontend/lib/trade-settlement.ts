/**
 * Peer-to-peer trade settlement — Hedera scheduled transactions.
 *
 * No contract, no allowance, no custody, no escrow. The flow (D1):
 *   1. The taker builds ONE TransferTransaction carrying both legs
 *      (maker→taker asset A, taker→maker asset B) plus, when an HBAR
 *      leg exists, the 2% fee leg (taker→treasury, D2).
 *   2. The taker wraps it in a ScheduleCreateTransaction (memo
 *      `vs-trade:<acceptId>`, 24h expiry) and signs it in their own
 *      wallet. The schedule is created but does NOT execute yet — it
 *      still needs the maker's signature.
 *   3. The maker reviews the exact legs in their own wallet and signs
 *      (ScheduleSign). The network executes the whole transfer the
 *      moment the last required signature lands. If the maker never
 *      signs, the schedule expires and nothing moves.
 *
 * Every signature happens in the signer's own wallet (BYOK) through the
 * same DAppConnector signAndExecuteTransaction path the tip flow uses
 * (lib/tx.ts): freeze with a public client, serialize to base64, 30s
 * wallet timeout race, mirror-node check on wallet silence. The dapp
 * never sees a key.
 *
 * The schedule id is not returned by signAndExecuteTransaction, so the
 * client finds it afterwards on the mirror node by listing the taker's
 * schedules and matching the memo — the memo is the accept id, unique
 * per trade.
 *
 * Token association (Hedera rule, verified in docs): an account cannot
 * receive a token it is not associated with. Before creating the
 * schedule, both sides' associations for the tokens they RECEIVE are
 * checked on the mirror node; a missing association is fixed with a
 * one-time TokenAssociateTransaction signed in that side's own wallet.
 * Association is a one-time, per-token setup — not a per-trade cost.
 */
import {
  AccountId,
  Client,
  Hbar,
  ScheduleCreateTransaction,
  ScheduleSignTransaction,
  Timestamp,
  TokenAssociateTransaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import { getTreasuryId } from "./contracts";
import { toMirrorTxId } from "./prepared-tx";
import {
  hbarLegOf,
  isAccountId,
  tradeFeeTinybars,
  tradeScheduleMemo,
  TRADE_SCHEDULE_EXPIRY_MS,
  validateTradeLeg,
  type TradeLeg,
} from "./trade";

export const MIRROR_API = "https://mainnet.mirrornode.hedera.com/api/v1";
/** Wallet prompt timeout — same 30s as the tip flow (lib/tx.ts). */
export const TRADE_WALLET_TIMEOUT_MS = 30_000;
/** How long the taker polls the mirror for the schedule they just created. */
export const SCHEDULE_LOOKUP_TIMEOUT_MS = 60_000;

export interface TradeParties {
  makerAccount: string;
  takerAccount: string;
  makerLeg: TradeLeg;
  takerLeg: TradeLeg;
}

function sameAsset(a: TradeLeg, b: TradeLeg): boolean {
  if (a.asset.kind !== b.asset.kind) return false;
  if (a.asset.kind === "hbar") return true;
  return a.asset.tokenId === (b.asset as { tokenId: string }).tokenId;
}

/**
 * Build the inner transfer carrying both legs + the fee leg.
 * Pure construction — no network, no wallet. Throws a plain-words error
 * on anything invalid, before any signature is asked for.
 *
 * Balance check, done by hand so the wallet never shows a broken tx:
 * every asset's transfers sum to zero (HBAR legs + fee leg included).
 */
export function buildTradeTransfer(parties: TradeParties, memo: string): TransferTransaction {
  const { makerAccount, takerAccount, makerLeg, takerLeg } = parties;
  if (!isAccountId(makerAccount)) throw new Error("The maker's account id is not a Hedera account.");
  if (!isAccountId(takerAccount)) throw new Error("The taker's account id is not a Hedera account.");
  if (makerAccount === takerAccount) throw new Error("A trade needs two different accounts.");
  const makerErr = validateTradeLeg(makerLeg);
  if (makerErr) throw new Error(`The maker's leg is invalid: ${makerErr}`);
  const takerErr = validateTradeLeg(takerLeg);
  if (takerErr) throw new Error(`The taker's leg is invalid: ${takerErr}`);
  if (sameAsset(makerLeg, takerLeg)) {
    throw new Error("A trade swaps two different assets — both legs are the same asset.");
  }
  if (memo.length > 100) throw new Error("The trade memo is too long.");

  const tx = new TransferTransaction().setTransactionMemo(memo);
  addLeg(tx, makerAccount, takerAccount, makerLeg);
  addLeg(tx, takerAccount, makerAccount, takerLeg);

  // D2: 2% on the HBAR leg only, taker→treasury, inside the same tx.
  const hbarLeg = hbarLegOf(makerLeg, takerLeg);
  const fee = hbarLeg ? tradeFeeTinybars(hbarLeg.amountTinybars) : 0n;
  if (fee > 0n) {
    const treasury = getTreasuryId();
    tx.addHbarTransfer(takerAccount, Hbar.fromTinybars((-fee).toString()));
    tx.addHbarTransfer(treasury, Hbar.fromTinybars(fee.toString()));
  }
  return tx;
}

function addLeg(
  tx: TransferTransaction,
  from: string,
  to: string,
  leg: TradeLeg,
): void {
  if (leg.asset.kind === "hbar") {
    const amount = Hbar.fromTinybars(leg.amount);
    tx.addHbarTransfer(from, amount.negated());
    tx.addHbarTransfer(to, amount);
  } else {
    const amount = BigInt(leg.amount);
    tx.addTokenTransfer(leg.asset.tokenId, from, -amount);
    tx.addTokenTransfer(leg.asset.tokenId, to, amount);
  }
}

/**
 * Wrap a built transfer in a ScheduleCreateTransaction: memo carries the
 * accept id (the lookup key), expiry is 24h from now, and the schedule
 * executes the moment all required signatures are in (waitForExpiry off —
 * the default).
 */
export function buildTradeSchedule(
  transfer: TransferTransaction,
  acceptId: string,
  nowMs: number = Date.now(),
): ScheduleCreateTransaction {
  const memo = tradeScheduleMemo(acceptId);
  return new ScheduleCreateTransaction()
    .setScheduledTransaction(transfer)
    .setScheduleMemo(memo)
    .setExpirationTime(Timestamp.fromDate(new Date(nowMs + TRADE_SCHEDULE_EXPIRY_MS)))
    .setWaitForExpiry(false);
}

/** The fee leg for a trade, in tinybars — 0 when there is no HBAR leg. */
export function tradeFeeFor(parties: TradeParties): bigint {
  const hbarLeg = hbarLegOf(parties.makerLeg, parties.takerLeg);
  return hbarLeg ? tradeFeeTinybars(hbarLeg.amountTinybars) : 0n;
}

/** Which tokens each side must be associated with to RECEIVE their leg. */
export function requiredAssociations(parties: TradeParties): Array<{ account: string; tokenId: string }> {
  const out: Array<{ account: string; tokenId: string }> = [];
  if (parties.makerLeg.asset.kind === "token") {
    out.push({ account: parties.takerAccount, tokenId: parties.makerLeg.asset.tokenId });
  }
  if (parties.takerLeg.asset.kind === "token") {
    out.push({ account: parties.makerAccount, tokenId: parties.takerLeg.asset.tokenId });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wallet execution — the same shape as the tip flow (lib/tx.ts).
// ---------------------------------------------------------------------------

function publicClient(): Client {
  // Public client, no operator: only fills in node account ids for
  // freezing. Mainnet only.
  return Client.forMainnet();
}

async function signAndExecute(
  connector: DAppConnector,
  accountId: string,
  tx: TransferTransaction | ScheduleCreateTransaction | ScheduleSignTransaction | TokenAssociateTransaction,
  label: string,
): Promise<string> {
  const account = AccountId.fromString(accountId);
  // The tx id is born client-side (mirrors lib/tx.ts) so the mirror
  // check on wallet silence can look it up directly.
  tx.setTransactionId(TransactionId.generate(account));
  tx.freezeWith(publicClient());
  const txId = tx.transactionId?.toString() ?? "";
  const txBase64 = Buffer.from(tx.toBytes()).toString("base64");
  let walletResponded = false;
  try {
    await Promise.race([
      (async () => {
        await (connector.signAndExecuteTransaction as unknown as (params: object) => Promise<unknown>)({
          signerAccountId: `hedera:mainnet:${accountId}`,
          transactionList: txBase64,
        });
        walletResponded = true;
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("WALLET_TIMEOUT")), TRADE_WALLET_TIMEOUT_MS),
      ),
    ]);
  } catch (e) {
    if (e instanceof Error && e.message === "WALLET_TIMEOUT" && !walletResponded) {
      // Wallet went silent — check whether it actually landed before
      // giving up. A rejection is never broadcast, so it can never land;
      // only a timeout needs this check.
      const landed = await checkNativeTxLanded(txId);
      if (landed === "success") return txId;
      if (landed === "failed") {
        throw new Error(`The ${label} failed on-chain. No trade moved.`);
      }
      throw new Error(
        `Your wallet went quiet after ${TRADE_WALLET_TIMEOUT_MS / 1000}s — the ${label} may not have been sent. ` +
          `Check your wallet for a pending approval, or reconnect and try again. Nothing moved yet.`,
      );
    }
    throw e;
  }
  return txId;
}

/** Native (non-contract) mirror check: did this tx id reach consensus? */
async function checkNativeTxLanded(
  txId: string,
  fetchFn: typeof fetch = fetch,
): Promise<"success" | "failed" | "unknown"> {
  try {
    const res = await fetchFn(`${MIRROR_API}/transactions/${encodeURIComponent(toMirrorTxId(txId))}`);
    if (!res.ok) return "unknown";
    const data = (await res.json()) as { result?: string };
    if (data.result === "SUCCESS") return "success";
    if (typeof data.result === "string") return "failed";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The taker creates the schedule. Returns the ScheduleCreate tx id and
 * the schedule id (found on the mirror node by memo). The schedule does
 * NOT execute yet — it waits for the maker's signature.
 */
export async function createTradeSchedule(
  connector: DAppConnector,
  takerAccount: string,
  transfer: TransferTransaction,
  acceptId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ scheduleCreateTxId: string; scheduleId: string }> {
  const schedule = buildTradeSchedule(transfer, acceptId);
  const scheduleCreateTxId = await signAndExecute(connector, takerAccount, schedule, "schedule creation");
  const memo = tradeScheduleMemo(acceptId);
  const scheduleId = await findScheduleByMemo(takerAccount, memo, SCHEDULE_LOOKUP_TIMEOUT_MS, fetchFn);
  if (!scheduleId) {
    throw new Error(
      `The schedule was created (tx ${scheduleCreateTxId}) but the mirror node has not shown it yet. ` +
        `Open the tx on HashScan and retry — the trade has not moved.`,
    );
  }
  return { scheduleCreateTxId, scheduleId };
}

/** The maker signs the schedule. The network executes the trade on this signature. */
export async function signTradeSchedule(
  connector: DAppConnector,
  makerAccount: string,
  scheduleId: string,
): Promise<string> {
  const sign = new ScheduleSignTransaction().setScheduleId(scheduleId);
  return signAndExecute(connector, makerAccount, sign, "schedule signature");
}

/** One-time token association, signed in the receiving account's own wallet. */
export async function associateToken(
  connector: DAppConnector,
  accountId: string,
  tokenId: string,
): Promise<string> {
  const tx = new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([tokenId]);
  return signAndExecute(connector, accountId, tx, "token association");
}

// ---------------------------------------------------------------------------
// Mirror-node reads (public, no key).
// ---------------------------------------------------------------------------

export interface ScheduleStatus {
  scheduleId: string;
  creatorAccountId: string;
  payerAccountId: string;
  memo: string;
  executed: boolean;
  /** The executed scheduled transaction id (0.0.x@seconds.nanos), when executed. */
  executedTxId: string | null;
  expired: boolean;
  deleted: boolean;
  expirationTime: string | null;
}

interface MirrorSchedule {
  schedule_id?: string;
  creator_account_id?: string;
  payer_account_id?: string;
  memo?: string;
  memo_base64?: string;
  executed_timestamp?: string | null;
  deleted_timestamp?: string | null;
  expiration_time?: string | null;
  scheduled_transaction_id?: string;
}

function decodeSchedule(raw: MirrorSchedule): ScheduleStatus | null {
  if (!raw.schedule_id) return null;
  let memo = raw.memo ?? "";
  if (!memo && raw.memo_base64) {
    try {
      memo = Buffer.from(raw.memo_base64, "base64").toString("utf-8");
    } catch {
      memo = "";
    }
  }
  const nowSeconds = Date.now() / 1000;
  // Mirror timestamps are seconds.nanos strings, not ISO dates —
  // parse them as numbers, never Date.parse (which returns NaN).
  const expirySeconds = raw.expiration_time ? Number(raw.expiration_time) : null;
  return {
    scheduleId: raw.schedule_id,
    creatorAccountId: raw.creator_account_id ?? "",
    payerAccountId: raw.payer_account_id ?? "",
    memo,
    executed: raw.executed_timestamp != null,
    executedTxId: raw.scheduled_transaction_id ?? null,
    expired: expirySeconds !== null && expirySeconds <= nowSeconds && raw.executed_timestamp == null,
    deleted: raw.deleted_timestamp != null,
    expirationTime: raw.expiration_time ?? null,
  };
}

/** Read one schedule from the mirror node. Null when not found (yet). */
export async function getScheduleStatus(
  scheduleId: string,
  fetchFn: typeof fetch = fetch,
): Promise<ScheduleStatus | null> {
  const res = await fetchFn(`${MIRROR_API}/schedules/${encodeURIComponent(scheduleId)}`);
  if (!res.ok) return null;
  return decodeSchedule((await res.json()) as MirrorSchedule);
}

/**
 * Find a schedule by creator + memo (the accept id). The taker's
 * schedules are listed newest-first; the memo match is exact.
 */
export async function findScheduleByMemo(
  creatorAccountId: string,
  memo: string,
  timeoutMs: number = SCHEDULE_LOOKUP_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetchFn(
        `${MIRROR_API}/schedules?account.id=${encodeURIComponent(creatorAccountId)}&order=desc&limit=25`,
      );
      if (res.ok) {
        const data = (await res.json()) as { schedules?: MirrorSchedule[] };
        for (const s of data.schedules ?? []) {
          const decoded = decodeSchedule(s);
          if (decoded && decoded.memo === memo) return decoded.scheduleId;
        }
      }
    } catch {
      // Mirror hiccup — keep polling until the deadline.
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

/**
 * Poll a schedule until it executes (returns the executed tx id), expires,
 * or is deleted. Throws on expiry/deletion/timeout — nothing moved in any
 * of those cases.
 */
export async function waitForScheduleExecution(
  scheduleId: string,
  opts: { timeoutMs?: number; pollMs?: number; fetchFn?: typeof fetch } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const pollMs = opts.pollMs ?? 3000;
  const fetchFn = opts.fetchFn ?? fetch;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await getScheduleStatus(scheduleId, fetchFn);
    if (status) {
      if (status.executed && status.executedTxId) return status.executedTxId;
      if (status.deleted) throw new Error("The trade schedule was deleted before it executed. Nothing moved.");
      if (status.expired) throw new Error("The trade schedule expired before the maker signed. Nothing moved.");
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for the trade to execute — check the schedule on HashScan.");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** Has this account associated this token (so it can receive it)? */
export async function isTokenAssociated(
  accountId: string,
  tokenId: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetchFn(
      `${MIRROR_API}/accounts/${encodeURIComponent(accountId)}/tokens?token.id=${encodeURIComponent(tokenId)}&limit=1`,
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { tokens?: unknown[] };
    return Array.isArray(data.tokens) && data.tokens.length > 0;
  } catch {
    return false;
  }
}
