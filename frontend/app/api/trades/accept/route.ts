import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { resolvePageOwnerAccount, resolveTradeCaller } from "@/lib/server/trade-auth";
import { getPageWantNext } from "@/lib/server/trade-offers";
import {
  createTradeAccept,
  listPendingAcceptsForMaker,
  validateAcceptInput,
  type TradeAcceptInput,
} from "@/lib/server/trade-accepts";
import { hbarLegOf, tradeFeeTinybars, validateTradeLeg } from "@/lib/trade";

export const runtime = "nodejs";

/**
 * POST /api/trades/accept — a visitor accepts a page's "What I want next"
 * offer with exact legs. Creates a pending accept (24h) that the maker
 * sees on their page; nothing moves on-chain yet. The taker then creates
 * the scheduled transaction in their own wallet and attaches its
 * schedule id (PATCH /api/trades/accept/[id]).
 *
 * Body: { offerUsername, takerAccount,
 *         makerLeg, takerLeg, feeTinybars } — the maker is resolved
 *         server-side from the page's on-chain owner, never trusted
 *         from the client (a client-supplied makerAccount that
 *         disagrees is rejected), and the taker's page username is
 *         resolved server-side from the signed session, never trusted
 *         from the client (a client-supplied takerUsername is ignored:
 *         the old client-sent null meant a maker-pays-HBAR trade never
 *         credited the taker's page, because the receipt's HBAR
 *         recipient had no username to index under).
 * Auth: signed wallet session; the caller must BE the takerAccount.
 * The offer must still be current, and the fee must be exactly 2% of
 * the HBAR leg (recomputed here — never trusted from the client).
 *
 * GET /api/trades/accept?maker=<username> — the maker's pending
 * accepts. Auth: the caller must own that page.
 */

function bad(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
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
  // The maker is resolved server-side from the on-chain owner — never
  // trusted from the client. A client-supplied makerAccount that
  // disagrees with the resolved owner is rejected below. Resolution
  // happens BEFORE input validation, because the validator requires a
  // real maker account id.
  const claimedMaker = typeof b.makerAccount === "string" ? b.makerAccount : "";
  const offerUsername = typeof b.offerUsername === "string" ? b.offerUsername : "";
  const ownerAccount = await resolvePageOwnerAccount(offerUsername);
  if (!ownerAccount) {
    return NextResponse.json({ error: "That page's owner could not be confirmed — try again in a moment." }, { status: 503 });
  }
  if (claimedMaker && claimedMaker !== ownerAccount) {
    return bad("The maker must be the page's owner.", 403);
  }
  const input: TradeAcceptInput = {
    offerUsername,
    makerAccount: ownerAccount,
    takerAccount: typeof b.takerAccount === "string" ? b.takerAccount : "",
    // The taker's page username comes from the signed session, never
    // from the client: a visitor may have no page (null), and a
    // client-supplied username could credit the wrong page's trust.
    takerUsername: caller.caller.username,
    makerLeg: b.makerLeg as TradeAcceptInput["makerLeg"],
    takerLeg: b.takerLeg as TradeAcceptInput["takerLeg"],
    feeTinybars: typeof b.feeTinybars === "string" ? b.feeTinybars : "",
  };
  const inputErr = validateAcceptInput(input);
  if (inputErr) return bad(inputErr);
  if (validateTradeLeg(input.makerLeg) || validateTradeLeg(input.takerLeg)) {
    return bad("A trade leg must be HBAR or one HTS token, with a positive whole-number amount.");
  }
  if (caller.caller.accountId !== input.takerAccount) {
    return bad("You can only accept a trade as yourself — the taker must be your own account.", 403);
  }
  if (ownerAccount === input.takerAccount) {
    return bad("You cannot trade with yourself.", 403);
  }

  // The fee is recomputed server-side: 2% of the HBAR leg, or 0.
  const hbarLeg = hbarLegOf(input.makerLeg, input.takerLeg);
  const expectedFee = hbarLeg ? tradeFeeTinybars(hbarLeg.amountTinybars) : 0n;
  if (BigInt(input.feeTinybars) !== expectedFee) {
    return bad(`The fee for this trade is ${expectedFee.toString()} tinybars (2% of the HBAR leg).`);
  }

  // The offer must still be live — a stale or edited offer cannot be accepted.
  const want = await getPageWantNext(input.offerUsername);
  if (want.status === "stale") {
    return bad(`That offer expired on ${want.expired_on} — ask the page owner what they want now.`);
  }
  if (want.status === "unknown") {
    return bad("That page has no live offer right now — ask the owner what they want.");
  }

  try {
    const accept = await createTradeAccept(input);
    return NextResponse.json({ accept }, { status: 201 });
  } catch (e) {
    return bad(e instanceof Error ? e.message : "That trade could not be created.");
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(req, "trades-accept", "IP_RATE_LIMIT_TRADES_ACCEPT", 30, "too many trade requests from this network — try again later");
  if (gated) return gated;
  const caller = await resolveTradeCaller(req);
  if (!caller.ok) return bad(caller.error, caller.status);
  const maker = req.nextUrl.searchParams.get("maker") ?? "";
  if (!maker) return bad("Pass ?maker=<username> to list a page's pending trades.");
  const ownerAccount = await resolvePageOwnerAccount(maker);
  if (!ownerAccount) {
    return NextResponse.json({ error: "That page's owner could not be confirmed — try again in a moment." }, { status: 503 });
  }
  if (ownerAccount !== caller.caller.accountId) {
    return bad("Only the page owner can see its pending trades.", 403);
  }
  const accepts = await listPendingAcceptsForMaker(maker);
  return NextResponse.json({ accepts });
}
