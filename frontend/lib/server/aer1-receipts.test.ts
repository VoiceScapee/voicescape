/**
 * AER-1 receipt minter tests — Brennan's two conditions, §9
 * immutability (supersedes), idempotency, and the sign/anchor
 * attachments landing alongside (never inside) the receipt.
 */
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMemoryKvStore } from "./store";
import { canonicalJson, sha256Digest } from "./aer1-canonical";
import {
  aer1DerivedFx,
  buildReceiptSignMessageFor,
  getAer1Attachments,
  getAer1Receipt,
  getSupersedingReceiptId,
  mintAer1ListingReceipt,
  recordWhiteMagicVerdict,
  submitAer1Anchor,
  submitReceiptSignature,
  verifyAer1ReceiptStructure,
  aer1CanonicalBytes,
  aer1InputHash,
  aer1OutputHash,
} from "./aer1-receipts";

const SALE_TX = "0.0.10857765@1765365600.000000000";
const SELLER = "0.0.10860063";
const BUYER = "0.0.10857765";
const AMOUNT = "20704761";
const NOW = Date.parse("2026-12-10T14:00:00.000Z");
const MIRROR_TX_FIXTURE = {
  transactions: [
    {
      transaction_id: SALE_TX,
      result: "SUCCESS",
      consensus_timestamp: "1765365600.000000000",
    },
  ],
};
const BACON_BADGE_ENTRY = {
  id: "bacon-badge",
  name: "Bacon Badge",
  description: "Bought the official Bacon the Dino badge from his blockpage store — a real on-chain purchase.",
  icon: "🦕",
  category: "special" as const,
};

function mintDeps(overrides: Record<string, unknown> = {}) {
  return {
    store: createMemoryKvStore(),
    verifyPayment: async () => ({
      ok: true as const,
      payer: BUYER,
      amountTinybars: AMOUNT,
      consensusTimestamp: "1765365600.000000000",
    }),
    resolveBuyerPage: async () => "danny",
    uuid: () => "11111111-2222-3333-4444-555555555555",
    nowMs: () => NOW,
    fetchJson: async () => MIRROR_TX_FIXTURE,
    computeAwardBadges: async () => ({ badges: [BACON_BADGE_ENTRY] }),
    ...overrides,
  };
}

async function mintOnce(depsOverrides: Record<string, unknown> = {}) {
  const deps = mintDeps(depsOverrides);
  const result = await mintAer1ListingReceipt(
    {
      saleTx: SALE_TX,
      listingId: "bacon-badge",
      sellerAccount: SELLER,
      sellerUsername: "bacon-the-dino",
      amountTinybars: AMOUNT,
      priceUsdCents: 1,
    },
    deps,
  );
  if (!result.ok) throw new Error(`mint failed: ${result.reason}`);
  return { result, deps };
}

