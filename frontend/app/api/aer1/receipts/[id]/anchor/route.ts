import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  aer1AnchorTopic,
  getAer1Attachments,
  getAer1Receipt,
  submitAer1Anchor,
} from "@/lib/server/aer1-receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aer1/receipts/:id/anchor
 * → { receiptId, anchors }
 *
 * POST /api/aer1/receipts/:id/anchor
 * Body: { topic?, sequence, hcsTxId? }
 * → { ok, anchor, replayed } | { ok:false, code, reason, retryable }
 *
 * Record an HCS anchor for a minted receipt. The anchor message on
 * the topic must be {v: 1, kind: "aer1_anchor", receipt_id,
 * anchored_digest, attested_at} with anchored_digest == the receipt's
 * output_hash hex. The server re-reads the message from the mirror
 * node and refuses anything that does not match — the anchor is the
 * public log's word, not the caller's.
 *
 * §10 mapping: HCS has no native anchor type, so the conformant form
 * is anchor_type "witness". The witness_url is a live decoding view of
 * the public HCS message (see the anchor-statement endpoint): the
 * server re-reads the mirror node on every request and 404s when the
 * message does not match the receipt, so the witness is the consensus
 * log, not a publisher statement. The anchor carries ONLY the digest.
 * OTS was considered as the alternative native type; it was not built
 * — no OTS calendar integration exists in this repo, and adding one
 * would be a new dependency for a weaker (non-consensus) witness.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function errorJson(code: string, reason: string, status: number, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ ok: false, code, reason, ...extra }, { status });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const id = (await params).id;
  if (!UUID_RE.test(id)) return errorJson("receipt-not-found", "no such receipt", 404);
  const receipt = await getAer1Receipt(id);
  if (!receipt) return errorJson("receipt-not-found", "no such receipt", 404);
  const attachments = await getAer1Attachments(id);
  return NextResponse.json({ receiptId: id, anchors: attachments.anchors ?? [] });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "aer1-anchor",
    "IP_RATE_LIMIT_AER1_ANCHOR",
    30,
    "receipt-anchor rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;
  const id = (await params).id;
  if (!UUID_RE.test(id)) return errorJson("receipt-not-found", "no such receipt", 404);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorJson("bad-body", "request body must be JSON", 400);
  }
  if (!body || typeof body !== "object") return errorJson("bad-body", "request body must be an object", 400);
  const b = body as Record<string, unknown>;
  const sequence = typeof b.sequence === "number" ? b.sequence : null;
  const topic = typeof b.topic === "string" && b.topic.trim() ? b.topic.trim() : aer1AnchorTopic();
  const hcsTxId = typeof b.hcsTxId === "string" && b.hcsTxId.trim() ? b.hcsTxId.trim() : undefined;
  if (sequence === null) return errorJson("bad-body", "sequence is required", 400);
  const origin = req.nextUrl.origin;
  const result = await submitAer1Anchor({
    receiptId: id,
    topic,
    sequence,
    ...(hcsTxId ? { hcsTxId } : {}),
    receiptUrl: `${origin}/receipts/aer1/${id}`,
    statementUrl: `${origin}/api/aer1/receipts/${id}/anchor-statement?topic=${encodeURIComponent(topic)}&sequence=${sequence}`,
  });
  if (!result.ok) {
    const status =
      result.code === "receipt-not-found"
        ? 404
        : result.code === "mirror-unreachable"
          ? 503
          : 400;
    return errorJson(result.code, result.reason, status, { retryable: result.retryable ?? false });
  }
  return NextResponse.json({ ok: true, anchor: result.anchor, replayed: result.replayed });
}
