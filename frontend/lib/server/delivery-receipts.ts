/**
 * Voicescape — confirmed delivery-attestation receipts (E2 receipt linking).
 *
 * `attest_delivery` step 2 verifies a delivery attestation on-chain
 * (seller's wallet paid the HCS submit, delivery topic, message fields
 * match) and returns the linked receipt (Tips tx ↔ HCS sequence ↔ output
 * hash). This module is the index that gets that verified receipt onto
 * the seller's blockpage: step 2 records the receipt here, the blockpage
 * reads it back through GET /api/agents/[agent]/delivery-receipts.
 *
 * Nothing here verifies anything — verification already happened in
 * step 2 before the record call. A receipt is only ever written from a
 * step-2-confirmed attestation, and the blockpage links every receipt
 * out to HashScan so anyone can re-check it without trusting us.
 *
 * Storage is the shared KV store (same pattern as proof-of-payment
 * reviews in lib/server/agents/reviews.ts): one JSON array per seller
 * username, capped, newest first, 10-year TTL. Re-running step 2 for
 * the same attestation is idempotent — the same attestation_id is never
 * stored twice.
 */

import { getKvStore } from "./store";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/**
 * A step-2-confirmed delivery receipt, as returned by attest_delivery.
 * `confirmed` lives on the tool's return type, not on the stored record —
 * everything in this store IS confirmed, by construction.
 */
export interface DeliveryReceipt {
  attestation_id: string;
  /** The Tips payment that funded the work (0.0.x@seconds.nanos). */
  tips_tx_id: string;
  tips_tx_hashscan: string;
  tips_gross_hbar: string;
  /** Tips payer (buyer) EVM address, lowercased 0x…. */
  buyer: string;
  seller: string;
  seller_wallet: string;
  /** The HCS attestation submit, linked to the Tips tx above. */
  hcs_tx_id: string;
  hcs_topic: string;
  hcs_sequence_number: number;
  hcs_topic_hashscan: string;
  output_sha256: string;
  input_sha256: string;
  model: string;
  model_version: string | null;
}

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

/** KV key holding the JSON receipt array for one seller (lowercased username). */
const receiptsKey = (username: string) => `agent:delivery-receipts:${username.toLowerCase()}`;

/** Cap on stored receipts per seller — the list never grows unbounded. */
export const MAX_DELIVERY_RECEIPTS_PER_AGENT = 50;
/** Receipts are durable user content: 10-year TTL (the reviews pattern). */
export const DELIVERY_RECEIPT_TTL_MS = 10 * 365 * 24 * 3600 * 1000;

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

/** Parse the stored array defensively — corrupt values read as empty. */
function parseReceipts(raw: string | null): DeliveryReceipt[] {
  if (!raw) return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (r): r is DeliveryReceipt =>
        !!r &&
        typeof r === "object" &&
        typeof (r as DeliveryReceipt).attestation_id === "string" &&
        typeof (r as DeliveryReceipt).tips_tx_id === "string" &&
        typeof (r as DeliveryReceipt).tips_tx_hashscan === "string" &&
        typeof (r as DeliveryReceipt).hcs_tx_id === "string" &&
        typeof (r as DeliveryReceipt).hcs_topic === "string" &&
        typeof (r as DeliveryReceipt).hcs_sequence_number === "number" &&
        typeof (r as DeliveryReceipt).hcs_topic_hashscan === "string" &&
        typeof (r as DeliveryReceipt).output_sha256 === "string" &&
        typeof (r as DeliveryReceipt).seller === "string",
    );
  } catch {
    return [];
  }
}

/**
 * Record a step-2-confirmed receipt for a seller. Newest first, capped
 * at MAX_DELIVERY_RECEIPTS_PER_AGENT. Idempotent: a receipt with the
 * same attestation_id is already recorded (step 2 re-run) and is not
 * stored twice.
 *
 * Same per-seller lock as addReview: without it, two confirms for the
 * same seller in the same instant could both read the same list and the
 * second write would silently drop the first receipt.
 */
export async function recordDeliveryReceipt(receipt: DeliveryReceipt): Promise<void> {
  const store = getKvStore();
  const key = receiptsKey(receipt.seller);
  const lock = `agent:delivery-receipts:lock:${receipt.seller.toLowerCase()}`;
  let locked = false;
  for (let i = 0; i < 20 && !locked; i++) {
    try {
      locked = await store.setNx(lock, "1", 10_000);
    } catch {
      locked = false;
    }
    if (!locked) await new Promise((r) => setTimeout(r, 50));
  }
  if (!locked) throw new Error("could not lock the delivery-receipt list — try again in a moment");
  try {
    const existing = parseReceipts(await store.get(key));
    if (existing.some((r) => r.attestation_id === receipt.attestation_id)) return;
    const next = [receipt, ...existing].slice(0, MAX_DELIVERY_RECEIPTS_PER_AGENT);
    await store.set(key, JSON.stringify(next), DELIVERY_RECEIPT_TTL_MS);
  } finally {
    try {
      await store.del(lock);
    } catch {
      // Harmless: the lock expires on its own.
    }
  }
}

export interface DeliveryReceiptList {
  receipts: DeliveryReceipt[];
  count: number;
}

/** Public listing: newest first. Empty when the seller has no confirmed attestations. */
export async function listDeliveryReceipts(username: string, limit: number): Promise<DeliveryReceiptList> {
  const raw = await getKvStore().get(receiptsKey(username));
  const all = parseReceipts(raw);
  const safeLimit = Math.max(1, Math.min(MAX_DELIVERY_RECEIPTS_PER_AGENT, Math.floor(limit) || 20));
  const receipts = all.slice(0, safeLimit);
  return { receipts, count: receipts.length };
}
