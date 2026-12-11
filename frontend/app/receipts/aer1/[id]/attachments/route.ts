import { NextRequest, NextResponse } from "next/server";
import { getAer1Attachments, getAer1Receipt, getSupersedingReceiptId } from "@/lib/server/aer1-receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /receipts/aer1/:id/attachments
 *
 * The receipt's signature and HCS anchors — published ALONGSIDE the
 * receipt (§9), never inside it. The receipt at /receipts/aer1/:id is
 * frozen; this is where the things that land after minting live, so a
 * verifier that fetches the receipt URL can discover them from the
 * Link header there (rel="aer1-attachments") or from this index.
 * Also surfaces the WhiteMagic independent-check run, when one has
 * been recorded, and the receipt that supersedes this one, when one
 * has minted.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const id = (await params).id;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "receipt not found" }, { status: 404 });
  }
  const receipt = await getAer1Receipt(id);
  if (!receipt) {
    return NextResponse.json({ error: "receipt not found" }, { status: 404 });
  }
  const attachments = await getAer1Attachments(id);
  const supersededBy = await getSupersedingReceiptId(id);
  return NextResponse.json({
    receiptId: id,
    receiptUrl: `/receipts/aer1/${id}`,
    signature: attachments.signature ?? null,
    anchors: attachments.anchors ?? [],
    whiteMagic: attachments.whiteMagic ?? null,
    supersededBy,
  });
}
