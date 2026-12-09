import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { resolveTradeCaller } from "@/lib/server/trade-auth";
import { getPageWantNext } from "@/lib/server/trade-offers";
import {
  cancelTradeAccept,
  getTradeAccept,
  setAcceptSchedule,
} from "@/lib/server/trade-accepts";

export const runtime = "nodejs";

/**
 * /api/trades/accept/[id]
 *
 * GET — read one accept. Only the maker or the taker may read it.
 * PATCH — the taker attaches the schedule they just created in their
 *   wallet: { scheduleId, scheduleCreateTxId }. Only the taker. The
 *   offer's validUntil is re-checked here: an offer that expired after
 *   acceptance cannot gain a schedule.
 * DELETE — cancel the accept (free). Only the maker or the taker.
 *   Cancelling keeps a tombstone, never deletes: the on-chain schedule
 *   can still execute if the maker signs after the cancel, and the
 *   receipt route needs the stored accept to receipt that execution.
 *   (No on-chain ScheduleDelete — out of scope.) Nothing moves either
 *   way until the maker signs.
 */

function bad(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { id } = await params;
  const gated = await ipGate(req, "trades-accept", "IP_RATE_LIMIT_TRADES_ACCEPT", 30, "too many trade requests from this network — try again later");
  if (gated) return gated;
  const caller = await resolveTradeCaller(req);
  if (!caller.ok) return bad(caller.error, caller.status);
  const accept = await getTradeAccept(id);
  if (!accept) return bad("That trade accept does not exist or has expired.", 404);
  if (caller.caller.accountId !== accept.makerAccount && caller.caller.accountId !== accept.takerAccount) {
    return bad("Only the maker or the taker can read this trade.", 403);
  }
  return NextResponse.json({ accept });
}

export async function PATCH(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { id } = await params;
  const gated = await ipGate(req, "trades-accept", "IP_RATE_LIMIT_TRADES_ACCEPT", 30, "too many trade requests from this network — try again later");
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
  const scheduleId = typeof b.scheduleId === "string" ? b.scheduleId : "";
  const scheduleCreateTxId = typeof b.scheduleCreateTxId === "string" ? b.scheduleCreateTxId : "";
  if (!scheduleId || !scheduleCreateTxId) return bad("Pass the schedule id and the schedule-creation transaction id.");
  const accept = await getTradeAccept(id);
  if (!accept) return bad("That trade accept does not exist or has expired.", 404);
  if (caller.caller.accountId !== accept.takerAccount) {
    return bad("Only the taker who created this trade can attach its schedule.", 403);
  }
  // The offer may have expired after acceptance (creation checks it
  // only once) — a stale offer cannot gain a schedule.
  const want = await getPageWantNext(accept.offerUsername);
  if (want.status === "stale") {
    return bad(`That offer expired on ${want.expired_on} — ask the page owner what they want now.`);
  }
  try {
    const updated = await setAcceptSchedule(id, { scheduleId, scheduleCreateTxId }, caller.caller.accountId);
    return NextResponse.json({ accept: updated });
  } catch (e) {
    return bad(e instanceof Error ? e.message : "That schedule could not be attached.");
  }
}

export async function DELETE(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { id } = await params;
  const gated = await ipGate(req, "trades-accept", "IP_RATE_LIMIT_TRADES_ACCEPT", 30, "too many trade requests from this network — try again later");
  if (gated) return gated;
  const caller = await resolveTradeCaller(req);
  if (!caller.ok) return bad(caller.error, caller.status);
  const accept = await getTradeAccept(id);
  if (!accept) return bad("That trade accept does not exist or has expired.", 404);
  if (caller.caller.accountId !== accept.makerAccount && caller.caller.accountId !== accept.takerAccount) {
    return bad("Only the maker or the taker can cancel this trade.", 403);
  }
  // Cancelling keeps a tombstone (see cancelTradeAccept): the on-chain
  // schedule can still execute if the maker signs after the cancel, and
  // the receipt route needs this record to receipt it.
  await cancelTradeAccept(id, caller.caller.accountId);
  return NextResponse.json({ cancelled: true });
}