describe("mintAer1ListingReceipt", () => {
  it("mints a receipt whose hashes verify (Brennan condition 1: payment + award inside the hashed bytes)", async () => {
    const { result } = await mintOnce();
    expect(result.replayed).toBe(false);
    const r = result.receipt;
    expect(r.receipt_schema_version).toBe("0.4");
    expect(r.provenance_class).toBe("OBSERVED VIA GATEWAY");
    expect(r.tool).toEqual({ name: "marketplace-purchase", version: "1.0.0", scope: "public" });
    expect(r.verification_status).toBe("verified");
    // The payload decodes to payment facts AND the award fact.
    const payload = JSON.parse(Buffer.from(r.canonical_bytes, "base64").toString("utf8"));
    expect(payload.payment).toEqual({
      method: "x402",
      settlementTx: SALE_TX,
      amountTinybars: AMOUNT,
      asset: "HBAR",
      payer: BUYER,
      payee: SELLER,
      network: "hedera:mainnet",
    });
    expect(payload.inputs).toEqual({
      buyerWallet: BUYER,
      listingId: "bacon-badge",
      priceUsdCents: 1,
      sellerUsername: "bacon-the-dino",
    });
    expect(payload.outputs.badgeAwarded).toBe(true);
    expect(payload.outputs.badgeId).toBe("bacon-badge");
    expect(payload.outputs.buyerPage).toBe("danny");
    expect(payload.outputs.purchaseEvent.tx).toBe(SALE_TX);
    // Regression: the mirror base has no /api/v1 suffix, so the link
    // must carry it — without it the "Mirror-node transaction" link
    // 404s (Dec 10, live: the anchor submit failed the same way).
    expect(payload.outputs.awardVerifiedAgainst).toBe(
      "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10857765-1765365600-000000000",
    );
    // Inner commitments (AER-1 core rule 9): the schema version and
    // the provenance claim are committed inside the hashed bytes and
    // must equal the outer receipt members.
    expect(payload.receipt_schema_version).toBe("0.4");
    expect(payload.issuer_claims).toEqual({ provenance_class: "OBSERVED VIA GATEWAY" });
    expect(payload.tool).toBe("marketplace-purchase");
    // The digests recompute from the stored bytes.
    expect(r.output_hash).toBe(aer1OutputHash(r.canonical_bytes));
    expect(r.input_hash).toBe(aer1InputHash(payload.inputs));
    expect(r.canonical_bytes).toBe(aer1CanonicalBytes(payload));
    expect(verifyAer1ReceiptStructure(r)).toEqual({ ok: true });
  });

  it("states in its own text that payment and award are all it attests (Brennan condition 2)", async () => {
    const { result } = await mintOnce();
    expect(result.receipt.attestation).toMatch(/only that the x402 payment settled and the badge was awarded/);
    expect(result.receipt.attestation).toMatch(/no agent tool execution and no model inference/);
    expect(result.receipt.negative_record).toEqual({ not_run: ["agent-tool-execution", "model-inference"] });
    expect(result.receipt.method_descriptor.method).toBe("x402-listing-pay");
    expect(result.receipt.execution_context.payment).toEqual({ method: "x402", reference: SALE_TX });
  });

  it("is idempotent on the sale tx (a second mint returns the first receipt)", async () => {
    const deps = mintDeps();
    const first = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    const second = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      { ...deps, uuid: () => "22222222-3333-4444-5555-666666666666", nowMs: () => NOW + 60_000 },
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("mint failed");
    expect(second.replayed).toBe(true);
    expect(second.receipt.id).toBe(first.receipt.id);
  });

  it("refuses to mint when the mirror has not verified the payment", async () => {
    const deps = mintDeps({
      verifyPayment: async () => ({ ok: false as const, reason: "payment transaction not found", retryable: true }),
    });
    const result = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("mint should have failed");
    expect(result.code).toBe("payment-unverified");
    expect(result.retryable).toBe(true);
  });

  it("never trusts the caller's payer claim — the payer comes from the mirror", async () => {
    const deps = mintDeps({
      verifyPayment: async () => ({
        ok: true as const,
        payer: "0.0.99999999",
        amountTinybars: AMOUNT,
        consensusTimestamp: "1765365600.000000000",
      }),
    });
    const result = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("mint failed");
    const payload = JSON.parse(Buffer.from(result.receipt.canonical_bytes, "base64").toString("utf8"));
    expect(payload.payment.payer).toBe("0.0.99999999");
    expect(payload.inputs.buyerWallet).toBe("0.0.99999999");
  });

  it("mints a correction as a new receipt that supersedes the old one (§9)", async () => {
    const { result: first, deps } = await mintOnce();
    const second = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "33333333-4444-5555-6666-777777777777", nowMs: () => NOW + 60_000 },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("mint failed");
    expect(second.replayed).toBe(false);
    expect(second.receipt.supersedes).toBe(first.receipt.id);
    expect(second.receipt.id).not.toBe(first.receipt.id);
    // The old receipt is untouched.
    const old = await getAer1Receipt(first.receipt.id, { store: deps.store });
    expect(old?.id).toBe(first.receipt.id);
    expect(old?.supersedes).toBeUndefined();
  });

  it("mints a superseding receipt for the SAME sale tx (Gap A carve-out: same sale, new receipt)", async () => {
    const { result: first, deps } = await mintOnce();
    const second = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "33333333-4444-5555-6666-777777777777", nowMs: () => NOW + 60_000 },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("mint failed");
    expect(second.replayed).toBe(false);
    // Same sale facts → same inputs → input_hash unchanged.
    expect(second.receipt.input_hash).toBe(first.receipt.input_hash);
    // Same payload (same sale, same source snapshots) → same
    // output_hash; the receipts differ by id + created_at, so the
    // metadata_hash (which binds id + created_at) differs. The real
    // original predates the sources member, so its output hash does
    // differ from the superseding receipt's.
    expect(second.receipt.output_hash).toBe(first.receipt.output_hash);
    expect(second.receipt.metadata_hash).not.toBe(first.receipt.metadata_hash);
    // Per-source hashes are committed in the canonical bytes.
    const payload = JSON.parse(Buffer.from(second.receipt.canonical_bytes, "base64").toString("utf8"));
    expect(payload.sources.mirrorTx.url).toBe(
      "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10857765-1765365600-000000000",
    );
    expect(payload.sources.mirrorTx.sha256).toBe(sha256Digest(canonicalJson(MIRROR_TX_FIXTURE)));
    expect(payload.sources.awardCheck.url).toBe(
      "https://voicescape.app/api/townhall/badges?username=danny&wallet=0.0.10857765",
    );
    expect(payload.sources.awardCheck.sha256).toBe(sha256Digest(canonicalJson(BACON_BADGE_ENTRY)));
    // The anchor message carries this receipt's output hash, so its
    // digest cannot be inside the bytes it witnesses.
    expect(payload.sources.hcsAnchor.topic).toBe("0.0.10977494");
    expect(payload.sources.hcsAnchor.sha256).toBeNull();
    expect(payload.sources.hcsAnchor.note).toMatch(/cannot be committed inside the bytes it witnesses/);
    // The derived FX note is arithmetic only, never the gateway's rate.
    expect(second.receipt.execution_context.fx).toEqual({
      usdPerHbar: aer1DerivedFx(1, AMOUNT).usdPerHbar,
      derivedFrom: `priceUsdCents 1 and amountTinybars ${AMOUNT}`,
      source: "derived — the gateway's rate source at sale time was not recorded",
      note: "arithmetic only, not observed",
    });
    // A plain re-mint still returns the ORIGINAL — the by-sale index
    // keeps pointing at it.
    const third = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      { ...deps, uuid: () => "44444444-5555-6666-7777-888888888888" },
    );
    expect(third.ok && third.replayed).toBe(true);
    if (!third.ok) throw new Error("mint failed");
    expect(third.receipt.id).toBe(first.receipt.id);
  });

  it("pins the corrected mirror URL and the derived rate for the live sale tx", async () => {
    const liveTx = "0.0.10571514@1796919123.275607132";
    const deps = mintDeps({
      verifyPayment: async () => ({
        ok: true as const,
        payer: BUYER,
        amountTinybars: "20929697",
        consensusTimestamp: "1796919132.281787104",
      }),
      fetchJson: async () => ({
        transactions: [{ transaction_id: liveTx, result: "SUCCESS", consensus_timestamp: "1796919132.281787104" }],
      }),
    });
    const result = await mintAer1ListingReceipt(
      { saleTx: liveTx, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: "20929697", priceUsdCents: 1 },
      deps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("mint failed");
    const payload = JSON.parse(Buffer.from(result.receipt.canonical_bytes, "base64").toString("utf8"));
    // Regression: the original receipt committed this URL without
    // /api/v1, so it 404d — the superseding receipt must carry the
    // corrected string exactly.
    expect(payload.outputs.awardVerifiedAgainst).toBe(
      "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10571514-1796919123-275607132",
    );
    expect(payload.sources.mirrorTx.url).toBe(
      "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10571514-1796919123-275607132",
    );
    // 1 cent for 20,929,697 tinybars → $0.047779/HBAR, round-trip verified.
    expect(result.receipt.execution_context.fx?.usdPerHbar).toBe(0.047779);
  });

  it("refuses supersedes naming a receipt for a different sale", async () => {
    const { result: first, deps } = await mintOnce();
    const other = await mintAer1ListingReceipt(
      {
        saleTx: "0.0.10857765@1765365601.000000000",
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "33333333-4444-5555-6666-777777777777" },
    );
    expect(other.ok).toBe(false);
    if (other.ok) throw new Error("mint should have failed");
    expect(other.code).toBe("bad-supersedes");
  });

  it("refuses supersedes naming a receipt that does not exist", async () => {
    const deps = mintDeps();
    const result = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: "99999999-8888-7777-6666-555555555555",
      },
      deps,
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("mint should have failed");
    expect(result.code).toBe("bad-supersedes");
  });

  it("returns the existing successor when a receipt is superseded twice (chain stays linear)", async () => {
    const { result: first, deps } = await mintOnce();
    const second = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "33333333-4444-5555-6666-777777777777", nowMs: () => NOW + 60_000 },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("mint failed");
    const third = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "44444444-5555-6666-7777-888888888888", nowMs: () => NOW + 120_000 },
    );
    expect(third.ok).toBe(true);
    if (!third.ok) throw new Error("mint failed");
    expect(third.replayed).toBe(true);
    expect(third.receipt.id).toBe(second.receipt.id);
  });

  it("records the superseded-by reverse link (Gap B)", async () => {
    const { result: first, deps } = await mintOnce();
    expect(await getSupersedingReceiptId(first.receipt.id, { store: deps.store })).toBeNull();
    const second = await mintAer1ListingReceipt(
      {
        saleTx: SALE_TX,
        listingId: "bacon-badge",
        sellerAccount: SELLER,
        sellerUsername: "bacon-the-dino",
        amountTinybars: AMOUNT,
        priceUsdCents: 1,
        supersedes: first.receipt.id,
      },
      { ...deps, uuid: () => "33333333-4444-5555-6666-777777777777" },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("mint failed");
    expect(await getSupersedingReceiptId(first.receipt.id, { store: deps.store })).toBe(second.receipt.id);
    expect(await getSupersedingReceiptId(second.receipt.id, { store: deps.store })).toBeNull();
  });

  it("fails the mint when the mirror transaction source does not answer", async () => {
    const deps = mintDeps({ fetchJson: async () => null });
    const result = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("mint should have failed");
    expect(result.code).toBe("source-unavailable");
    expect(result.retryable).toBe(true);
  });

  it("fails the mint when the award check does not return the badge entry", async () => {
    const deps = mintDeps({ computeAwardBadges: async () => ({ badges: [] }) });
    const result = await mintAer1ListingReceipt(
      { saleTx: SALE_TX, listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("mint should have failed");
    expect(result.code).toBe("source-unavailable");
    expect(result.retryable).toBe(true);
  });

  it("rejects bad input without touching the store", async () => {
    const deps = mintDeps();
    const bad = await mintAer1ListingReceipt(
      { saleTx: "not-a-tx", listingId: "bacon-badge", sellerAccount: SELLER, sellerUsername: "bacon-the-dino", amountTinybars: AMOUNT, priceUsdCents: 1 },
      deps,
    );
    expect(bad.ok).toBe(false);
  });
});

describe("verifyAer1ReceiptStructure", () => {
  it("catches a tampered output_hash", async () => {
    const { result } = await mintOnce();
    const tampered = { ...result.receipt, output_hash: `sha256:${"00".repeat(32)}` };
    expect(verifyAer1ReceiptStructure(tampered).ok).toBe(false);
  });

  it("catches non-canonical base64", async () => {
    const { result } = await mintOnce();
    const tampered = { ...result.receipt, canonical_bytes: result.receipt.canonical_bytes + "==" };
    expect(verifyAer1ReceiptStructure(tampered).ok).toBe(false);
  });

  it("rejects the nil UUID", async () => {
    const { result } = await mintOnce();
    const nil = { ...result.receipt, id: "00000000-0000-0000-0000-000000000000" };
    expect(verifyAer1ReceiptStructure(nil).ok).toBe(false);
  });
});

describe("submitReceiptSignature", () => {
  // Ed25519 keypair generated in-test; the server verifies against the
  // raw public key hex, exactly as the mirror node reports it.
  function edKeypair() {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const spki = publicKey.export({ type: "spki", format: "der" });
    const rawPub = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");
    return { privateKey, rawPub };
  }

  it("records a valid seller signature alongside the receipt (never inside it)", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const { privateKey, rawPub } = edKeypair();
    const { message } = buildReceiptSignMessageFor(receipt, {
      signerUsername: "bacon-the-dino",
      nonce: 1,
      origin: "https://voicescape.app",
      nowMs: NOW,
    });
    const prefixed = `\u0019Hedera Signed Message:\n${message.length}${message}`;
    const sig = nodeSign(null, Buffer.from(prefixed, "utf8"), privateKey);
    const submit = await submitReceiptSignature(
      { receiptId: receipt.id, message, signature: Buffer.from(sig).toString("hex"), origin: "https://voicescape.app" },
      {
        store: deps.store,
        nowMs: () => NOW + 60_000,
        lookupPage: async () => ({ found: true, owner_account: SELLER }),
        fetchAccountKey: async () => ({ keyHex: rawPub, keyType: "ED25519" }),
      },
    );
    expect(submit.ok).toBe(true);
    if (!submit.ok) throw new Error(`sign failed: ${submit.reason}`);
    expect(submit.signature.signerAccount).toBe(SELLER);
    // The receipt itself is untouched — the signature lives alongside.
    const stored = await getAer1Receipt(receipt.id, { store: deps.store });
    expect(stored?.output_hash).toBe(receipt.output_hash);
    expect(JSON.stringify(stored)).not.toContain("signature");
    const attachments = await getAer1Attachments(receipt.id, { store: deps.store });
    expect(attachments.signature?.signature).toBe(Buffer.from(sig).toString("hex"));
  });

  it("refuses a signature from a non-seller", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const { message } = buildReceiptSignMessageFor(receipt, {
      signerUsername: "someone-else",
      nonce: 1,
      origin: "https://voicescape.app",
      nowMs: NOW,
    });
    const submit = await submitReceiptSignature(
      { receiptId: receipt.id, message, signature: "ab".repeat(64), origin: "https://voicescape.app" },
      {
        store: deps.store,
        nowMs: () => NOW + 60_000,
        lookupPage: async () => ({ found: true, owner_account: "0.0.99999999" }),
        fetchAccountKey: async () => ({ keyHex: "00".repeat(32), keyType: "ED25519" }),
      },
    );
    expect(submit.ok).toBe(false);
    if (submit.ok) throw new Error("sign should have failed");
    expect(submit.code).toBe("not-seller");
  });

  it("refuses a stale nonce", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const { message } = buildReceiptSignMessageFor(receipt, {
      signerUsername: "bacon-the-dino",
      nonce: 1,
      origin: "https://voicescape.app",
      nowMs: NOW,
    });
    // Pre-consume nonce 1 for this seller.
    await deps.store.set("aer1-receipt-sign-nonce:bacon-the-dino", "1", 10 * 365 * 24 * 3600_000);
    const submit = await submitReceiptSignature(
      { receiptId: receipt.id, message, signature: "ab".repeat(64), origin: "https://voicescape.app" },
      {
        store: deps.store,
        nowMs: () => NOW + 60_000,
        lookupPage: async () => ({ found: true, owner_account: SELLER }),
        fetchAccountKey: async () => ({ keyHex: "00".repeat(32), keyType: "ED25519" }),
      },
    );
    expect(submit.ok).toBe(false);
    if (submit.ok) throw new Error("sign should have failed");
    expect(submit.code).toBe("stale-nonce");
  });
});

