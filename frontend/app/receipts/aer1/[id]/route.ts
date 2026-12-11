import { NextRequest, NextResponse } from "next/server";
import {
  getAer1Attachments,
  getAer1Receipt,
  getSupersedingReceiptId,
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
 * anchors alongside, and verifier links. `?format=json` forces the
 * bare receipt JSON regardless of the Accept header, so the "Receipt
 * JSON" link returns raw JSON instead of re-rendering the page.
 *
 * Status wording (Dec 10): the page never says bare "Status:
 * verified" — the §6 self-check and the independent WhiteMagic run
 * are two separate lines, so a reader cannot mistake our own check
 * for an outside verdict.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** "20929697" → "20,929,697"; "20929697" → "0.20929697" HBAR. */
export function formatTinybars(amountTinybars: string): { withCommas: string; hbar: string } {
  const digits = amountTinybars.replace(/[^0-9]/g, "") || "0";
  const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const padded = digits.padStart(9, "0");
  const hbar = `${padded.slice(0, -8) || "0"}.${padded.slice(-8)}`.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return { withCommas, hbar };
}

/**
 * The cent-figure copy line (Dec 10, Boardy point 2): the cent figure
 * is the listing price; the settled amount is what it is. The receipt
 * attests the settled amount, not the FX conversion.
 */
export function priceCopyLine(priceUsdCents: number, amountTinybars: string): string {
  const { withCommas, hbar } = formatTinybars(amountTinybars);
  const cents = priceUsdCents === 1 ? "1 cent" : `${priceUsdCents} cents`;
  return `${cents} is the listing price; ${withCommas} tinybars (${hbar} HBAR) is the settled amount. The receipt attests the settled amount, not the FX conversion.`;
}

/** The superseded-by banner (Gap B, Dec 10): a frozen record that has a correction points at it. */
export function supersededBannerHtml(supersededById: string, baseUrl: string): string {
  const url = `${baseUrl}/receipts/aer1/${supersededById}`;
  return `<p class="banner">Superseded by <a href="${esc(url)}">${esc(supersededById)}</a> — this record is frozen; the correction is at <a href="${esc(url)}">${esc(url)}</a>.</p>`;
}

/**
 * The two status lines (Dec 10, Boardy point 4). The §6 self-check is
 * ours; the WhiteMagic run is the independent check, shown with its
 * actual verdict — or honestly "not yet run" until a run is recorded.
 */
export function independentCheckHtml(
  receipt: Awaited<ReturnType<typeof getAer1Receipt>> & {},
  attachments: Awaited<ReturnType<typeof getAer1Attachments>>,
  validatorUrl: string,
): string {
  const wm = attachments.whiteMagic;
  if (wm) {
    const anchorNote =
      wm.anchorOutcome === "absent" && (attachments.anchors ?? []).length > 0
        ? " Note: the anchor has since been recorded; a re-run is pending."
        : "";
    return `WhiteMagic validator — ${esc(wm.verdict)} (structural ${esc(wm.structuralVerdict)}; id ${esc(wm.idVerdict)}; anchor ${esc(wm.anchorOutcome)}) — ${esc(wm.ranAt.slice(0, 10))}, <a href="${esc(validatorUrl)}">run it again</a>.${anchorNote}`;
  }
  if (receipt.supersedes) {
    return `not yet run for this receipt — <a href="${esc(validatorUrl)}">run it</a>. The previous receipt's run returned PROVISIONAL (structural pass; id unverified — no expected_id was supplied; anchor absent — the anchor had not been recorded yet).`;
  }
  return `not yet run for this receipt — <a href="${esc(validatorUrl)}">run it</a>.`;
}

/**
 * The Sources section (Dec 10, Brennan's third commitment): each
 * source with its own hash next to its link. A hash attests "this URL
 * returned bytes hashing to this at mint time." The HCS anchor's hash
 * is recorded with the anchor record, not in the receipt bytes — the
 * anchor message carries this receipt's output hash, so its digest
 * cannot be inside the bytes it witnesses.
 */
export function sourcesSectionHtml(
  payload: Record<string, unknown>,
  attachments: Awaited<ReturnType<typeof getAer1Attachments>>,
): string {
  const sources = (payload.sources ?? null) as Record<string, Record<string, unknown>> | null;
  if (!sources) return "";
  const mirrorTx = sources.mirrorTx ?? {};
  const awardCheck = sources.awardCheck ?? {};
  const hcsAnchor = sources.hcsAnchor ?? {};
  const anchor = (attachments.anchors ?? [])[0];
  const anchorUrl = anchor?.mirror_url ?? (typeof hcsAnchor.url === "string" ? hcsAnchor.url : "");
  const anchorHash = anchor?.message_sha256 ?? null;
  const row = (label: string, url: string, hash: string | null, note: string, pending: string): string => `
<li><strong>${esc(label)}</strong> — <a href="${esc(url)}">${esc(url)}</a><br>${hash ? `<code>${esc(hash)}</code>` : `<span class="muted">${esc(pending)}</span>`}<br><span class="muted">${esc(note)}</span></li>`;
  return `<h2>Sources — each with its own hash</h2>
<p>A hash next to each source link, as committed in the receipt bytes at mint time. A hash attests "this URL returned bytes hashing to this at mint time."</p>
<ul>${row(
    "Mirror-node transaction",
    typeof mirrorTx.url === "string" ? mirrorTx.url : "",
    typeof mirrorTx.sha256 === "string" ? mirrorTx.sha256 : null,
    "The record for a finalized transaction is immutable, so this reproduces cold.",
    typeof mirrorTx.note === "string" ? mirrorTx.note : "Hash not recorded.",
  )}${row(
    "HCS anchor message",
    anchorUrl,
    anchorHash,
    "The anchor message carries this receipt's output hash, so its digest cannot be committed inside the bytes it witnesses — the message hash is recorded with the anchor record and reproduces cold from the linked message.",
    "Not anchored yet — the hash lands with the anchor record.",
  )}${row(
    "Award check",
    typeof awardCheck.url === "string" ? awardCheck.url : "",
    typeof awardCheck.sha256 === "string" ? awardCheck.sha256 : null,
    "Mint-time snapshot — a later re-fetch may differ if more badges were awarded; the hash is the snapshot, not a live re-check.",
    typeof awardCheck.note === "string" ? awardCheck.note : "Hash not recorded.",
  )}</ul>`;
}

function receiptHtml(
  receipt: Awaited<ReturnType<typeof getAer1Receipt>> & {},
  attachments: Awaited<ReturnType<typeof getAer1Attachments>>,
  baseUrl: string,
  supersededById: string | null,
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
  const inputs = (payload.inputs ?? {}) as Record<string, unknown>;
  const outputs = (payload.outputs ?? {}) as Record<string, unknown>;
  const purchaseEvent = (outputs.purchaseEvent ?? {}) as Record<string, unknown>;
  const settlementTx = typeof payment.settlementTx === "string" ? payment.settlementTx : "";
  const mirrorTxUrl = settlementTx
    ? `${mirrorBaseUrl()}/api/v1/transactions/${encodeURIComponent(settlementTx)}`
    : "";
  const sig = attachments.signature;
  const anchors = attachments.anchors ?? [];
  const jsonUrl = `${baseUrl}/receipts/aer1/${receipt.id}`;
  const jsonLink = `${jsonUrl}?format=json`;
  const attachmentsUrl = `${baseUrl}/receipts/aer1/${receipt.id}/attachments`;
  const validatorUrl = `https://api.whitemagic.dev/aer1/verify?url=${encodeURIComponent(jsonUrl)}`;
  const priceUsdCents = typeof inputs.priceUsdCents === "number" ? inputs.priceUsdCents : null;
  const amountTinybars = typeof payment.amountTinybars === "string" ? payment.amountTinybars : null;
  const fx = (receipt.execution_context as Record<string, unknown> | undefined)?.fx as
    | { usdPerHbar?: unknown; derivedFrom?: unknown; source?: unknown; note?: unknown }
    | undefined;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AER-1 receipt ${esc(receipt.id)} — Voicescape</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111}h1{font-size:1.3rem}h2{font-size:1.05rem;margin-top:2rem}pre{background:#f4f4f4;padding:1rem;overflow:auto;font-size:.8rem;border-radius:8px}code{font-size:.85rem}.muted{color:#555}.box{border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}.banner{border:1px solid #92400e;background:#fdf6e3;border-radius:8px;padding:1rem}a{color:#1a56db}</style>
</head>
<body>
${supersededById ? supersededBannerHtml(supersededById, baseUrl) : ""}
<h1>AER-1 receipt</h1>
<p class="muted">Voicescape marketplace purchase — observed via gateway. This receipt attests only that the x402 payment settled and the badge was awarded. It attests no agent tool execution and no model inference.</p>
<p><strong>Receipt id:</strong> <code>${esc(receipt.id)}</code><br>
<strong>Schema:</strong> <code>${esc(receipt.receipt_schema_version)}</code> &nbsp; <strong>Created:</strong> <code>${esc(receipt.created_at)}</code><br>
<strong>Provenance:</strong> <code>${esc(receipt.provenance_class)}</code><br>
<strong>Tool:</strong> <code>${esc(receipt.tool.name)} ${esc(receipt.tool.version)} (${esc(receipt.tool.scope)})</code></p>
<p><strong>Structure:</strong> ${esc(receipt.verification_status)} — the stored record passes the AER-1 §6 self-check (output_hash, input_hash and metadata_hash recompute; id and timestamps valid). This is our own check, not an outside verdict.<br>
<strong>Independent check:</strong> ${independentCheckHtml(receipt, attachments, validatorUrl)}</p>
<h2>What happened</h2>
<p>Payment <strong>${esc(String(payment.amountTinybars ?? ""))} tinybars HBAR</strong> from <code>${esc(String(payment.payer ?? ""))}</code> to <code>${esc(String(payment.payee ?? ""))}</code>, settled in transaction <a href="${esc(hashscanTxUrl(settlementTx))}"><code>${esc(settlementTx)}</code></a>${purchaseEvent.timestamp ? ` at <code>${esc(String(purchaseEvent.timestamp))}</code>` : ""}. Badge <strong>${esc(String(outputs.badgeId ?? ""))}</strong> awarded${outputs.buyerPage ? ` on blockpage <a href="${esc(baseUrl)}/${esc(String(outputs.buyerPage))}">/${esc(String(outputs.buyerPage))}</a>` : ""}.</p>
${priceUsdCents !== null && amountTinybars ? `<p>${esc(priceCopyLine(priceUsdCents, amountTinybars))}</p>` : ""}
${fx && typeof fx.usdPerHbar === "number" ? `<p class="muted">Implied rate (derived, not observed): $${esc(String(fx.usdPerHbar))} per HBAR. ${typeof fx.note === "string" ? esc(fx.note.charAt(0).toUpperCase() + fx.note.slice(1)) : ""}${typeof fx.source === "string" ? `; ${esc(fx.source)}` : ""}.</p>` : ""}
<p><a href="${esc(mirrorTxUrl)}">Mirror-node transaction</a> · <a href="${esc(hashscanTxUrl(settlementTx))}">HashScan</a> · <a href="${esc(jsonLink)}">Receipt JSON</a> · <a href="${esc(attachmentsUrl)}">Signature &amp; anchors (JSON)</a> · <a href="${esc(validatorUrl)}">WhiteMagic validator</a></p>
${sourcesSectionHtml(payload, attachments)}
<h2>Commitments</h2>
<pre>${esc(JSON.stringify({ output_hash: receipt.output_hash, input_hash: receipt.input_hash, metadata_hash: receipt.metadata_hash, canonical_bytes: receipt.canonical_bytes }, null, 2))}</pre>
<h2>How to verify (published byte layout)</h2>
<p>Canonical JSON: member names sorted by Unicode code point at every level, no whitespace outside strings, string escaping per AER-1 §7.1 (Python <code>json.dumps(ensure_ascii=True)</code>), no Unicode normalization.</p>
<ul>
<li><strong>output_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical bytes (base64-decode <code>canonical_bytes</code> first).</li>
<li><strong>input_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical JSON of the inputs object — members, sorted: <code>buyerWallet, listingId, priceUsdCents, sellerUsername</code>.</li>
<li><strong>metadata_hash</strong> = <code>sha256:</code> + SHA-256 hex of the canonical JSON of the metadata block — members, sorted: <code>created_at, id, output_hash, provenance_class, receipt_schema_version, tool{name, scope, version}</code>.</li>
<li><strong>sources</strong> — <code>mirrorTx.sha256</code> is the SHA-256 of the canonical JSON of the mirror-node transaction record at the link; <code>awardCheck.sha256</code> is the SHA-256 of the canonical JSON of the single badge entry for the buyer as returned at mint time (a mint-time snapshot). The HCS anchor message carries this receipt's output hash, so its digest is recorded with the anchor record instead — see the anchor section below.</li>
</ul>
<p>The committed payload decodes to:</p>
<pre>${esc(JSON.stringify(payload, null, 2))}</pre>
<h2>Signature (alongside, never inside the receipt)</h2>
${sig ? `<p>Signed by <strong>${esc(sig.signerUsername)}</strong> (<code>${esc(sig.signerAccount)}</code>), verified ${esc(sig.verifiedAt)} against the signer's mirror-node key. The signature covers the output hash above.</p><pre>${esc(sig.message)}</pre><p><code>signature: ${esc(sig.signature)}</code></p>` : `<p class="muted">Not signed yet. The receipt mints unsigned; the seller signs the output hash afterwards in their own browser, and the signature lands here — never inside the receipt bytes.</p>`}
<h2>HCS anchor (alongside, never inside the receipt)</h2>
${anchors.length > 0 ? anchors.map((a) => `<p><strong>${esc(a.anchor_type)}</strong> anchor — digest <code>${esc(a.anchored_digest)}</code>, anchored <code>${esc(a.anchored_at)}</code>.<br><a href="${esc(a.proof.witness_url)}">Witness statement</a> · <a href="${esc(a.mirror_url)}">Mirror-node HCS message</a>${a.message_sha256 ? `<br>Message hash: <code>${esc(a.message_sha256)}</code>` : ""}<br><span class="muted">${esc(a.proof.witness_statement)}</span></p>`).join("") : `<p class="muted">Not anchored yet. The anchor carries only the output digest, on HCS topic 0.0.10977494, and lands here — never inside the receipt bytes.</p>`}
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
  const supersededById = await getSupersedingReceiptId(id);
  const baseUrl = req.nextUrl.origin;
  const attachmentsUrl = `${baseUrl}/receipts/aer1/${id}/attachments`;
  const accept = req.headers.get("accept") ?? "";
  const formatJson = req.nextUrl.searchParams.get("format") === "json";
  if (accept.includes("text/html") && !formatJson) {
    return new NextResponse(receiptHtml(receipt, attachments, baseUrl, supersededById), {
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
