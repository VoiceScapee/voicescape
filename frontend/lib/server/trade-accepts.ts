/**
 * Server-side trade accepts: the pending "taker accepted, maker must
 * sign" records.
 *
 * An accept is a signed intent, not a payment. It lives 24h (the
 * schedule's expiry) and then disappears — the taker re-initiates in one
 * tap. Cancelling is free: the accept becomes a cancelled tombstone
 * (never deleted — a late on-chain execution must still be receiptable)
 * and leaves the maker's list. No money moves through this store, ever.
 *
 * The maker's page lists their pending accepts (index key below). The
 * index is a small JSON array, read-modify-write — v1 volume makes the
 * race harmless (a lost index entry only hides one accept from the list;
 * the accept itself still exists under its own key and the schedule
 * still carries the memo).
 */
import { randomBytes } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import { isAccountId, validateTradeLeg, type TradeLeg } from "../trade";

export const TRADE_ACCEPT_TTL_MS = 24 * 3600_000;

export type TradeAcceptStatus = "awaiting-maker" | "executed" | "expired" | "cancelled";

export interface TradeAccept {
  id: string;
  offerUsername: string;
  makerAccount: string;
  takerAccount: string;
  /** The taker's page username when known — a visitor may have none. */
  takerUsername: string | null;
  makerLeg: TradeLeg;
  takerLeg: TradeLeg;
  /** 2% fee on the HBAR leg, tinybars, as a string ("0" when fee-free). */
  feeTinybars: string;
  status: TradeAcceptStatus;
  scheduleId: string | null;
  scheduleCreateTxId: string | null;
  createdAtMs: number;
}

export interface TradeAcceptInput {
  offerUsername: string;
  makerAccount: string;
  takerAccount: string;
  takerUsername?: string | null;
  makerLeg: TradeLeg;
  takerLeg: TradeLeg;
  feeTinybars: string;
}

export function tradeAcceptKey(id: string): string {
  return `trade-accept:${id}`;
}

export function tradeAcceptsMakerKey(username: string): string {
  return `trade-accepts:maker:${username.toLowerCase()}`;
}

function newAcceptId(): string {
  return randomBytes(9).toString("hex");
}

function parseAccept(raw: string | null): TradeAccept | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TradeAccept>;
    if (typeof v.id !== "string" || !v.id) return null;
    if (typeof v.offerUsername !== "string" || !v.offerUsername) return null;
    if (!isAccountId(v.makerAccount) || !isAccountId(v.takerAccount)) return null;
    if (validateTradeLeg(v.makerLeg) || validateTradeLeg(v.takerLeg)) return null;
    if (typeof v.feeTinybars !== "string" || !/^\d+$/.test(v.feeTinybars)) return null;
    if (v.status !== "awaiting-maker" && v.status !== "executed" && v.status !== "expired" && v.status !== "cancelled") return null;
    if (typeof v.createdAtMs !== "number") return null;
    return {
      id: v.id,
      offerUsername: v.offerUsername,
      makerAccount: v.makerAccount as string,
      takerAccount: v.takerAccount as string,
      takerUsername: typeof v.takerUsername === "string" ? v.takerUsername : null,
      makerLeg: v.makerLeg as TradeLeg,
      takerLeg: v.takerLeg as TradeLeg,
      feeTinybars: v.feeTinybars,
      status: v.status,
      scheduleId: typeof v.scheduleId === "string" ? v.scheduleId : null,
      scheduleCreateTxId: typeof v.scheduleCreateTxId === "string" ? v.scheduleCreateTxId : null,
      createdAtMs: v.createdAtMs,
    };
  } catch {
    return null;
  }
}

/** Validate an accept's inputs. Returns a plain-words error or null. */
export function validateAcceptInput(input: TradeAcceptInput): string | null {
  if (!input.offerUsername || typeof input.offerUsername !== "string") {
    return "The offer's page is missing.";
  }
  if (!isAccountId(input.makerAccount)) return "The maker's account id is not a Hedera account.";
  if (!isAccountId(input.takerAccount)) return "The taker's account id is not a Hedera account.";
  if (input.makerAccount === input.takerAccount) return "A trade needs two different accounts.";
  const makerErr = validateTradeLeg(input.makerLeg);
  if (makerErr) return `The maker's leg is invalid: ${makerErr}`;
  const takerErr = validateTradeLeg(input.takerLeg);
  if (takerErr) return `The taker's leg is invalid: ${takerErr}`;
  if (!/^\d+$/.test(input.feeTinybars)) return "The fee must be a whole number of tinybars.";
  return null;
}

export async function createTradeAccept(
  input: TradeAcceptInput,
  deps: { store?: KvStore; nowMs?: number } = {},
): Promise<TradeAccept> {
  const err = validateAcceptInput(input);
  if (err) throw new Error(err);
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now();
  const accept: TradeAccept = {
    id: newAcceptId(),
    offerUsername: input.offerUsername.toLowerCase(),
    makerAccount: input.makerAccount,
    takerAccount: input.takerAccount,
    takerUsername: input.takerUsername ?? null,
    makerLeg: input.makerLeg,
    takerLeg: input.takerLeg,
    feeTinybars: input.feeTinybars,
    status: "awaiting-maker",
    scheduleId: null,
    scheduleCreateTxId: null,
    createdAtMs: nowMs,
  };
  await store.set(tradeAcceptKey(accept.id), JSON.stringify(accept), TRADE_ACCEPT_TTL_MS);
  // Maker index (best-effort read-modify-write; see module note).
  const indexKey = tradeAcceptsMakerKey(accept.offerUsername);
  try {
    const raw = await store.get(indexKey);
    const ids: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (Array.isArray(ids) && !ids.includes(accept.id)) ids.push(accept.id);
    await store.set(indexKey, JSON.stringify(ids), TRADE_ACCEPT_TTL_MS);
  } catch {
    // The accept itself is stored; a failed index write only hides it
    // from the maker's list until the next accept refreshes the index.
  }
  return accept;
}

