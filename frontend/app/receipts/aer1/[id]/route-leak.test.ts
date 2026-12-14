/**
 * Seeded leak-surface check for the public AER-1 receipt route.
 *
 * The receipt is public BY DESIGN, so the check is not "is it
 * reachable" but "does it carry ONLY the allowlisted public facts".
 * Marker values for every sensitive field class (claim code, IP hash,
 * salt, real page content) are seeded into the same store the route
 * reads from; one occurrence in any served response fails the check.
 * The JSON response's keys must also be exactly the allowlisted
 * receipt fields — a new field is a leak until the allowlist names it.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as getReceipt } from "./route";
import { GET as getAttachments } from "./attachments/route";
import { getKvStore } from "@/lib/server/store";
import { mintAer1ListingReceipt } from "@/lib/server/aer1-receipts";

// Distinct, searchable markers — one per sensitive field class.
const MARKER_CLAIM_CODE = "M4RK-CL41M";
const MARKER_IP_HASH = "deadbeef".repeat(8); // 64 hex chars, shaped like a hash
const MARKER_SALT = "MARKER-SALT-9f8e7d6c";
const MARKER_PAGE_CONTENT = "MARKER PAGE CONTENT — this must never appear in a receipt";
const MARKERS = [MARKER_CLAIM_CODE, MARKER_IP_HASH, MARKER_SALT, MARKER_PAGE_CONTENT];

const RECEIPT_ID = "11111111-2222-3333-4444-555555555555";

async function seedStoreAndMint(): Promise<void> {
  const store = getKvStore();
  // Seeded rows carrying every sensitive field class, in the same
  // store the receipt route reads — a route that dumped store rows
  // would surface these.
  await store.set(
    "intro:marker",
    JSON.stringify({
      handle: "marker-agent",
      claim_code: MARKER_CLAIM_CODE,
      ip_hash: MARKER_IP_HASH,
      salt: MARKER_SALT,
      content: MARKER_PAGE_CONTENT,
    }),
    3_600_000,
  );
  const result = await mintAer1ListingReceipt(
    {
      saleTx: "0.0.10857765@1765365600.000000000",
      listingId: "bacon-badge",
      sellerAccount: "0.0.10860063",
      sellerUsername: "bacon-the-dino",
      amountTinybars: "20704761",
      priceUsdCents: 1,
    },
    {
      store,
      verifyPayment: async () => ({
        ok: true as const,
        payer: "0.0.10857765",
        amountTinybars: "20704761",
        consensusTimestamp: "1765365600.000000000",
      }),
      resolveBuyerPage: async () => "danny",
      uuid: () => RECEIPT_ID,
      nowMs: () => Date.parse("2026-12-10T14:00:00.000Z"),
      // The minter hashes its sources at mint time; stub the fetches
      // so this leak check stays hermetic (no live mirror/HCS reads).
      fetchJson: async () => ({
        transactions: [
          {
            transaction_id: "0.0.10857765@1765365600.000000000",
            result: "SUCCESS",
            consensus_timestamp: "1765365600.000000000",
          },
        ],
      }),
      computeAwardBadges: async () => ({
        badges: [
          {
            id: "bacon-badge",
            name: "Bacon Badge",
            description: "Bought the official Bacon the Dino badge from his blockpage store — a real on-chain purchase.",
            icon: "🦕",
            category: "special" as const,
          },
        ],
      }),
    },
  );
  if (!result.ok) throw new Error(`mint failed: ${result.reason}`);
}

function getReq(path: string, accept: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, { headers: { accept } });
}

describe("GET /receipts/aer1/:id — seeded leak surface", () => {
  it("serves the bare receipt JSON with zero marker occurrences and allowlisted keys only", async () => {
    await seedStoreAndMint();
    const res = await getReceipt(getReq(`/receipts/aer1/${RECEIPT_ID}`, "application/json"), {
      params: Promise.resolve({ id: RECEIPT_ID }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const m of MARKERS) expect(text).not.toContain(m);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        "attestation",
        "canonical_bytes",
        "created_at",
        "execution_context",
        "field_provenance",
        "id",
        "input_hash",
        "metadata_hash",
        "method_descriptor",
        "negative_record",
        "output_hash",
        "provenance_class",
        "receipt_schema_version",
        "tool",
        "verification_status",
      ].sort(),
    );
    const payload = JSON.parse(Buffer.from(body.canonical_bytes as string, "base64").toString("utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(payload).sort()).toEqual(
      ["inputs", "issuer_claims", "outputs", "payment", "receipt_schema_version", "sources", "tool"].sort(),
    );
    // The sources member (Dec 10 superseding receipt) carries only
    // public facts — a URL and a hash per source — no page content,
    // no claim code, no salt. Named in the allowlist deliberately.
    const sources = payload.sources as Record<string, Record<string, unknown>>;
    expect(Object.keys(sources).sort()).toEqual(["awardCheck", "hcsAnchor", "mirrorTx"].sort());
    expect(Object.keys(sources.mirrorTx).sort()).toEqual(["sha256", "url"].sort());
    expect(Object.keys(sources.awardCheck).sort()).toEqual(["sha256", "url"].sort());
    expect(typeof sources.mirrorTx.sha256).toBe("string");
    expect(typeof sources.awardCheck.sha256).toBe("string");
    expect(sources.hcsAnchor.sha256).toBeNull();
    // Inner commitments (core rule 9): version + provenance bound inside.
    expect(payload.receipt_schema_version).toBe("0.4");
    expect(payload.issuer_claims).toEqual({ provenance_class: "OBSERVED VIA GATEWAY" });
    expect(payload.tool).toBe("marketplace-purchase");
    expect(Object.keys(payload.payment).sort()).toEqual(
      ["amountTinybars", "asset", "method", "network", "payee", "payer", "settlementTx"].sort(),
    );
    expect(Object.keys(payload.inputs).sort()).toEqual(
      ["buyerWallet", "listingId", "priceUsdCents", "sellerUsername"].sort(),
    );
    expect(Object.keys(payload.outputs).sort()).toEqual(
      ["awardVerifiedAgainst", "badgeAwarded", "badgeId", "buyerPage", "purchaseEvent"].sort(),
    );
  });

  it("serves the HTML view with zero marker occurrences", async () => {
    await seedStoreAndMint();
    const res = await getReceipt(getReq(`/receipts/aer1/${RECEIPT_ID}`, "text/html"), {
      params: Promise.resolve({ id: RECEIPT_ID }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const m of MARKERS) expect(text).not.toContain(m);
    // The human view still states the attestation bound.
    expect(text).toContain("attests only that the x402 payment settled and the badge was awarded");
  });

  it("serves the attachments index with zero marker occurrences", async () => {
    await seedStoreAndMint();
    const res = await getAttachments(getReq(`/receipts/aer1/${RECEIPT_ID}/attachments`, "application/json"), {
      params: Promise.resolve({ id: RECEIPT_ID }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const m of MARKERS) expect(text).not.toContain(m);
  });

  it("404s an unknown receipt id (no store dump on a miss)", async () => {
    const res = await getReceipt(getReq("/receipts/aer1/22222222-3333-4444-5555-666666666666", "application/json"), {
      params: Promise.resolve({ id: "22222222-3333-4444-5555-666666666666" }),
    });
    expect(res.status).toBe(404);
    const text = await res.text();
    for (const m of MARKERS) expect(text).not.toContain(m);
  });
});
