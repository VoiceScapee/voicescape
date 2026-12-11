import { NextRequest, NextResponse } from "next/server";
import { getAer1Receipt } from "@/lib/server/aer1-receipts";
import { AER1_ANCHOR_KIND, aer1AnchorTopic } from "@/lib/server/aer1-receipts";
import { mirrorBaseUrl } from "@/lib/server/townhall/topics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aer1/receipts/:id/anchor-statement?topic=…&sequence=…
 * → text/plain (or 404)
 *
 * The witness statement for the receipt's HCS anchor (§10 witness
 * mapping). This endpoint is NOT a publisher statement: on every
 * request it re-reads the HCS message from the mirror node, decodes
 * it, and verifies it anchors this receipt (kind "aer1_anchor",
 * receipt_id, anchored_digest == the receipt's output_hash hex). When
 * the message does not match, it 404s. The returned text contains the
 * anchored digest verbatim, so a §10.1 witness check (retrieve the
 * witness_url, confirm the retrieved statement contains the digest)
 * passes against the public log — via this decoding view — and anyone
 * can check the raw log directly at the mirror-node URL named in the
 * statement.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const id = (await params).id;
  if (!UUID_RE.test(id)) return new NextResponse("receipt not found", { status: 404 });
  const receipt = await getAer1Receipt(id);
  if (!receipt) return new NextResponse("receipt not found", { status: 404 });
  const topic = (req.nextUrl.searchParams.get("topic") ?? "").trim() || aer1AnchorTopic();
  const sequence = Number(req.nextUrl.searchParams.get("sequence") ?? "");
  if (!/^0\.0\.\d+$/.test(topic) || !Number.isSafeInteger(sequence) || sequence < 0) {
    return new NextResponse("bad topic or sequence", { status: 400 });
  }
  const mirrorUrl = `${mirrorBaseUrl()}/api/v1/topics/${topic}/messages/${sequence}`;
  let raw: unknown;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(mirrorUrl, {
        headers: { Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (!res.ok) return new NextResponse("HCS message not found", { status: 404 });
      raw = await res.json().catch(() => null);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return new NextResponse("mirror node did not answer", { status: 503 });
  }
  const pick = (o: Record<string, unknown>): { message: string; consensus_timestamp: string; sequence_number: number } | null => {
    const message = typeof o.message === "string" ? o.message : null;
    const ts = typeof o.consensus_timestamp === "string" ? o.consensus_timestamp : null;
    const seq = typeof o.sequence_number === "number" ? o.sequence_number : null;
    return message && ts && seq !== null ? { message, consensus_timestamp: ts, sequence_number: seq } : null;
  };
  const msg =
    raw && typeof raw === "object"
      ? Array.isArray((raw as Record<string, unknown>).messages) &&
        ((raw as Record<string, unknown>).messages as unknown[]).length > 0
        ? pick(((raw as Record<string, unknown>).messages as Record<string, unknown>[])[0])
        : pick(raw as Record<string, unknown>)
      : null;
  if (!msg) return new NextResponse("HCS message not found", { status: 404 });
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(msg.message, "base64").toString("utf8"));
  } catch {
    return new NextResponse("anchor message is not JSON", { status: 404 });
  }
  const d = decoded as Record<string, unknown>;
  const digestHex = receipt.output_hash.replace(/^sha256:/, "");
  if (d.v !== 1 || d.kind !== AER1_ANCHOR_KIND || d.receipt_id !== receipt.id || d.anchored_digest !== digestHex) {
    return new NextResponse("HCS message does not anchor this receipt", { status: 404 });
  }
  const statement = [
    `Hedera Consensus Service message ${msg.sequence_number} on topic ${topic} (consensus ${msg.consensus_timestamp}) anchors AER-1 receipt ${receipt.id}.`,
    `Output digest: ${digestHex}`,
    `Receipt: ${req.nextUrl.origin}/receipts/aer1/${receipt.id}`,
    `Mirror record: ${mirrorUrl}`,
    `This statement is a live decoding of the public HCS message above — it is not a publisher assertion. Anyone can fetch the mirror record and decode the base64 message to check the digest themselves.`,
  ].join("\n");
  return new NextResponse(statement, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
