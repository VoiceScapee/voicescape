/**
 * Server-side verification for purchase-approval completion.
 *
 * The approval link's client verifies on-chain before calling
 * complete-purchase, but the server must not clear a pending approval on
 * an unverified tx_id a caller merely claims. This reads the mirror node
 * (free, no keys, no signing) and proves ALL of:
 *  - the transaction exists, succeeded, and was paid by the approval owner;
 *  - it called the Tips contract named in the approval;
 *  - its PurchaseCompleted log names the approved seller + listing and the
 *    exact approved amount (tinybar).
 *
 * Anything else — not found yet, failed, mismatched, mirror unreachable —
 * returns ok:false and the approval stays pending. "Not yet visible" is
 * retryable by re-calling complete-purchase with the same tx_id; it is
 * never a reason to clear the approval or to pay again.
 */
import { PURCHASE_IFACE, PURCHASE_TOPIC0 } from "./contract-events";
import { toMirrorTxId } from "../prepared-tx";

const MIRROR_BASE = "https://mainnet.mirrornode.hedera.com/api/v1";

export interface ApprovalPurchaseExpectation {
  /** Approval owner's Hedera account id ("0.0.x") — must be the tx payer. */
  ownerAccountId: string;
  /** Tips contract id ("0.0.x") the buyListing call must have targeted. */
  contractId: string;
  /** Seller EVM address (0x…) from the approval. */
  sellerEvm: string;
  /** Marketplace listing id from the approval. */
  listingId: string;
  /** Exact payable value in tinybar (decimal string) from the approval. */
  valueTinybar: string;
}

export type ApprovalPurchaseVerdict =
  | { ok: true }
  | { ok: false; reason: "not-found" | "failed" | "mismatch" | "unreachable" };

export async function verifyApprovalPurchase(
  txId: string,
  expect: ApprovalPurchaseExpectation,
  fetchImpl: typeof fetch = fetch,
): Promise<ApprovalPurchaseVerdict> {
  const dashTxId = toMirrorTxId(txId);

  // 1. Transaction record: payer, target contract, consensus result.
  let txRes: Response;
  try {
    txRes = await fetchImpl(`${MIRROR_BASE}/transactions/${encodeURIComponent(dashTxId)}`, {
      cache: "no-store",
    });
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (txRes.status === 404) return { ok: false, reason: "not-found" };
  if (!txRes.ok) return { ok: false, reason: "unreachable" };
  let txBody: { transactions?: Array<Record<string, unknown>> };
  try {
    txBody = (await txRes.json()) as typeof txBody;
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const tx = txBody?.transactions?.[0];
  if (!tx) return { ok: false, reason: "not-found" };
  if (typeof tx.result === "string" && tx.result !== "SUCCESS") {
    return { ok: false, reason: "failed" };
  }
  if (tx.payer_account_id !== expect.ownerAccountId) {
    return { ok: false, reason: "mismatch" };
  }
  if (tx.entity_id !== expect.contractId) {
    return { ok: false, reason: "mismatch" };
  }

  // 2. Contract result: success status + the PurchaseCompleted log itself.
  let resRes: Response;
  try {
    resRes = await fetchImpl(`${MIRROR_BASE}/contracts/results/${encodeURIComponent(dashTxId)}`, {
      cache: "no-store",
    });
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (resRes.status === 404) return { ok: false, reason: "not-found" };
  if (!resRes.ok) return { ok: false, reason: "unreachable" };
  let data: {
    status?: string;
    contract_id?: string;
    logs?: Array<{ topics?: unknown[]; data?: unknown }>;
    results?: Array<{
      status?: string;
      contract_id?: string;
      logs?: Array<{ topics?: unknown[]; data?: unknown }>;
    }>;
  };
  try {
    data = (await resRes.json()) as typeof data;
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const result = data.results?.[0] ?? data;
  if (result.status && result.status !== "0x1") return { ok: false, reason: "failed" };
  if (result.contract_id && result.contract_id !== expect.contractId) {
    return { ok: false, reason: "mismatch" };
  }

  let expectedAmount: bigint;
  try {
    expectedAmount = BigInt(expect.valueTinybar);
  } catch {
    return { ok: false, reason: "mismatch" };
  }
  for (const log of result.logs ?? []) {
    const topics = Array.isArray(log.topics) ? log.topics : [];
    if (typeof topics[0] !== "string" || topics[0].toLowerCase() !== PURCHASE_TOPIC0) continue;
    try {
      const parsed = PURCHASE_IFACE.decodeEventLog(
        "PurchaseCompleted",
        typeof log.data === "string" ? log.data : "0x",
        topics as string[],
      );
      const seller = String(parsed.seller).toLowerCase();
      const listingRef = String(parsed.listingRef);
      const amount = BigInt(parsed.amount.toString());
      if (
        seller === expect.sellerEvm.toLowerCase() &&
        listingRef === expect.listingId &&
        amount === expectedAmount
      ) {
        return { ok: true };
      }
    } catch {
      // Undecodable log — not proof; keep looking, never guess.
    }
  }
  return { ok: false, reason: "mismatch" };
}
