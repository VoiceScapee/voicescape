/**
 * x402 refund-promise tests — no network. The signature verifier is the
 * real verifyHederaMessageSignature against an in-test Ed25519 keypair
 * (raw public key hex, exactly as the mirror node reports it), so the
 * seller-signed checks are proven against production crypto, not a stub
 * that always says yes.
 *
 * Covers the #4731 gaps: digest pinned in the pin, binding to the payTo
 * account, seller-signed before payment, explicit absence (status none,
 * no url/digest keys), valid_until evaluated at 402 time and carried
 * into the receipt pin, and directory re-check as optional freshness
 * that never gates settlement.
 */
import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { verifyHederaMessageSignature } from "./townhall/auth";
import {
  acceptCarriedRefundPromise,
  buildRefundPromiseSignMessage,
  checkRefundPromiseFreshness,
  evaluateRefundPromise,
  extractCarriedRefundPromise,
  parsePinnedRefundPromise,
  refundPromiseExtension,
  refundPromiseReceiptHeaderValue,
  resolveRefundPromisePin,
  REFUND_PROMISE_EXTENSION_KEY,
  type DeclaredRefundPromise,
  type RefundPromiseSignatureVerifier,
} from "./x402-refund-promise";

const PAY_TO = "0.0.2002";
const AMOUNT = "100000000";
const T0 = Date.parse("2027-01-01T00:00:00.000Z"); // 402 issuance
const DIGEST = `sha256:${"a".repeat(64)}`;

function edKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const rawPub = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");
  return { privateKey, rawPub };
}

const seller = edKeypair();
const stranger = edKeypair();
const KEYS: Record<string, string> = { [PAY_TO]: seller.rawPub, "0.0.9999": stranger.rawPub };

/** Mirror-key verifier, same shape the route supplies. */
const verifySignature: RefundPromiseSignatureVerifier = async ({ message, signature, signerAccount }) => {
  const keyHex = KEYS[signerAccount];
  if (!keyHex) return false;
  return verifyHederaMessageSignature({ message, signatureHex: signature, keyHex, keyType: "ED25519" });
};

function declared(overrides: Partial<DeclaredRefundPromise> = {}, key = seller.privateKey): DeclaredRefundPromise {
  const fields = {
    url: "https://seller.example.com/refunds",
    digest: DIGEST,
    valid_until: new Date(T0 + 30 * 24 * 3600_000).toISOString(),
    signer_account: PAY_TO,
    signed_at: new Date(T0 - 3600_000).toISOString(),
    ...overrides,
  };
  const message = buildRefundPromiseSignMessage(fields);
  const prefixed = `\u0019Hedera Signed Message:\n${message.length}${message}`;
  const signature = Buffer.from(nodeSign(null, Buffer.from(prefixed, "utf8"), key)).toString("hex");
  return { ...fields, signature, ...(overrides.signature ? { signature: overrides.signature } : {}) };
}

function evaluate(declaredRaw: unknown, evaluatedAtMs = T0) {
  return evaluateRefundPromise({
    declared: declaredRaw,
    payTo: PAY_TO,
    amountTinybars: AMOUNT,
    evaluatedAtMs,
    verifySignature,
  });
}

describe("evaluateRefundPromise", () => {
  it("pins url+digest+valid_until for a seller-signed promise bound to payTo", async () => {
    const pin = await evaluate(declared());
    expect(pin.status).toBe("promised");
    if (pin.status !== "promised") return;
    expect(pin.digest).toBe(DIGEST);
    expect(pin.url).toBe("https://seller.example.com/refunds");
    expect(pin.pay_to).toBe(PAY_TO);
    expect(pin.signer_account).toBe(PAY_TO);
    expect(pin.evaluated_at).toBe(new Date(T0).toISOString());
    expect(pin.valid_until).toBe(new Date(T0 + 30 * 24 * 3600_000).toISOString());
    // Receipt header carries the same pin, digest included.
    expect(JSON.parse(refundPromiseReceiptHeaderValue(pin))).toEqual(pin);
    expect(refundPromiseExtension(pin)).toEqual({ info: pin });
  });

  it("explicit absence: no declaration reads none with NO url/digest keys", async () => {
    for (const raw of [null, undefined]) {
      const pin = await evaluate(raw);
      expect(pin.status).toBe("none");
      if (pin.status !== "none") return;
      expect(pin.reason).toBe("not-declared");
      expect("url" in pin).toBe(false);
      expect("digest" in pin).toBe(false);
      expect(JSON.parse(refundPromiseReceiptHeaderValue(pin))).not.toHaveProperty("digest");
    }
  });

  it("a promise signed by an account other than payTo reads as none", async () => {
    // Stranger's signature is cryptographically valid — for the stranger.
    const pin = await evaluate(declared({ signer_account: "0.0.9999" }, stranger.privateKey));
    expect(pin).toMatchObject({ status: "none", reason: "signer-not-payto" });
  });

  it("a tampered digest fails signature verification (digest is bound)", async () => {
    const pin = await evaluate(declared({ digest: `sha256:${"b".repeat(64)}`, signature: declared().signature }));
    expect(pin).toMatchObject({ status: "none", reason: "signature-unverified" });
  });

  it("signed after the 402 reads as none — no backdating into the receipt", async () => {
    const pin = await evaluate(declared({ signed_at: new Date(T0 + 60_000).toISOString() }));
    expect(pin).toMatchObject({ status: "none", reason: "signed-after-evaluation" });
  });

  it("valid_until is judged at 402 time: expired then = none, live then = promised", async () => {
    const short = declared({ valid_until: new Date(T0 + 60_000).toISOString() });
    expect(await evaluate(short, T0)).toMatchObject({ status: "promised" });
    expect(await evaluate(short, T0 + 61_000)).toMatchObject({
      status: "none",
      reason: "expired-at-evaluation",
    });
  });

  it("malformed declarations read as none, never throw", async () => {
    for (const raw of [
      {},
      { ...declared(), url: "http://seller.example.com/refunds" },
      { ...declared(), digest: "sha256:nothex" },
      { ...declared(), signature: "abcd" },
      "a string",
    ]) {
      expect(await evaluate(raw)).toMatchObject({ status: "none", reason: "malformed" });
    }
  });

  it("a verifier outage degrades to explicit none, never throws/blocks", async () => {
    const pin = await evaluateRefundPromise({
      declared: declared(),
      payTo: PAY_TO,
      amountTinybars: AMOUNT,
      evaluatedAtMs: T0,
      verifySignature: async () => {
        throw new Error("mirror down");
      },
    });
    expect(pin).toMatchObject({ status: "none", reason: "signature-unverified" });
  });
});

