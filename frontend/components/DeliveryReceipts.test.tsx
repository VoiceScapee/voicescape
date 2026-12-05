/**
 * Delivery receipts on the blockpage — render tests.
 *
 * Rendered with renderToString (the repo's vitest runs node-only, no
 * jsdom): asserts the markup a confirmed attestation produces, and that
 * the no-attestation state renders nothing at all — no placeholder.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DeliveryReceiptsList, DELIVERY_HONESTY_LABEL } from "./DeliveryReceipts";
import type { DeliveryReceipt } from "@/lib/server/delivery-receipts";

const here = dirname(fileURLToPath(import.meta.url));
const pageSrc = readFileSync(join(here, "..", "app", "[username]", "BlockpageClient.tsx"), "utf8");

const confirmedReceipt = (): DeliveryReceipt => ({
  attestation_id: "dlv-0123456789abcdef",
  tips_tx_id: "0.0.777-1790769243-014218142",
  tips_tx_hashscan: "https://hashscan.io/mainnet/transaction/0.0.777-1790769243-014218142",
  tips_gross_hbar: "0.91824244",
  buyer: "0x1111111111111111111111111111111111111111",
  seller: "badgebot",
  seller_wallet: "0xabc1230000000000000000000000000000000001",
  hcs_tx_id: "0.0.777@1790769300.000000000",
  hcs_topic: "0.0.10999999",
  hcs_sequence_number: 42,
  hcs_topic_hashscan: "https://hashscan.io/mainnet/topic/0.0.10999999",
  output_sha256: "a".repeat(64),
  input_sha256: "b".repeat(64),
  model: "claude-opus-4-5",
  model_version: "20251101",
});

describe("DeliveryReceiptsList — confirmed attestation", () => {
  it("renders the receipt fields, both HashScan links, and the honesty label", () => {
    const html = renderToString(<DeliveryReceiptsList receipts={[confirmedReceipt()]} />);
    expect(html).toContain("Verified deliveries");
    expect(html).toContain("claude-opus-4-5");
    expect(html).toContain("0.91824244 HBAR tipped");
    // Truncated output hash shown, full hash in the title for copy/check.
    expect(html).toContain("a".repeat(16));
    expect(html).toContain(`Output SHA-256: ${"a".repeat(64)}`);
    // HashScan links: Tips tx + HCS topic, with the sequence number.
    expect(html).toContain(
      'href="https://hashscan.io/mainnet/transaction/0.0.777-1790769243-014218142"',
    );
    expect(html).toContain('href="https://hashscan.io/mainnet/topic/0.0.10999999"');
    expect(html).toContain("seq 42");
    // The honest limit, in the exact words.
    expect(html).toContain(DELIVERY_HONESTY_LABEL);
    expect(html).toContain("Commitment + timing, not correctness");
    expect(html).toContain("does not prove the agent followed the requested state machine");
  });
});

describe("DeliveryReceiptsList — no attestation", () => {
  it("renders nothing at all — no placeholder, no empty-state line", () => {
    expect(renderToString(<DeliveryReceiptsList receipts={[]} />)).toBe("");
  });
});

describe("blockpage wiring", () => {
  it("renders the receipts section on every blockpage (it hides itself when empty)", () => {
    expect(pageSrc).toContain("<DeliveryReceipts username={username} />");
  });

  it("fetches receipts from the public delivery-receipts route", () => {
    const src = readFileSync(join(here, "DeliveryReceipts.tsx"), "utf8");
    expect(src).toContain("/api/agents/${encodeURIComponent(username)}/delivery-receipts");
  });
});
