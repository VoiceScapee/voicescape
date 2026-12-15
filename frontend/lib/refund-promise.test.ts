/**
 * Seller refund-promise primitives (shared browser/server).
 * Pins: draft validation bounds, canonical document determinism +
 * no-custody wording, digest = sha256 of exact bytes, UI status
 * honesty (none/expired/mismatch/malformed never read as live), and
 * the page schema preserving a valid declaration while dropping a
 * malformed one. The server evaluator's pinning rules are covered in
 * lib/server/x402-refund-promise.test.ts.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  buildRefundPromiseDocument,
  buildRefundPromiseSignMessage,
  parseDeclaredRefundPromise,
  refundPromiseDigest,
  refundPromiseUiStatus,
  refundPromiseValidUntilIso,
  validateRefundPromiseDraft,
  type DeclaredRefundPromise,
} from "./refund-promise";
import { isValidPage, normalizeBlockForRender } from "./schema";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const DRAFT = {
  terms: "If the call fails after payment, message me with your receipt for a full refund.",
  windowDays: 14,
  validUntil: "2027-03-15",
};
const PROMISE: DeclaredRefundPromise = {
  url: "https://gateway.pinata.cloud/ipfs/bafytest",
  digest: `sha256:${"a".repeat(64)}`,
  valid_until: "2027-03-15T23:59:59.000Z",
  signer_account: "0.0.2002",
  signed_at: "2026-12-15T12:00:00.000Z",
  signature: "b".repeat(128),
};

describe("validateRefundPromiseDraft", () => {
  it("accepts a plain draft", () => {
    expect(validateRefundPromiseDraft(DRAFT, NOW)).toBeNull();
  });
  it("rejects short terms, bad window, past and far-future dates", () => {
    expect(validateRefundPromiseDraft({ ...DRAFT, terms: "refund maybe" }, NOW)).toMatch(/terms/);
    expect(validateRefundPromiseDraft({ ...DRAFT, windowDays: 0 }, NOW)).toMatch(/window/);
    expect(validateRefundPromiseDraft({ ...DRAFT, windowDays: 91 }, NOW)).toMatch(/window/);
    expect(validateRefundPromiseDraft({ ...DRAFT, validUntil: "2026-12-01" }, NOW)).toMatch(/past/);
    expect(validateRefundPromiseDraft({ ...DRAFT, validUntil: "2028-06-01" }, NOW)).toMatch(/year/);
    expect(validateRefundPromiseDraft({ ...DRAFT, validUntil: "nope" }, NOW)).toMatch(/date/);
  });
});

describe("buildRefundPromiseDocument + digest", () => {
  it("is deterministic and states the no-custody shape", () => {
    const a = buildRefundPromiseDocument({
      serviceName: "Code Review",
      sellerAccount: "0.0.2002",
      draft: DRAFT,
    });
    const b = buildRefundPromiseDocument({
      serviceName: "Code Review",
      sellerAccount: "0.0.2002",
      draft: DRAFT,
    });
    expect(a).toBe(b);
    expect(a).toContain("Seller (payTo): 0.0.2002");
    expect(a).toContain("new transfer from the seller's");
    expect(a).toContain("not a reversal");
    expect(a).toContain("Voicescape does not hold the money");
    expect(a).toContain("Valid until: 2027-03-15T23:59:59.000Z");
  });
  it("digest is sha256 of the exact document bytes", async () => {
    const doc = buildRefundPromiseDocument({
      serviceName: "Code Review",
      sellerAccount: "0.0.2002",
      draft: DRAFT,
    });
    const expected = `sha256:${createHash("sha256").update(doc, "utf8").digest("hex")}`;
    expect(await refundPromiseDigest(doc)).toBe(expected);
  });
  it("valid-until date input normalizes to end of day UTC", () => {
    expect(refundPromiseValidUntilIso("2027-03-15")).toBe("2027-03-15T23:59:59.000Z");
  });
});

describe("sign message + parse", () => {
  it("binds every field", () => {
    const msg = buildRefundPromiseSignMessage(PROMISE);
    for (const v of [PROMISE.url, PROMISE.digest, PROMISE.valid_until, "0.0.2002", PROMISE.signed_at]) {
      expect(msg).toContain(v);
    }
  });
  it("parses a valid declaration, rejects http and bad signature", () => {
    expect(parseDeclaredRefundPromise(PROMISE)).toEqual(PROMISE);
    expect(parseDeclaredRefundPromise({ ...PROMISE, url: "http://x.example/p" })).toBeNull();
    expect(parseDeclaredRefundPromise({ ...PROMISE, signature: "zz" })).toBeNull();
  });
});

describe("refundPromiseUiStatus", () => {
  it("none / live / expired / mismatch / malformed read honestly", () => {
    expect(refundPromiseUiStatus(undefined, "0.0.2002", NOW).status).toBe("none");
    expect(refundPromiseUiStatus(PROMISE, "0.0.2002", NOW).status).toBe("live");
    expect(refundPromiseUiStatus(PROMISE, "0.0.9999", NOW).status).toBe("signer-mismatch");
    expect(
      refundPromiseUiStatus(PROMISE, "0.0.2002", Date.parse("2027-04-01T00:00:00Z")).status,
    ).toBe("expired");
    expect(refundPromiseUiStatus({ url: "x" }, "0.0.2002", NOW).status).toBe("malformed");
  });
});

describe("page schema", () => {
  const page = (refundPromise: unknown) => ({
    version: 1,
    username: "seller",
    theme: { background: "#000", foreground: "#fff", accent: "#f0f", fontFamily: "system-ui" },
    blocks: [
      {
        type: "services",
        items: [
          {
            name: "Code Review",
            description: "",
            priceUsdCents: 500,
            endpoint: "https://seller.example.com/review",
            ...(refundPromise !== undefined ? { refundPromise } : {}),
          },
        ],
      },
    ],
  });
  it("valid declaration publishes; malformed is refused at publish", () => {
    expect(isValidPage(page(PROMISE))).toBe(true);
    expect(isValidPage(page(undefined))).toBe(true);
    expect(isValidPage(page({ url: "https://x.example" }))).toBe(false);
  });
  it("render normalizer preserves valid, drops malformed", () => {
    const good = normalizeBlockForRender(page(PROMISE).blocks[0]) as {
      items: { refundPromise?: DeclaredRefundPromise }[];
    };
    expect(good.items[0].refundPromise).toEqual(PROMISE);
    const bad = normalizeBlockForRender(page({ url: "x" }).blocks[0]) as {
      items: { refundPromise?: unknown }[];
    };
    expect(bad.items[0].refundPromise).toBeUndefined();
  });
});
