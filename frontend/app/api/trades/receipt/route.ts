import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { resolveTradeCaller } from "@/lib/server/trade-auth";
import { getPageWantNext } from "@/lib/server/trade-offers";
import { getTradeAccept, markAcceptExecuted } from "@/lib/server/trade-accepts";
import {
  getTradeReceipt,
  recordTradeReceipt,
  type TradeReceiptClaim,
} from "@/lib/server/trade-receipts";

export const runtime = "nodejs";

/**
 * POST /api/trades/receipt — record a trade's private receipt, after
 * the maker signs and the scheduled transaction executes. The server
 * verifies the execution against the mirror node (schedule executed,
 * memo matches, transfers exactly the claimed legs) before storing
 * anything. Only the maker or the taker may record it.
 *
 * Body: { acceptId, executedTxId } — the slim shape the page posts
 *   after the scheduled transaction executes. The full claim is built
 *   server-side from the stored accept (legs, accounts, fee, schedule
 *   id) — client-supplied legs or accounts are NEVER trusted: a client
 *   that could name its own legs could fabricate receipts. The mirror
 *   node still verifies the executed transfers against the stored
 *   accept before anything is recorded. The offer's validUntil is
 *   re-checked here too: a trade whose offer expired after acceptance
 *   is refused, even if the schedule executed.
 *
 * GET /api/trades/receipt?txId=… — read one receipt. Only the maker
 * or the taker may read it. The receipt is private: count + badge
 * only, in public — no counterparty, no topic, no date.
 */

function bad(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(req, "trades-receipt", "IP_RATE_LIMIT_TRADES_RECEIPT", 30, "too many trade requests from this network — try again later");
  if (gated) return gated;
  const caller = await resolveTradeCaller(req);
  if (!caller.ok) return bad(caller.error, caller.status);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return bad("That request was not valid JSON.");
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const acceptId = typeof b.acceptId === "string" ? b.acceptId : "";
  const executedTxId = typeof b.executedTxId === "string" ? b.executedTxId : "";
  if (!acceptId || !executedTxId) {
    return bad("Pass the trade accept id and the executed transaction id.");
  }
  // Build the claim from the stored accept — never from the body.
  // Any legs, accounts, fee, or schedule id the client sends along are
  // ignored outright (see the header note).
  const accept = await getTradeAccept(acceptId);
  if (!accept) return bad("That trade accept does not exist or has expired.", 404);
  if (!accept.scheduleId) {
    return bad("That trade has no schedule yet — the taker has not created one.");
  }
  // The offer may have expired after acceptance (creation checks it
  // only once) — refuse to receipt a trade whose offer lapsed.
  const want = await getPageWantNext(accept.offerUsername);
  if (want.status === "stale") {
    return bad(`That offer expired on ${want.expired_on} — ask the page owner what they want now.`);
  }
  const claim: TradeReceiptClaim = {
    txId: executedTxId,
    scheduleId: accept.scheduleId,
    acceptId: accept.id,
    makerUsername: accept.offerUsername,
    takerUsername: accept.takerUsername,
    makerAccount: accept.makerAccount,
    takerAccount: accept.takerAccount,
    makerLeg: accept.makerLeg,
    takerLeg: accept.takerLeg,
    feeTinybars: accept.feeTinybars,
  };

  const result = await recordTradeReceipt(claim, caller.caller.accountId);
  if (!result.ok) return bad(result.error, result.error.includes("Only the maker") ? 403 : 400);
  // Best-effort: close the accept now that the trade is settled.
  try {
    await markAcceptExecuted(claim.acceptId);
  } catch {
    // The receipt is the record; a stale accept entry is harmless.
  }
  return NextResponse.json({ receipt: result.receipt }, { status: 201 });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(req, "trades-receipt", "IP_RATE_LIMIT_TRADES_RECEIPT", 30, "too many trade requests from this network — try again later");
  if (gated) return gated;
  const caller = await resolveTradeCaller(req);
  if (!caller.ok) return bad(caller.error, caller.status);
  const txId = req.nextUrl.searchParams.get("txId") ?? "";
  if (!txId) return bad("Pass ?txId=<executed transaction id>.");
  const receipt = await getTradeReceipt(txId);
  if (!receipt) return bad("No receipt for that transaction.", 404);
  if (caller.caller.accountId !== receipt.makerAccount && caller.caller.accountId !== receipt.takerAccount) {
    return bad("Only the maker or the taker can read this receipt.", 403);
  }
  return NextResponse.json({ receipt });
}
