import { NextResponse } from "next/server";
import { getRefundClaim, publicClaimView } from "@/lib/server/refund-claims";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
/** Public claim read: binding + signed documents + silence assessment. No claim body. */
export async function GET(_req: Request, ctx: { params: Promise<{ claim_id: string }> }) {
  const { claim_id } = await ctx.params;
  const r = await getRefundClaim(claim_id).catch(() => null);
  if (!r) return NextResponse.json({ ok: false, code: "CLAIM_NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true, claim: publicClaimView(r) });
}
