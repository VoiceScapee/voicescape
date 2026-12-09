/**
 * MCP delivery-attestation tool (E2) — unit tests.
 *
 * Mirror node, HCS, and the registry are all faked; the real network is
 * never touched. Fixtures follow the mockFetch pattern from
 * mcp-tools.test.ts / mcp-tools-marketplace.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import {
  attestDeliveryTool,
  buildAttestationId,
  getDeliveryAttestationTopic,
  DELIVERY_ATTESTATION_KIND,
  type DeliveryToolDeps,
  type PreparedDeliveryAttestation,
  type ConfirmedDeliveryAttestation,
} from "./mcp-tools-delivery";
import type { TownhallDeps } from "./townhall/handlers";
import { requestContextStorage } from "./mcp-tools";
import { resetKvStoreSingleton } from "./store";
import { listDeliveryReceipts } from "./delivery-receipts";
import { TIPSENT_TOPIC } from "../leaderboard";

const DELIVERY_TOPIC = "0.0.10999999";
const SELLER_OWNER_EVM = "0xabc1230000000000000000000000000000000001";
const SELLER_ACCOUNT = "0.0.777";
const BUYER_EVM = "0x1111111111111111111111111111111111111111";
const TIP_TX = "0.0.777-1790769243-014218142";
const TIP_TX_AT = "0.0.777@1790769243.014218142";
const GROSS = 91824244n; // tinybar — 0.91824244 HBAR
const FEE = (GROSS * 200n) / 10000n;
const OUTPUT_SHA = "a".repeat(64);
const INPUT_SHA = "b".repeat(64);

const RESOLVE_IFACE = new ethers.Interface([
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
]);

function resolvePageResult(ownerType: number, owner: string = SELLER_OWNER_EVM): string {
  return RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
    owner,
    "QmTestHash",
    BigInt(ownerType),
    "0x0000000000000000000000000000000000000000",
    "test agent",
  ]);
}

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

const pad32 = (n: bigint) => n.toString(16).padStart(64, "0");
const addrTopic = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();

function tipContractsResult(recipient: string = SELLER_OWNER_EVM) {
  return {
    contract_id: "0.0.10854060",
    status: "0x1",
    logs: [
      {
        topics: [TIPSENT_TOPIC, "0x" + "0".repeat(64), addrTopic(BUYER_EVM), addrTopic(recipient)],
        data: "0x" + pad32(GROSS) + pad32(FEE),
        timestamp: "1790769255.000001045",
      },
    ],
  };
}

/** Mirror mock: registered agent page (ownerType 1) + a real Tips payment to it. */
function mirrorFetch(ownerType: number | "unregistered" = 1, tipRecipient: string = SELLER_OWNER_EVM) {
  return (async (url: string) => {
    if (url.includes("/contracts/call")) {
      return ownerType === "unregistered" ? ok({ result: "0x" }) : ok({ result: resolvePageResult(ownerType) });
    }
    if (url.includes("/transactions/")) {
      return ok({
        transactions: [
          { entity_id: "0.0.10854060", result: "SUCCESS", consensus_timestamp: "1790769255.000001045" },
        ],
      });
    }
    if (url.includes("/contracts/results/")) {
      return ok(tipContractsResult(tipRecipient));
    }
    if (url.includes("/accounts/")) {
      return ok({ account: SELLER_ACCOUNT });
    }
    throw new Error("unexpected fetch " + url);
  }) as unknown as typeof fetch;
}

function fakeDeps(over: {
  verifyTx?: (txId: string, topic: string, payer: string) => Promise<{ message: string; sequenceNumber: number } | null>;
} = {}): TownhallDeps {
  return {
    hcs: {
      verifyTx: over.verifyTx ?? (async () => null),
      query: async () => [],
      queryAll: async () => [],
    },
    mirror: {
      resolveAccountId: async () => SELLER_ACCOUNT,
    },
    registry: {},
    auth: {},
    sales: {},
  } as unknown as TownhallDeps;
}

const CTX = { origin: "https://voicescape.vercel.app", clientIp: "9.9.9.9", requestId: null, authToken: null };

function withCtx<T>(fn: () => Promise<T>): Promise<T> {
  return requestContextStorage.run(CTX, fn);
}

const GOOD_ARGS = {
  seller_username: "badgebot",
  tips_tx_id: TIP_TX_AT,
  output_sha256: OUTPUT_SHA,
  input_sha256: INPUT_SHA,
  model: "claude-opus-4-5",
  model_version: "20251101",
};

function injected(over: Partial<DeliveryToolDeps> = {}): DeliveryToolDeps {
  return { fetchFn: mirrorFetch(1), townhallDeps: fakeDeps(), ...over };
}

