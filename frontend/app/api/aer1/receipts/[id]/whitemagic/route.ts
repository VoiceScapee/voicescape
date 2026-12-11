import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { recordWhiteMagicVerdict } from "@/lib/server/aer1-receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/aer1/receipts/:id/whitemagic
 * Body: { verdict } — the verbatim WhiteMagic verdict JSON for this receipt.
 * → { ok, whiteMagic } | { ok:false, code, reason }
 *
 * Records a WhiteMagic independent-check run ALONGSIDE the receipt
 * (never inside it), so the receipt page can show the "Independent
 * check" line with the run's actual verdict. The verdict is accepted
 * only when its id and output_hash match the stored receipt — a
 * verdict for another receipt is refused. Anyone may call it — the
 * verdict is public by design — but nothing can be invented: the
 * match is checked server-side against the frozen record.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function errorJson(code: string, reason: string, status: number) {
  return NextResponse.json({ ok: false, code, reason }, { status });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const id = (await params).id;
  if (!UUID_RE.test(id)) return errorJson("receipt-not-found", "no such receipt", 404);
  const gated = await ipGate(
    req,
    "aer1-whitemagic",
    "IP_RATE_LIMIT_AER1_WHITEMAGIC",
    30,
    "whitemagic-record rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorJson("bad-body", "request body must be JSON", 400);
  }
  if (!body || typeof body !== "object") return errorJson("bad-body", "request body must be an object", 400);
  const verdict = (body as Record<string, unknown>).verdict;
  if (verdict === undefined) return errorJson("bad-body", "verdict is required", 400);
  const result = await recordWhiteMagicVerdict({ receiptId: id, verdict });
  if (!result.ok) {
    const status = result.code === "receipt-not-found" ? 404 : 400;
    return errorJson(result.code, result.reason, status);
  }
  return NextResponse.json({ ok: true, whiteMagic: result.whiteMagic });
}
