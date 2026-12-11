import { NextRequest, NextResponse } from "next/server";
import {
  getAer1Attachments,
  getAer1Receipt,
  verifyAer1ReceiptStructure,
  hashscanTxUrl,
} from "@/lib/server/aer1-receipts";
import { mirrorBaseUrl } from "@/lib/server/townhall/topics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /receipts/aer1/:id
 *
 * The public AER-1 receipt URL. The record at this URL is FROZEN (§9):
 * it is never altered after publishing — the seller's signature and
 * the HCS anchor publish ALONGSIDE it (see the attachments record at
 * ./attachments, surfaced on the HTML view), never by mutating the
 * receipt. Corrections publish as a NEW receipt that `supersedes` the
 * old one.
 *
 * The receipt is PUBLIC BY DESIGN: only public facts go in — the
 * payment, the award, the badge and the blockpage — never a claim code,
 * IP hash, salt, or a real user's page content.
 *
 * Content negotiation: application/json (default) serves the BARE
 * receipt — exactly the bytes the hashes commit to, nothing added.
 * text/html serves a human view with the receipt, the published byte
 * layout (so anyone can reproduce the hashes), the signature and
 * anchors alongside, and verifier links.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function receiptHtml(
  receipt: Awaited<ReturnType<typeof getAer1Receipt>> & {},
  attachments: Awaited<ReturnType<typeof getAer1Attachments>>,
  baseUrl: string,
): string {
  if (!receipt) return "";
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(Buffer.from(receipt.canonical_bytes, "base64").toString("utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    payload = {};
  }
  const payment = (payload.payment ?? {}) as Record<string, unknown>;
  const outputs = (payload.outputs ?? {}) as Record<string, unknown>;
  const purchaseEvent = (outputs.purchaseEvent ?? {}) as Record<string, unknown>;
  const settlementTx = typeof payment.settlementTx === "string" ? payment.settlementTx : "";
  const mirrorTxUrl = settlementTx
    ? `${mirrorBaseUrl()}/api/v1/transactions/${encodeURIComponent(settlementTx)}`
    : "";
  const sig = attachments.signature;
  const anchors = attachments.anchors ?? [];
  const jsonUrl = `${baseUrl}/receipts/aer1/${receipt.id}`;
  const attachmentsUrl = `${baseUrl}/receipts/aer1/${receipt.id}/attachments`;
  const validatorUrl = `https://api.whitemagic.dev/aer1/verify?url=${encodeURIComponent(jsonUrl)}`;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AER-1 receipt ${esc(receipt.id)} — Voicescape</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111}h1{font-size:1.3rem}h2{font-size:1.05rem;margin-top:2rem}pre{background:#f4f4f4;padding:1rem;overflow:auto;font-size:.8rem;border-radius:8px}code{font-size:.85rem}.muted{color:#555}.box{border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}a{color:#1a56db}</style>
</head>
<body>
<h1>AER-1 receipt</h1>
<p class="muted">Voicescape marketplace purchase — observed via gateway. This receipt attests only that the x402 payment settled and the badge was awarded. It attests no agent tool execution and no model inference.</p>
<p><strong>Receipt id:</strong> <code>${esc(receipt.id)}</code><br>
<strong>Schema:</strong> <code>${esc(receipt.receipt_schema_version)}</code> &nbsp; <strong>Created:</strong> <code>${esc(receipt.created_at)}</code><br>
<strong>Provenance:</strong> <code>${esc(receipt.provenance_class)}</code> &nbsp; <strong>Status:</strong> <code>${esc(receipt.verification_status)}</code><br>
<strong>Tool:</strong> <code>${esc(receipt.tool.name)} ${esc(receipt.tool.version)} (${esc(receipt.tool.scope)})</code></p>
<h2>What happened</h2>
<p>Payment <strong>${esc(String(payment.amountTinybars ?? ""))} tinybars HBAR</strong> from <code>${esc(String(payment.payer ?? ""))}</code> to <code>${esc(String(payment.payee ?? ""))}</code>, settled in transaction <a href="${esc(hashscanTxUrl(settlementTx))}"><code>${esc(settlementTx)}</code></a>${purchaseEvent.timestamp ? ` at <code>${esc(String(purchaseEvent.timestamp))}</code>` : ""}. Badge <strong>${esc(String(outputs.badgeId ?? ""))}</strong> awarded${outputs.buyerPage ? ` on blockpage <a href="${esc(baseUrl)}/${esc(String(outputs.buyerPage))}">/${esc(String(outputs.buyerPage))}</a>` : ""}.</p>
<p><a href="${esc(mirrorTxUrl)}">Mirror-node transaction</a> · <a href="${esc(hashscanTxUrl(settlementTx))}">HashScan</a> · <a href="${esc(jsonUrl)}">Receipt JSON</a> · <a href="${esc(attachmentsUrl)}">Signature &amp; anchors (JSON)</a> · <a href="${esc(validatorUrl)}">WhiteMagic validator</a></p>
<h2>Commitments</h2>
<pre>${esc(JSON.stringify({ output_hash: receipt.output_hash, input_hash: receipt.input_hash, metadata_hash: receipt.metadata_hash, canonical_bytes: receipt.canonical_bytes }, null, 2))}</pre>
<h2>How to verify (published byte layout)</h2>
<p>Canonical JSON: member names sorted by Unicode code point at every level, no whitespace outside strings, string escaping per AER-1 §7.1 (Python <code>json.dumps(ensure_ascii=True)</code>), no Unicode normalization.</p>
<ul>
<li><strong>output_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical bytes (base64-decode <code>canonical_bytes</code> first).</li>
<li><strong>input_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical JSON of the inputs object — members, sorted: <code>buyerWallet, listingId, priceUsdCents, sellerUsername</code>.</li>
<li><strong>metadata_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical JSON of the metadata block — members, sorted: <code>created_at, id, output_hash, provenance_class, receipt_schema_version, tool{name, scope, version}</code>.</li>
</ul>
<p>The committed payload decodes to:</p>
<pre>${esc(JSON.stringify(payload, null, 2))}</pre>
<h2>Signature (alongside, never inside the receipt)</h2>
${sig ? `<p>Signed by <strong>${esc(sig.signerUsername)}</strong> (<code>${esc(sig.signerAccount)}</code>), verified ${esc(sig.verifiedAt)} against the signer's mirror-node key. The signature covers the output hash above.</p><pre>${esc(sig.message)}</pre><p><code>signature: ${esc(sig.signature)}</code></p>` : `<p class="muted">Not signed yet. The receipt mints unsigned; the seller signs the output hash afterwards in their own browser, and the signature lands here — never inside the receipt bytes.</p>`}
<h2>HCS anchor (alongside, never inside the receipt)</h2>
${anchors.length > 0 ? anchors.map((a) => `<p><strong>${esc(a.anchor_type)}</strong> anchor — digest <code>${esc(a.anchored_digest)}</code>, anchored <code>${esc(a.anchored_at)}</code>.<br><a href="${esc(a.proof.witness_url)}">Witness statement</a> · <a href="${esc(a.mirror_url)}">Mirror-node HCS message</a><br><span class="muted">${esc(a.proof.witness_statement)}</span></p>`).join("") : `<p class="muted">Not anchored yet. The anchor carries only the output digest, on HCS topic 0.0.10977494, and lands here — never inside the receipt bytes.</p>`}
<h2>Frozen record (§9)</h2>
<p class="muted">The record at this URL is never altered after publishing. Corrections publish as a new receipt that supersedes this one${receipt.supersedes ? `; this receipt supersedes <a href="${esc(baseUrl)}/receipts/aer1/${esc(receipt.supersedes)}">${esc(receipt.supersedes)}</a>` : ""}.</p>
</body>
</html>`;
}

export async function GET(
  req: NextRequest,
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
  // Never serve a receipt that fails the §6 structural self-check.
  const check = verifyAer1ReceiptStructure(receipt);
  if (!check.ok) {
    return NextResponse.json({ error: "receipt failed verification" }, { status: 500 });
  }
  const attachments = await getAer1Attachments(id);
  const baseUrl = req.nextUrl.origin;
  const attachmentsUrl = `${baseUrl}/receipts/aer1/${id}/attachments`;
  const accept = req.headers.get("accept") ?? "";
  if (accept.includes("text/html")) {
    return new NextResponse(receiptHtml(receipt, attachments, baseUrl), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        Link: `<${attachmentsUrl}>; rel="aer1-attachments"`,
      },
    });
  }
  return NextResponse.json(receipt, {
    status: 200,
    headers: { Link: `<${attachmentsUrl}>; rel="aer1-attachments"` },
  });
}
