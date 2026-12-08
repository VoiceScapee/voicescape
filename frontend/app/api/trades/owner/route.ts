import { NextRequest, NextResponse } from "next/server";
import { resolvePageOwnerAccount } from "@/lib/server/trade-auth";

export const runtime = "nodejs";

/**
 * GET /api/trades/owner?username=<name> — the page owner's Hedera
 * account id (0.0.x). Public info: the owner is on the Registry for
 * anyone to read. The trade fill flow needs it to tell the maker's
 * account from the visitor's (owners cannot trade with themselves) and
 * to show the maker their pending trades.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const username = req.nextUrl.searchParams.get("username") ?? "";
  if (!username) {
    return NextResponse.json({ error: "Pass ?username=<page>." }, { status: 400 });
  }
  const ownerAccount = await resolvePageOwnerAccount(username);
  return NextResponse.json({ owner_account: ownerAccount });
}