export async function getTradeAccept(
  id: string,
  deps: { store?: KvStore } = {},
): Promise<TradeAccept | null> {
  const store = deps.store ?? getKvStore();
  return parseAccept(await store.get(tradeAcceptKey(id)));
}

/** Pending accepts for a maker, newest first. Expired ones read as expired. */
export async function listPendingAcceptsForMaker(
  username: string,
  deps: { store?: KvStore; nowMs?: number } = {},
): Promise<TradeAccept[]> {
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now();
  const raw = await store.get(tradeAcceptsMakerKey(username));
  if (!raw) return [];
  let ids: string[];
  try {
    ids = JSON.parse(raw) as string[];
  } catch {
    return [];
  }
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const values = store.mget
    ? await store.mget(ids.map((id) => tradeAcceptKey(id)))
    : await Promise.all(ids.map((id) => store.get(tradeAcceptKey(id))));
  const out: TradeAccept[] = [];
  for (const v of values) {
    const accept = parseAccept(v);
    if (!accept) continue;
    if (accept.status === "awaiting-maker" && accept.createdAtMs + TRADE_ACCEPT_TTL_MS <= nowMs) {
      accept.status = "expired";
    }
    if (accept.status === "awaiting-maker") out.push(accept);
  }
  return out.sort((a, b) => b.createdAtMs - a.createdAtMs);
}

/**
 * The taker records the schedule they just created, so the maker can
 * find it and sign. Only the taker's own account may do this.
 */
export async function setAcceptSchedule(
  id: string,
  schedule: { scheduleId: string; scheduleCreateTxId: string },
  callerAccount: string,
  deps: { store?: KvStore } = {},
): Promise<TradeAccept> {
  const store = deps.store ?? getKvStore();
  const accept = await getTradeAccept(id, { store });
  if (!accept) throw new Error("That trade accept does not exist or has expired.");
  if (accept.takerAccount !== callerAccount) {
    throw new Error("Only the taker who created this trade can attach its schedule.");
  }
  if (accept.status !== "awaiting-maker") {
    throw new Error("That trade is no longer awaiting the maker.");
  }
  if (!/^0\.0\.\d+$/.test(schedule.scheduleId)) throw new Error("That schedule id is not valid.");
  accept.scheduleId = schedule.scheduleId;
  accept.scheduleCreateTxId = schedule.scheduleCreateTxId;
  await store.set(tradeAcceptKey(accept.id), JSON.stringify(accept), TRADE_ACCEPT_TTL_MS);
  return accept;
}

/** Mark an accept executed once the mirror node confirms the trade. */
export async function markAcceptExecuted(
  id: string,
  deps: { store?: KvStore } = {},
): Promise<TradeAccept | null> {
  const store = deps.store ?? getKvStore();
  const accept = await getTradeAccept(id, { store });
  if (!accept) return null;
  accept.status = "executed";
  await store.set(tradeAcceptKey(accept.id), JSON.stringify(accept), TRADE_ACCEPT_TTL_MS);
  return accept;
}

/**
 * Cancel an accept (free). Only the maker or the taker may cancel.
 *
 * Cancelling keeps a tombstone instead of deleting the record: the
 * on-chain schedule can still execute if the maker signs after the
 * cancel, and the receipt route builds its claim from this stored
 * accept — a deleted accept would 404 there and the executed trade
 * could never be receipted (and its HBAR leg could never feed trust).
 * A cancelled accept leaves the maker's pending list (only
 * awaiting-maker entries list) and can never attach a schedule again.
 * Re-cancelling is a no-op success.
 */
export async function cancelTradeAccept(
  id: string,
  callerAccount: string,
  deps: { store?: KvStore } = {},
): Promise<TradeAccept> {
  const store = deps.store ?? getKvStore();
  const accept = await getTradeAccept(id, { store });
  if (!accept) throw new Error("That trade accept does not exist or has expired.");
  if (callerAccount !== accept.makerAccount && callerAccount !== accept.takerAccount) {
    throw new Error("Only the maker or the taker can cancel this trade.");
  }
  if (accept.status === "cancelled") return accept;
  accept.status = "cancelled";
  await store.set(tradeAcceptKey(accept.id), JSON.stringify(accept), TRADE_ACCEPT_TTL_MS);
  // Drop it from the maker's pending index (best-effort); the tombstone
  // itself stays under its own key for the receipt route.
  try {
    const indexKey = tradeAcceptsMakerKey(accept.offerUsername);
    const raw = await store.get(indexKey);
    const ids: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (Array.isArray(ids) && ids.includes(accept.id)) {
      await store.set(
        indexKey,
        JSON.stringify(ids.filter((x) => x !== accept.id)),
        TRADE_ACCEPT_TTL_MS,
      );
    }
  } catch {
    // The tombstone is stored; a stale index entry only hides nothing —
    // listPendingAcceptsForMaker skips non-awaiting accepts.
  }
  return accept;
}
