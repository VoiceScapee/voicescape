/**
 * Receipt-sign message tests — the seller signs the receipt's output
 * hash after minting, in their own browser, with their own key.
 */
import { describe, expect, it } from "vitest";
import {
  buildReceiptSignMessage,
  parseReceiptSignMessage,
  validateReceiptSignMessage,
} from "./aer1-receipt-sign-message";

const FIELDS = {
  receiptId: "11111111-2222-3333-4444-555555555555",
  outputHash: "sha256:" + "ab".repeat(32),
  signerUsername: "bacon-the-dino",
  nonce: 1,
  issuedAt: "2026-12-10T14:00:00.000Z",
  expiresAt: "2026-12-10T14:15:00.000Z",
  uri: "https://voicescape.app",
};
const NOW = Date.parse("2026-12-10T14:05:00.000Z");

describe("buildReceiptSignMessage / parseReceiptSignMessage", () => {
  it("round-trips exactly", () => {
    const msg = buildReceiptSignMessage(FIELDS);
    expect(parseReceiptSignMessage(msg)).toEqual(FIELDS);
  });

  it("rejects a message for a different app", () => {
    const msg = buildReceiptSignMessage(FIELDS).replace("App: Voicescape", "App: Other");
    expect(parseReceiptSignMessage(msg)).not.toBeNull(); // shape parses
    expect(validateReceiptSignMessage(msg, { nowMs: NOW, expectedOrigin: FIELDS.uri }).ok).toBe(false);
  });

  it("rejects a truncated message", () => {
    expect(parseReceiptSignMessage("Voicescape wants you to sign this receipt:\n")).toBeNull();
  });
});

describe("validateReceiptSignMessage", () => {
  it("accepts a fresh message for the right origin", () => {
    const msg = buildReceiptSignMessage(FIELDS);
    const v = validateReceiptSignMessage(msg, { nowMs: NOW, expectedOrigin: "https://voicescape.app" });
    expect(v.ok).toBe(true);
    expect(v.fields?.receiptId).toBe(FIELDS.receiptId);
  });

  it("rejects a message for another site (origin binding)", () => {
    const msg = buildReceiptSignMessage({ ...FIELDS, uri: "https://evil.example" });
    const v = validateReceiptSignMessage(msg, { nowMs: NOW, expectedOrigin: "https://voicescape.app" });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("rejects an expired message", () => {
    const msg = buildReceiptSignMessage(FIELDS);
    const v = validateReceiptSignMessage(msg, {
      nowMs: Date.parse("2026-12-10T14:16:00.000Z"),
      expectedOrigin: FIELDS.uri,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/expired/);
  });

  it("rejects a message issued in the future", () => {
    const msg = buildReceiptSignMessage(FIELDS);
    const v = validateReceiptSignMessage(msg, {
      nowMs: Date.parse("2026-12-10T13:00:00.000Z"),
      expectedOrigin: FIELDS.uri,
    });
    expect(v.ok).toBe(false);
  });

  it("rejects a bad receipt id / output hash / signer", () => {
    const badId = validateReceiptSignMessage(buildReceiptSignMessage({ ...FIELDS, receiptId: "not-a-uuid" }), {
      nowMs: NOW,
      expectedOrigin: FIELDS.uri,
    });
    expect(badId.ok).toBe(false);
    const badHash = validateReceiptSignMessage(buildReceiptSignMessage({ ...FIELDS, outputHash: "sha256:zz" }), {
      nowMs: NOW,
      expectedOrigin: FIELDS.uri,
    });
    expect(badHash.ok).toBe(false);
    const badSigner = validateReceiptSignMessage(
      buildReceiptSignMessage({ ...FIELDS, signerUsername: "Bad Name!" }),
      { nowMs: NOW, expectedOrigin: FIELDS.uri },
    );
    expect(badSigner.ok).toBe(false);
  });

  it("rejects a nonce below 1", () => {
    const msg = buildReceiptSignMessage({ ...FIELDS, nonce: 0 });
    expect(validateReceiptSignMessage(msg, { nowMs: NOW, expectedOrigin: FIELDS.uri }).ok).toBe(false);
  });
});
