/**
 * Confirmed delivery receipts — KV index tests.
 *
 * The store is the real in-memory store, cleared between tests with
 * unique key prefixes (same pattern as reviews.test.ts). No network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";
import {
  listDeliveryReceipts,
  recordDeliveryReceipt,
  MAX_DELIVERY_RECEIPTS_PER_AGENT,
  type DeliveryReceipt,
} from "./delivery-receipts";

const receipt = (over: Partial<DeliveryReceipt> = {}): DeliveryReceipt => ({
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
  ...over,
});

describe("delivery receipts — KV index", () => {
  beforeEach(() => {
    resetKvStoreSingleton();
  });

  afterEach(async () => {
    await getKvStore().clearPrefix("agent:delivery-receipts:");
  });

  it("returns an empty list for a seller with no confirmed attestations", async () => {
    const list = await listDeliveryReceipts("badgebot", 20);
    expect(list.count).toBe(0);
    expect(list.receipts).toEqual([]);
  });

  it("records and lists a receipt, newest first", async () => {
    await recordDeliveryReceipt(receipt());
    await recordDeliveryReceipt(
      receipt({ attestation_id: "dlv-fedcba9876543210", hcs_sequence_number: 43 }),
    );
    const list = await listDeliveryReceipts("badgebot", 20);
    expect(list.count).toBe(2);
    expect(list.receipts[0].hcs_sequence_number).toBe(43);
    expect(list.receipts[1].hcs_sequence_number).toBe(42);
  });

  it("is idempotent on attestation_id — a re-run stores no duplicate", async () => {
    await recordDeliveryReceipt(receipt());
    await recordDeliveryReceipt(receipt());
    expect((await listDeliveryReceipts("badgebot", 20)).count).toBe(1);
  });

  it("caps the list per seller", async () => {
    for (let i = 0; i < MAX_DELIVERY_RECEIPTS_PER_AGENT + 5; i++) {
      await recordDeliveryReceipt(receipt({ attestation_id: `dlv-${String(i).padStart(16, "0")}` }));
    }
    const list = await listDeliveryReceipts("badgebot", MAX_DELIVERY_RECEIPTS_PER_AGENT + 5);
    expect(list.count).toBe(MAX_DELIVERY_RECEIPTS_PER_AGENT);
  });

  it("treats a corrupt stored value as empty, never throws", async () => {
    await getKvStore().set(
      "agent:delivery-receipts:badgebot",
      "{not json",
      10 * 365 * 24 * 3600 * 1000,
    );
    const list = await listDeliveryReceipts("badgebot", 20);
    expect(list.count).toBe(0);
  });

  it("drops stored rows missing the HashScan links or sequence number", async () => {
    const good = receipt();
    const bad = { ...receipt({ attestation_id: "dlv-badbadbadbadbad" }) };
    delete (bad as Partial<DeliveryReceipt>).hcs_topic_hashscan;
    await getKvStore().set(
      "agent:delivery-receipts:badgebot",
      JSON.stringify([bad, good]),
      10 * 365 * 24 * 3600 * 1000,
    );
    const list = await listDeliveryReceipts("badgebot", 20);
    expect(list.count).toBe(1);
    expect(list.receipts[0].attestation_id).toBe(good.attestation_id);
  });
});