describe("submitAer1Anchor", () => {
  it("records a witness anchor only when the HCS message matches the receipt digest", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const digestHex = receipt.output_hash.replace(/^sha256:/, "");
    const anchorMessage = JSON.stringify({
      v: 1,
      kind: "aer1_anchor",
      receipt_id: receipt.id,
      anchored_digest: digestHex,
      attested_at: "2026-12-10T14:00:00.000Z",
    });
    const fetchImpl = (async () =>
      ({
        ok: true,
        json: async () => ({
          consensus_timestamp: "1765365600.123456789",
          message: Buffer.from(anchorMessage, "utf8").toString("base64"),
          sequence_number: 7,
        }),
      }) as unknown as Response) as typeof fetch;
    const result = await submitAer1Anchor(
      {
        receiptId: receipt.id,
        topic: "0.0.10977494",
        sequence: 7,
        hcsTxId: "0.0.10860063@1765365600.123456789",
        receiptUrl: `https://voicescape.app/receipts/aer1/${receipt.id}`,
        statementUrl: `https://voicescape.app/api/aer1/receipts/${receipt.id}/anchor-statement?topic=0.0.10977494&sequence=7`,
      },
      { store: deps.store, fetchImpl },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`anchor failed: ${result.reason}`);
    expect(result.anchor.anchor_type).toBe("witness");
    expect(result.anchor.anchored_digest).toBe(digestHex);
    expect(result.anchor.proof.witness_statement).toContain(digestHex);
    const attachments = await getAer1Attachments(receipt.id, { store: deps.store });
    expect(attachments.anchors?.length).toBe(1);
    // The receipt itself is untouched — the anchor record lives
    // alongside, never inside the receipt bytes. (The word "anchor"
    // appears in the method descriptor's prose; what must be absent
    // is an anchors member on the receipt itself.)
    const stored = await getAer1Receipt(receipt.id, { store: deps.store });
    expect((stored as unknown as Record<string, unknown>).anchors).toBeUndefined();
    expect((stored as unknown as Record<string, unknown>).signature).toBeUndefined();
  });

  it("records the hash of the decoded anchor message bytes alongside (Dec 10: S2 cannot be inside the receipt bytes)", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const digestHex = receipt.output_hash.replace(/^sha256:/, "");
    const anchorMessage = JSON.stringify({
      v: 1,
      kind: "aer1_anchor",
      receipt_id: receipt.id,
      anchored_digest: digestHex,
      attested_at: "2026-12-10T14:00:00.000Z",
    });
    const fetchImpl = (async () =>
      ({
        ok: true,
        json: async () => ({
          consensus_timestamp: "1765365600.123456789",
          message: Buffer.from(anchorMessage, "utf8").toString("base64"),
          sequence_number: 7,
        }),
      }) as unknown as Response) as typeof fetch;
    const result = await submitAer1Anchor(
      {
        receiptId: receipt.id,
        topic: "0.0.10977494",
        sequence: 7,
        receiptUrl: `https://voicescape.app/receipts/aer1/${receipt.id}`,
        statementUrl: `https://voicescape.app/api/aer1/receipts/${receipt.id}/anchor-statement?topic=0.0.10977494&sequence=7`,
      },
      { store: deps.store, fetchImpl },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`anchor failed: ${result.reason}`);
    // The message carries this receipt's output hash, so its digest
    // cannot be committed inside the bytes it witnesses — it lives on
    // the anchor record and reproduces cold from the linked message.
    expect(result.anchor.message_sha256).toBe(sha256Digest(anchorMessage));
    const attachments = await getAer1Attachments(receipt.id, { store: deps.store });
    expect(attachments.anchors?.[0]?.message_sha256).toBe(sha256Digest(anchorMessage));
  });

  it("fetches the HCS message from the mirror node's /api/v1 path", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const digestHex = receipt.output_hash.replace(/^sha256:/, "");
    const anchorMessage = JSON.stringify({
      v: 1,
      kind: "aer1_anchor",
      receipt_id: receipt.id,
      anchored_digest: digestHex,
      attested_at: "2026-12-10T14:00:00.000Z",
    });
    const seenUrls: string[] = [];
    const fetchImpl = (async (url: string) =>
      (seenUrls.push(url),
      {
        ok: true,
        json: async () => ({
          consensus_timestamp: "1765365600.123456789",
          message: Buffer.from(anchorMessage, "utf8").toString("base64"),
          sequence_number: 7,
        }),
      }) as unknown as Response) as typeof fetch;
    const result = await submitAer1Anchor(
      {
        receiptId: receipt.id,
        topic: "0.0.10977494",
        sequence: 7,
        receiptUrl: `https://voicescape.app/receipts/aer1/${receipt.id}`,
        statementUrl: `https://voicescape.app/api/aer1/receipts/${receipt.id}/anchor-statement?topic=0.0.10977494&sequence=7`,
      },
      { store: deps.store, fetchImpl },
    );
    expect(result.ok).toBe(true);
    // Regression: the townhall mirrorBaseUrl() has no /api/v1 suffix,
    // so the path must be added at the call site. Without it the
    // mirror 404s, mirrorGetJson returns null, and the anchor reports
    // "mirror-unreachable" — the live Dec 10 failure (6 attempts).
    expect(seenUrls).toEqual([
      "https://mainnet.mirrornode.hedera.com/api/v1/topics/0.0.10977494/messages/7",
    ]);
  });

  it("refuses an HCS message anchoring a different digest", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const anchorMessage = JSON.stringify({
      v: 1,
      kind: "aer1_anchor",
      receipt_id: receipt.id,
      anchored_digest: "00".repeat(32),
      attested_at: "2026-12-10T14:00:00.000Z",
    });
    const fetchImpl = (async () =>
      ({
        ok: true,
        json: async () => ({
          consensus_timestamp: "1765365600.123456789",
          message: Buffer.from(anchorMessage, "utf8").toString("base64"),
          sequence_number: 7,
        }),
      }) as unknown as Response) as typeof fetch;
    const result = await submitAer1Anchor(
      {
        receiptId: receipt.id,
        topic: "0.0.10977494",
        sequence: 7,
        receiptUrl: `https://voicescape.app/receipts/aer1/${receipt.id}`,
        statementUrl: `https://voicescape.app/api/aer1/receipts/${receipt.id}/anchor-statement?topic=0.0.10977494&sequence=7`,
      },
      { store: deps.store, fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("anchor should have failed");
    expect(result.code).toBe("anchor-mismatch");
  });
});

