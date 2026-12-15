import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { answerRefundClaim, publicClaimView } from "@/lib/server/refund-claims";
import { fetchHederaAccountKey, verifyHederaMessageSignature } from "@/lib/server/townhall/auth";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
/** Seller answers with own-wallet signed document; server holds no key. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ claim_id: string }> }) {
  const gated = await ipGate(req, "refund-claim-answer", "IP_RATE_LIMIT_REFUND_CLAIM_ANSWER", 30, "refund claim answer rate limit exceeded");
  if (gated) return gated;
  const { claim_id } = await ctx.params;
  let body: { document?: unknown; evidence?: Record<string, unknown> };
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false, code: "BAD_JSON" }, { status: 400 }); }
  const r = await answerRefundClaim(claim_id, body.document, body.evidence ?? {}, {
    verifySignature: async ({ message, signature, signerAccount }) => {
      const key = await fetchHederaAccountKey(signerAccount).catch(() => null);
      return !!key && verifyHederaMessageSignature({ message, signatureHex: signature, keyHex: key.keyHex, keyType: key.keyType });
    },
  }).catch(() => null);
  if (!r) return NextResponse.json({ ok: false, code: "STORE_UNAVAILABLE" }, { status: 503 });
  return r.ok ? NextResponse.json({ ok: true, replay: !!r.replay, claim: publicClaimView(r.record) }, { status: r.status })
    : NextResponse.json({ ok: false, code: r.code, error: r.error }, { status: r.status });
}
