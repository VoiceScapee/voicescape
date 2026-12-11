/**
 * POST /api/approvals/[id]/complete-purchase — human's wallet signed the
 * buyListing call from a purchase approval link (/p/<id>); clear the
 * pending approval.
 *
 * Body: { account_id: "0.0.x", tx_id: "0.0.x@seconds.nanos" } — the wallet
 * the human paired on the approval page and the id of the buyListing
 * transaction their wallet submitted. Auth: none beyond the unguessable
 * approval id — the paired account MUST equal the approval's owner (the
 * human who issued the agent's capability token); anything else is
 * rejected.
 *
 * The purchase is verified on the mirror node before the approval clears:
 * payer = approval owner, target = the approved Tips contract, and the
 * PurchaseCompleted log must name the approved seller, listing, and exact
 * amount. An unverified tx_id never clears the approval (409 — retry the
 * same tx_id once the mirror sees it; never pay again). Rate-limited per
 * IP. Never touches keys; never signs.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import {
  getPendingActionByPublicId,
  clearPendingAction,
} from "@/lib/server/pending-actions";
import { toMirrorTxId } from "@/lib/prepared-tx";
import { verifyApprovalPurchase } from "@/lib/server/verify-approval-purchase";
import { ipGate } from "@/lib/server/rate-limit";

const PROPOSAL_MAX_AGE_MS = 24 * 3_600_000;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const gated = await ipGate(
    req,
    "approval-complete-purchase",
    "APPROVAL_COMPLETE_PURCHASE_IP_LIMIT",
    20,
    "too many approval attempts — try again in a bit",
  );
  if (gated) return gated;

  let accountId = "";
  let txId = "";
  try {
    const body = (await req.json()) as { account_id?: unknown; tx_id?: unknown };
    accountId = typeof body.account_id === "string" ? body.account_id.trim() : "";
    txId = typeof body.tx_id === "string" ? body.tx_id.trim() : "";
  } catch {
    return NextResponse.json({ error: "body must be JSON with account_id and tx_id" }, { status: 400 });
  }
  if (!/^\d+\.\d+\.\d+$/.test(accountId)) {
    return NextResponse.json({ error: "account_id must be a 0.0.x Hedera account" }, { status: 400 });
  }
  if (!/^\d+\.\d+\.\d+@\d+\.\d+$/.test(txId)) {
    return NextResponse.json({ error: "tx_id must be a Hedera transaction id (0.0.x@seconds.nanos)" }, { status: 400 });
  }

  const { id } = await params;
  const action = await getPendingActionByPublicId(id);
  if (!action || action.kind !== "purchase" || !action.purchase) {
    return NextResponse.json(
      { error: "approval not found or expired — ask your agent for a fresh request" },
      { status: 404 },
    );
  }
  if (Date.now() - action.createdAt >= PROPOSAL_MAX_AGE_MS) {
    return NextResponse.json(
      { error: "approval expired — ask your agent to request it again" },
      { status: 410 },
    );
  }

  // The paired wallet MUST be the approval's owner (the human who issued
  // the agent's capability token). This is the authorization.
  if (accountId !== action.ownerAccountId) {
    return NextResponse.json(
      { error: "this approval belongs to a different wallet — connect the wallet your agent serves" },
      { status: 403 },
    );
  }

  const verdict = await verifyApprovalPurchase(txId, {
    ownerAccountId: action.ownerAccountId,
    contractId: action.purchase.contractId,
    sellerEvm: action.purchase.sellerEvm,
    listingId: action.purchase.listingId,
    valueTinybar: action.purchase.valueTinybar,
  });
  if (!verdict.ok) {
    return NextResponse.json(
      {
        error:
          verdict.reason === "failed"
            ? "that transaction failed on-chain — the approval is still open and no purchase was made"
            : "purchase not verified on-chain yet — the approval stays open; retry with the same transaction id in a minute, do not pay again",
        verified: false,
        reason: verdict.reason,
        hashscan_url: `https://hashscan.io/mainnet/transaction/${toMirrorTxId(txId)}`,
      },
      { status: 409 },
    );
  }

  await clearPendingAction(action.ownerAccountId, action.id);

  return NextResponse.json({
    ok: true,
    verified: true,
    tx_id: txId,
    hashscan_url: `https://hashscan.io/mainnet/transaction/${toMirrorTxId(txId)}`,
  });
}