describe("recordWhiteMagicVerdict", () => {
  const verdictFor = (receipt: { id: string; output_hash: string }) => ({
    verified: true,
    verdict: "PROVISIONAL",
    structural_verdict: "pass",
    id_verdict: "unverified",
    anchor: { present: false, evaluated: false, outcome: "absent" },
    id: receipt.id,
    output_hash: receipt.output_hash,
  });

  it("records a matching verdict alongside the receipt (never inside it)", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const recorded = await recordWhiteMagicVerdict(
      { receiptId: receipt.id, verdict: verdictFor(receipt) },
      { store: deps.store, nowMs: () => NOW + 120_000 },
    );
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw new Error(`record failed: ${recorded.reason}`);
    expect(recorded.whiteMagic).toEqual({
      verified: true,
      verdict: "PROVISIONAL",
      structuralVerdict: "pass",
      idVerdict: "unverified",
      anchorOutcome: "absent",
      ranAt: new Date(NOW + 120_000).toISOString(),
    });
    const attachments = await getAer1Attachments(receipt.id, { store: deps.store });
    expect(attachments.whiteMagic?.verdict).toBe("PROVISIONAL");
    // The receipt itself is untouched.
    const stored = await getAer1Receipt(receipt.id, { store: deps.store });
    expect(JSON.stringify(stored)).not.toContain("PROVISIONAL");
  });

  it("refuses a verdict for a different receipt", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const other = { ...verdictFor(receipt), id: "99999999-8888-7777-6666-555555555555" };
    const recorded = await recordWhiteMagicVerdict(
      { receiptId: receipt.id, verdict: other },
      { store: deps.store },
    );
    expect(recorded.ok).toBe(false);
    if (recorded.ok) throw new Error("record should have failed");
    expect(recorded.code).toBe("verdict-mismatch");
  });

  it("refuses a verdict missing its verdict fields", async () => {
    const { result: minted, deps } = await mintOnce();
    const receipt = minted.receipt;
    const recorded = await recordWhiteMagicVerdict(
      { receiptId: receipt.id, verdict: { id: receipt.id, output_hash: receipt.output_hash } },
      { store: deps.store },
    );
    expect(recorded.ok).toBe(false);
    if (recorded.ok) throw new Error("record should have failed");
    expect(recorded.code).toBe("verdict-mismatch");
  });
});