describe("carried pin (402 -> receipt)", () => {
  it("carries the 402-time evaluation even if valid_until passes during payment", async () => {
    const pin = await evaluate(declared({ valid_until: new Date(T0 + 60_000).toISOString() }), T0);
    expect(pin.status).toBe("promised");
    // Paid retry 120s later: promise has since expired, directory now
    // declares nothing — the carried pin still stands for this payment.
    const resolved = await resolveRefundPromisePin({
      declared: null,
      carried: pin,
      payTo: PAY_TO,
      amountTinybars: AMOUNT,
      nowMs: T0 + 120_000,
      maxAgeMs: 180_000,
      verifySignature,
    });
    expect(resolved).toEqual(pin);
  });

  it("rejects a stale carried pin and re-evaluates fresh", async () => {
    const pin = await evaluate(declared(), T0);
    const resolved = await resolveRefundPromisePin({
      declared: null,
      carried: pin,
      payTo: PAY_TO,
      amountTinybars: AMOUNT,
      nowMs: T0 + 3600_000, // an hour later — outside the payment window
      maxAgeMs: 180_000,
      verifySignature,
    });
    expect(resolved).toMatchObject({ status: "none", reason: "not-declared" });
  });

  it("rejects carried pins bound to another payTo or amount", async () => {
    const pin = await evaluate(declared(), T0);
    for (const patch of [{ payTo: "0.0.7777" }, { amountTinybars: "5" }]) {
      const accepted = await acceptCarriedRefundPromise({
        carried: pin,
        payTo: PAY_TO,
        amountTinybars: AMOUNT,
        nowMs: T0 + 1000,
        maxAgeMs: 180_000,
        verifySignature,
        ...patch,
      });
      expect(accepted).toBeNull();
    }
  });

  it("a carried explicit-none pin is kept (buyer saw absence at 402 time)", async () => {
    const pin = await evaluate(null, T0);
    const resolved = await resolveRefundPromisePin({
      declared: declared(), // seller added a promise after the 402
      carried: pin,
      payTo: PAY_TO,
      amountTinybars: AMOUNT,
      nowMs: T0 + 30_000,
      maxAgeMs: 180_000,
      verifySignature,
    });
    expect(resolved).toEqual(pin);
  });

  it("extracts the carried pin from a payment header extension echo", async () => {
    const pin = await evaluate(declared(), T0);
    const header = Buffer.from(
      JSON.stringify({ extensions: { [REFUND_PROMISE_EXTENSION_KEY]: { info: pin } } }),
    ).toString("base64");
    expect(extractCarriedRefundPromise(header)).toEqual(pin);
    expect(extractCarriedRefundPromise("not-base64-json")).toBeNull();
    expect(extractCarriedRefundPromise(null)).toBeNull();
  });

  it("a none pin smuggling a digest is rejected as contradictory", () => {
    expect(
      parsePinnedRefundPromise({
        status: "none",
        reason: "not-declared",
        pay_to: PAY_TO,
        evaluated_at: new Date(T0).toISOString(),
        amount_tinybars: AMOUNT,
        digest: DIGEST,
      }),
    ).toBeNull();
  });
});

describe("directory freshness (optional, never a settlement dependency)", () => {
  it("reports current/changed/removed without gating anything", async () => {
    const pin = await evaluate(declared(), T0);
    expect(checkRefundPromiseFreshness(pin, declared())).toEqual({
      freshness: "current",
      settlementDependency: false,
    });
    expect(checkRefundPromiseFreshness(pin, declared({ digest: `sha256:${"c".repeat(64)}` }))).toEqual({
      freshness: "changed",
      settlementDependency: false,
    });
    expect(checkRefundPromiseFreshness(pin, null)).toEqual({
      freshness: "removed",
      settlementDependency: false,
    });
    const none = await evaluate(null, T0);
    expect(checkRefundPromiseFreshness(none, declared()).freshness).toBe("not-applicable");
  });
});
