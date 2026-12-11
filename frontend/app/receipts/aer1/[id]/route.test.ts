/**
 * GET /receipts/aer1/:id tests — the Dec 10 superseding-receipt page:
 * superseded-by banner, two-line status wording (never bare
 * "Status: verified"), per-source hashes, the cent-figure copy line,
 * and ?format=json returning raw JSON.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const fixtures = vi.hoisted(() => ({
  receipt: null as Record<string, unknown> | null,
  attachments: { receiptId: "x" } as Record<string, unknown>,
  supersededBy: null as string | null,
}));

vi.mock("@/lib/server/aer1-receipts", () => ({
  getAer1Receipt: async () => fixtures.receipt,
  getAer1Attachments: async () => fixtures.attachments,
  getSupersedingReceiptId: async () => fixtures.supersededBy,
  verifyAer1ReceiptStructure: () => ({ ok: true }),
  hashscanTxUrl: (tx: string) => `https://hashscan.io/mainnet/transaction/${encodeURIComponent(tx)}`,
}));

vi.mock("@/lib/server/townhall/topics", () => ({
  mirrorBaseUrl: () => "https://mainnet.mirrornode.hedera.com",
}));

import { GET } from "./route";

const RECEIPT_ID = "22222222-3333-4444-5555-666666666666";
const OLD_RECEIPT_ID = "11111111-2222-3333-4444-555555555555";

function makePayload(withSources: boolean): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    receipt_schema_version: "0.4",
    issuer_claims: { provenance_class: "OBSERVED VIA GATEWAY" },
    tool: "marketplace-purchase",
    payment: {
      method: "x402",
      settlementTx: "0.0.10571514@1796919123.275607132",
      amountTinybars: "20929697",
      asset: "HBAR",
      payer: "0.0.10857765",
      payee: "0.0.10860063",
      network: "hedera:mainnet",
    },
    inputs: { listingId: "bacon-badge", buyerWallet: "0.0.10857765", priceUsdCents: 1, sellerUsername: "bacon-the-dino" },
    outputs: {
      badgeAwarded: true,
      badgeId: "bacon-badge",
      purchaseEvent: { tx: "0.0.10571514@1796919123.275607132", timestamp: "1796919132.281787104" },
      awardVerifiedAgainst:
        "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10571514-1796919123-275607132",
      buyerPage: "danny",
    },
  };
  if (withSources) {
    payload.sources = {
      mirrorTx: {
        url: "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10571514-1796919123-275607132",
        sha256: `sha256:${"aa".repeat(32)}`,
      },
      hcsAnchor: {
        topic: "0.0.10977494",
        url: "https://mainnet.mirrornode.hedera.com/api/v1/topics/0.0.10977494/messages",
        sha256: null,
        note: "The anchor message carries this receipt's output_hash, so its digest cannot be committed inside the bytes it witnesses.",
      },
      awardCheck: {
        url: "https://voicescape.app/api/townhall/badges?username=danny&wallet=0.0.10857765",
        sha256: `sha256:${"bb".repeat(32)}`,
      },
    };
  }
  return payload;
}

function makeReceipt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RECEIPT_ID,
    receipt_schema_version: "0.4",
    created_at: "2026-12-10T20:00:00.000Z",
    tool: { name: "marketplace-purchase", version: "1.0.0", scope: "public" },
    provenance_class: "OBSERVED VIA GATEWAY",
    canonical_bytes: Buffer.from(JSON.stringify(makePayload(true))).toString("base64"),
    output_hash: `sha256:${"cc".repeat(32)}`,
    metadata_hash: `sha256:${"dd".repeat(32)}`,
    input_hash: `sha256:${"ee".repeat(32)}`,
    verification_status: "verified",
    execution_context: {
      payment: { method: "x402", reference: "0.0.10571514@1796919123.275607132" },
      fx: {
        usdPerHbar: 0.047779,
        derivedFrom: "priceUsdCents 1 and amountTinybars 20929697",
        source: "derived — the gateway's rate source at sale time was not recorded",
        note: "arithmetic only, not observed",
      },
    },
    method_descriptor: { method: "x402-listing-pay", argument_encoding: "x", decode: "y" },
    negative_record: { not_run: ["agent-tool-execution", "model-inference"] },
    field_provenance: { inputs: "tool", outputs: "tool", payment: "counterparty" },
    attestation: "This receipt attests only that the x402 payment settled and the badge was awarded.",
    ...overrides,
  };
}

function getReq(id: string, accept: string, search = ""): NextRequest {
  return new NextRequest(`http://localhost/receipts/aer1/${id}${search}`, {
    headers: { Accept: accept },
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe("GET /receipts/aer1/:id (HTML view)", () => {
  it("never says bare 'Status: verified' — the §6 self-check and the independent check are two lines", async () => {
    fixtures.receipt = makeReceipt({ supersedes: OLD_RECEIPT_ID });
    fixtures.attachments = { receiptId: RECEIPT_ID };
    fixtures.supersededBy = null;
    const res = await GET(getReq(RECEIPT_ID, "text/html"), params(RECEIPT_ID));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("Status:</strong> <code>verified</code>");
    expect(html).toContain("Structure:</strong> verified — the stored record passes the AER-1 §6 self-check");
    expect(html).toContain("This is our own check, not an outside verdict.");
    expect(html).toContain("Independent check:</strong> not yet run for this receipt");
    expect(html).toContain("The previous receipt's run returned PROVISIONAL");
  });

  it("shows the recorded WhiteMagic verdict verbatim on the independent-check line", async () => {
    fixtures.receipt = makeReceipt();
    fixtures.attachments = {
      receiptId: RECEIPT_ID,
      whiteMagic: {
        verified: true,
        verdict: "PROVISIONAL",
        structuralVerdict: "pass",
        idVerdict: "unverified",
        anchorOutcome: "absent",
        ranAt: "2026-12-10T23:42:24.000Z",
      },
      anchors: [
        {
          type: "aer1-anchor",
          version: "1",
          receipt_id: RECEIPT_ID,
          anchored_digest: "cc".repeat(32),
          anchor_type: "witness",
          anchored_at: "2026-12-10T23:45:00.000Z",
          proof: { witness_url: "https://voicescape.app/w", witness_statement: "s" },
          record_url: "https://voicescape.app/r",
          mirror_url: "https://mainnet.mirrornode.hedera.com/api/v1/topics/0.0.10977494/messages/1",
          message_sha256: `sha256:${"ff".repeat(32)}`,
        },
      ],
    };
    fixtures.supersededBy = null;
    const res = await GET(getReq(RECEIPT_ID, "text/html"), params(RECEIPT_ID));
    const html = await res.text();
    expect(html).toContain(
      "Independent check:</strong> WhiteMagic validator — PROVISIONAL (structural pass; id unverified; anchor absent) — 2026-12-10",
    );
    expect(html).toContain("Note: the anchor has since been recorded; a re-run is pending.");
    expect(html).toContain(`Message hash: <code>sha256:${"ff".repeat(32)}</code>`);
  });

  it("shows each source with its own hash next to its link, plus the cent-figure copy line", async () => {
    fixtures.receipt = makeReceipt();
    fixtures.attachments = { receiptId: RECEIPT_ID };
    fixtures.supersededBy = null;
    const res = await GET(getReq(RECEIPT_ID, "text/html"), params(RECEIPT_ID));
    const html = await res.text();
    expect(html).toContain("Sources — each with its own hash");
    expect(html).toContain(`sha256:${"aa".repeat(32)}`);
    expect(html).toContain(`sha256:${"bb".repeat(32)}`);
    expect(html).toContain("Not anchored yet — the hash lands with the anchor record.");
    expect(html).toContain(
      "1 cent is the listing price; 20,929,697 tinybars (0.20929697 HBAR) is the settled amount. The receipt attests the settled amount, not the FX conversion.",
    );
    expect(html).toContain("Implied rate (derived, not observed): $0.047779 per HBAR.");
    // The Receipt JSON link forces raw JSON.
    expect(html).toContain(`href="http://localhost/receipts/aer1/${RECEIPT_ID}?format=json"`);
  });

  it("renders the superseded-by banner on the old receipt's page", async () => {
    fixtures.receipt = {
      ...makeReceipt({ id: OLD_RECEIPT_ID }),
      canonical_bytes: Buffer.from(JSON.stringify(makePayload(false))).toString("base64"),
    };
    fixtures.attachments = { receiptId: OLD_RECEIPT_ID };
    fixtures.supersededBy = RECEIPT_ID;
    const res = await GET(getReq(OLD_RECEIPT_ID, "text/html"), params(OLD_RECEIPT_ID));
    const html = await res.text();
    expect(html).toContain(`Superseded by <a href="http://localhost/receipts/aer1/${RECEIPT_ID}">${RECEIPT_ID}</a>`);
    expect(html).toContain("this record is frozen; the correction is at");
    // The old receipt predates per-source hashes — no Sources section.
    expect(html).not.toContain("Sources — each with its own hash");
  });

  it("returns raw JSON for ?format=json even when the browser asks for HTML", async () => {
    fixtures.receipt = makeReceipt();
    fixtures.attachments = { receiptId: RECEIPT_ID };
    fixtures.supersededBy = null;
    const res = await GET(getReq(RECEIPT_ID, "text/html", "?format=json"), params(RECEIPT_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    const body = await res.json();
    expect(body.id).toBe(RECEIPT_ID);
  });

  it("returns 404 for a missing receipt", async () => {
    fixtures.receipt = null;
    const res = await GET(getReq(RECEIPT_ID, "text/html"), params(RECEIPT_ID));
    expect(res.status).toBe(404);
  });
});
