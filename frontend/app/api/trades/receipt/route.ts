import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { resolveTradeCaller } from "@/lib/server/trade-auth";
import { markAcceptExecuted } from "@/lib/server/trade-accepts";
import {
  getTradeReceipt,
  recordTradeReceipt,
  type TradeReceiptClaim,
} from "@/lib/server/trade-receipts";
import { isAccountId, validateTradeLeg } from "@/lib/trade";

export const runtime = "nodejs";

/**
 * POST /api/trades/receipt — record a trade's private receipt, after
 * the maker signs and the scheduled transaction executes. The server
 * verifies the execution against the mirror node (schedule executed,
 * memo matches, transfers exactly the claimed legs) before storing
 * anything. Only the maker or the taker may record it.
 *
 * Body: the TradeReceiptClaim — { txId, scheduleId, acceptId,
 *   makerUsername, takerUsername, makerAccount, takerAccount,
 *   makerLeg, takerLeg, feeTinybars }.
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
  const claim: TradeReceiptClaim = {
    txId: typeof b.txId === "string" ? b.txId : "",
    scheduleId: typeof b.scheduleId === "string" ? b.scheduleId : "",
    acceptId: typeof b.acceptId === "string" ? b.acceptId : "",
    makerUsername: typeof b.makerUsername === "string" ? b.makerUsername : "",
    takerUsername: typeof b.takerUsername === "string" ? b.takerUsername : null,
    makerAccount: typeof b.makerAccount === "string" ? b.makerAccount : "",
    takerAccount: typeof b.takerAccount === "string" ? b.takerAccount : "",
    makerLeg: b.makerLeg as TradeReceiptClaim["makerLeg"],
    takerLeg: b.takerLeg as TradeReceiptClaim["takerLeg"],
    feeTinybars: typeof b.feeTinybars === "string" ? b.feeTinybars : "",
  };
  if (!claim.txId || !claim.scheduleId || !claim.acceptId) {
    return bad("Pass the executed transaction id, the schedule id, and the trade accept id.");
  }
  if (!isAccountId(claim.makerAccount) || !isAccountId(claim.takerAccount)) {
    return bad("The maker and taker accounts must be Hedera accounts.");
  }
  const legErr = validateTradeLeg(claim.makerLeg) ?? validateTradeLeg(claim.takerLeg);
  if (legErr) return bad(`A trade leg is invalid: ${legErr}`);
  if (!/^\d+$/.test(claim.feeTinybars)) return bad("The fee must be a whole number of tinybars.");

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