describe("attest_delivery — topic fallback (known topic, Dec 9, 2026)", () => {
  let prevTopic: string | undefined;

  beforeEach(() => {
    resetKvStoreSingleton();
    prevTopic = process.env.DELIVERY_ATTESTATION_TOPIC;
    delete process.env.DELIVERY_ATTESTATION_TOPIC;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (prevTopic === undefined) delete process.env.DELIVERY_ATTESTATION_TOPIC;
    else process.env.DELIVERY_ATTESTATION_TOPIC = prevTopic;
  });

  it("getDeliveryAttestationTopic falls back to the known topic when unset", () => {
    // The delivery topic exists on mainnet (0.0.10977494, memo
    // "Voicescape delivery attestations") — no env var, no pending
    // error: step 1 prepares against the known topic.
    expect(getDeliveryAttestationTopic()).toBe("0.0.10977494");
  });

  it("step 1 prepares against the known topic with no env var set", async () => {
    const r = await withCtx(() => attestDeliveryTool(GOOD_ARGS, injected()));
    expect("error" in r).toBe(false);
    const p = r as PreparedDeliveryAttestation;
    expect(p.prepared).toBe(true);
    expect(p.topic).toBe("0.0.10977494");
  });
});

describe("attest_delivery — step 1 prepare", () => {
  let prevTopic: string | undefined;

  beforeEach(() => {
    resetKvStoreSingleton();
    prevTopic = process.env.DELIVERY_ATTESTATION_TOPIC;
    process.env.DELIVERY_ATTESTATION_TOPIC = DELIVERY_TOPIC;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (prevTopic === undefined) delete process.env.DELIVERY_ATTESTATION_TOPIC;
    else process.env.DELIVERY_ATTESTATION_TOPIC = prevTopic;
  });

  it("prepares the exact HCS message + topic for a real tip to the seller", async () => {
    const r = await withCtx(() => attestDeliveryTool(GOOD_ARGS, injected()));
    expect("error" in r).toBe(false);
    const p = r as PreparedDeliveryAttestation;
    expect(p.prepared).toBe(true);
    expect(p.topic).toBe(DELIVERY_TOPIC);
    expect(p.attestation_id).toBe(buildAttestationId("0.0.777-1790769243-014218142", OUTPUT_SHA));
    expect(p.message.v).toBe(1);
    expect(p.message.kind).toBe(DELIVERY_ATTESTATION_KIND);
    expect(p.message.seller).toBe("badgebot");
    expect(p.message.seller_wallet).toBe(SELLER_OWNER_EVM);
    expect(p.message.tips_tx_id).toBe("0.0.777-1790769243-014218142");
    expect(p.message.tips_gross_hbar).toBe("0.91824244");
    expect(p.message.output_sha256).toBe(OUTPUT_SHA);
    expect(p.message.input_sha256).toBe(INPUT_SHA);
    expect(p.message.model).toBe("claude-opus-4-5");
    expect(p.instructions).toMatch(/STEP 1 of 2/);
    expect(p.instructions).toMatch(/\$0\.0008 HCS message fee/);
    expect(Buffer.byteLength(JSON.stringify(p.message), "utf8")).toBeLessThanOrEqual(900);
  });

  it("rejects a bad output hash", async () => {
    const r = await withCtx(() =>
      attestDeliveryTool({ ...GOOD_ARGS, output_sha256: "not-a-hash" }, injected()),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/output_sha256/);
  });

  it("rejects a tip that paid a different page", async () => {
    const otherRecipient = "0x2222222222222222222222222222222222222222";
    const r = await withCtx(() =>
      attestDeliveryTool(GOOD_ARGS, injected({ fetchFn: mirrorFetch(1, otherRecipient) })),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/paid a different page/);
  });

  it("rejects an unregistered seller page", async () => {
    const r = await withCtx(() =>
      attestDeliveryTool(GOOD_ARGS, injected({ fetchFn: mirrorFetch("unregistered") })),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/not registered on-chain/);
  });

  it("rejects a human-owned seller page", async () => {
    const r = await withCtx(() =>
      attestDeliveryTool(GOOD_ARGS, injected({ fetchFn: mirrorFetch(0) })),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/human page/);
  });
});

