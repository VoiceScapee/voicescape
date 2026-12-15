import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { submitRefundClaim, listRefundClaimsForPayee, publicClaimView } from "@/lib/server/refund-claims";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
/** POST buyer claim submission; GET ?payee= seller list (session must be that account). */
export async function POST(req: NextRequest) {
  const gated = await ipGate(req, "refund-claims", "IP_RATE_LIMIT_REFUND_CLAIMS", 30, "refund claim rate limit exceeded");
  if (gated) return gated;
  let body: Record<string, string>;
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false, code: "BAD_JSON" }, { status: 400 }); }
  const r = await submitRefundClaim({
    claim_id: body.claim_id, promise_digest: body.promise_digest, payee: body.payee,
    payment_identity: body.payment_identity, claim_body: body.claim_body,
  }).catch(() => null);
  if (!r) return NextResponse.json({ ok: false, code: "STORE_UNAVAILABLE", error: "temporarily unavailable" }, { status: 503 });
  return r.ok ? NextResponse.json({ ok: true, replay: !!r.replay, claim: publicClaimView(r.record) }, { status: r.status })
    : NextResponse.json({ ok: false, code: r.code, error: r.error }, { status: r.status });
}
export async function GET(req: NextRequest) {
  const payee = req.nextUrl.searchParams.get("payee") ?? "";
  if (!/^0\.0\.\d+$/.test(payee)) return NextResponse.json({ ok: false, code: "PAYEE_INVALID" }, { status: 400 });
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req));
  // Hedera account 0.0.N canonical session address is long-zero 0x…N.
  const longZero = "0x" + BigInt(payee.split(".")[2]).toString(16).padStart(40, "0");
  if (!verified.ok || verified.session.address.toLowerCase() !== longZero)
    return NextResponse.json({ ok: false, code: "SELLER_SESSION_REQUIRED", error: "sign in with the seller wallet to list its claims" }, { status: 401 });
  const claims = await listRefundClaimsForPayee(payee).catch(() => null);
  if (!claims) return NextResponse.json({ ok: false, code: "STORE_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ ok: true, claims: claims.map((c) => publicClaimView(c)) });
}