describe("attest_delivery — step 2 confirm", () => {
  let prevTopic: string | undefined;

  beforeEach(() => {
    resetKvStoreSingleton();
    prevTopic = process.env.DELIVERY_ATTESTATION_TOPIC;
    process.env.DELIVERY_ATTESTATION_TOPIC = DELIVERY_TOPIC;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (prevTopic === undefined) delete process.env.DELIVERY_ATTESTATION_TOPIC;
    else process.env.DELIVERY_ATTESTATION_TOPIC = prevTopic;
  });

  async function prepare(): Promise<PreparedDeliveryAttestation> {
    const r = await withCtx(() => attestDeliveryTool(GOOD_ARGS, injected()));
    if ("error" in r) throw new Error(`prepare failed: ${r.error}`);
    return r as PreparedDeliveryAttestation;
  }

  it("confirms and returns the linked receipt (Tips tx ↔ HCS sequence ↔ output hash)", async () => {
    const p = await prepare();
    const hcsTxId = "0.0.777@1790769300.000000000";
    const deps = fakeDeps({
      verifyTx: async (txId, topic, payer) => {
        expect(txId).toBe(hcsTxId);
        expect(topic).toBe(DELIVERY_TOPIC);
        expect(payer).toBe(SELLER_ACCOUNT);
        return { message: JSON.stringify(p.message), sequenceNumber: 42 };
      },
    });
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: hcsTxId, attestation_id: p.attestation_id },
        injected({ townhallDeps: deps }),
      ),
    );
    expect("error" in r).toBe(false);
    const c = r as ConfirmedDeliveryAttestation;
    expect(c.confirmed).toBe(true);
    expect(c.attestation_id).toBe(p.attestation_id);
    expect(c.tips_tx_id).toBe("0.0.777-1790769243-014218142");
    expect(c.tips_gross_hbar).toBe("0.91824244");
    expect(c.buyer).toBe(BUYER_EVM);
    expect(c.hcs_tx_id).toBe(hcsTxId);
    expect(c.hcs_topic).toBe(DELIVERY_TOPIC);
    expect(c.hcs_sequence_number).toBe(42);
    expect(c.output_sha256).toBe(OUTPUT_SHA);
    expect(c.verify_yourself).toMatch(/sequence 42/);
    expect(c.verify_yourself).toMatch(new RegExp(OUTPUT_SHA));
    expect(c.note).toMatch(/does NOT prove the agent followed the requested state machine/);
  });

  it("records the confirmed receipt so the seller's blockpage can show it", async () => {
    const p = await prepare();
    const hcsTxId = "0.0.777@1790769300.000000000";
    const deps = fakeDeps({
      verifyTx: async () => ({ message: JSON.stringify(p.message), sequenceNumber: 42 }),
    });
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: hcsTxId, attestation_id: p.attestation_id },
        injected({ townhallDeps: deps }),
      ),
    );
    expect("error" in r).toBe(false);
    const list = await listDeliveryReceipts("badgebot", 20);
    expect(list.count).toBe(1);
    const stored = list.receipts[0];
    expect(stored.attestation_id).toBe(p.attestation_id);
    expect(stored.tips_tx_id).toBe("0.0.777-1790769243-014218142");
    expect(stored.tips_tx_hashscan).toMatch(/^https:\/\/hashscan\.io\/mainnet\/transaction\//);
    expect(stored.hcs_topic).toBe(DELIVERY_TOPIC);
    expect(stored.hcs_sequence_number).toBe(42);
    expect(stored.hcs_topic_hashscan).toBe(`https://hashscan.io/mainnet/topic/${DELIVERY_TOPIC}`);
    expect(stored.output_sha256).toBe(OUTPUT_SHA);
    // Idempotent: re-running step 2 for the same attestation stores no duplicate.
    await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: hcsTxId, attestation_id: p.attestation_id },
        injected({ townhallDeps: deps }),
      ),
    );
    expect((await listDeliveryReceipts("badgebot", 20)).count).toBe(1);
  });

  it("records nothing when step 2 fails verification", async () => {
    const p = await prepare();
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000", attestation_id: p.attestation_id },
        injected({ townhallDeps: fakeDeps({ verifyTx: async () => null }) }),
      ),
    );
    expect("error" in r).toBe(true);
    expect((await listDeliveryReceipts("badgebot", 20)).count).toBe(0);
  });

  it("requires attestation_id for step 2", async () => {
    const r = await withCtx(() =>
      attestDeliveryTool({ ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000" }, injected()),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/attestation_id is required/);
  });

  it("rejects a mismatched attestation_id", async () => {
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000", attestation_id: "dlv-0000000000000000" },
        injected(),
      ),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/does not match/);
  });

  it("fails closed when the HCS tx does not verify (wrong topic/payer)", async () => {
    const p = await prepare();
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000", attestation_id: p.attestation_id },
        injected({ townhallDeps: fakeDeps({ verifyTx: async () => null }) }),
      ),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/verification failed/);
  });

  it("rejects an on-chain message whose fields differ from the prepared ones", async () => {
    const p = await prepare();
    const tampered = { ...p.message, output_sha256: "c".repeat(64) };
    const deps = fakeDeps({
      verifyTx: async () => ({ message: JSON.stringify(tampered), sequenceNumber: 7 }),
    });
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000", attestation_id: p.attestation_id },
        injected({ townhallDeps: deps }),
      ),
    );
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/mismatch for field "output_sha256"/);
  });

  it("accepts a re-encoded message with the same fields (key order is not binding)", async () => {
    const p = await prepare();
    // Re-encode with reversed key order — semantic compare must still pass.
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(p.message).reverse()));
    const deps = fakeDeps({
      verifyTx: async () => ({ message: reordered, sequenceNumber: 9 }),
    });
    const r = await withCtx(() =>
      attestDeliveryTool(
        { ...GOOD_ARGS, hcs_tx_id: "0.0.777@1790769300.000000000", attestation_id: p.attestation_id },
        injected({ townhallDeps: deps }),
      ),
    );
    expect("error" in r).toBe(false);
    expect((r as ConfirmedDeliveryAttestation).hcs_sequence_number).toBe(9);
  });
});
