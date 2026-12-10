/**
 * AER-1 canonical JSON tests (draft-zambo-aer1-26 §3.1 / §7.1).
 *
 * Every expected value below was computed with Python's
 * json.dumps(ensure_ascii=True, sort_keys=True, separators=(",", ":"))
 * + hashlib.sha256 — the reference implementation of §7.1. If this
 * test's serializer ever diverges from Python's, the digests in real
 * receipts diverge from every other verifier's, so the cross-check is
 * the point, not the ceremony.
 */
import { describe, expect, it } from "vitest";
import {
  base64Canonical,
  canonicalJson,
  compareCodePoints,
  escapeJsonString,
  sha256Digest,
  sha256Hex,
} from "./aer1-canonical";

describe("escapeJsonString (§7.1 = Python json.dumps ensure_ascii=True)", () => {
  it.each([
    ['a"b', '"a\\"b"'],
    ["a\\b", '"a\\\\b"'],
    ["tab\there", '"tab\\there"'],
    ["nl\nhere", '"nl\\nhere"'],
    ["del\x7f", '"del\\u007f"'],
    ["é", '"\\u00e9"'],
    ["𝄞", '"\\ud834\\udd1e"'],
    ["\u0001\u001f", '"\\u0001\\u001f"'],
    ["plain", '"plain"'],
    ["", '""'],
  ])("%s escapes as %s", (input, expected) => {
    expect(escapeJsonString(input)).toBe(expected);
  });
});

describe("compareCodePoints", () => {
  it("orders by code point, not UTF-16 code unit (astral after BMP)", () => {
    // Python sorted(): ['a', '\ue000', '𐀀']. UTF-16 sort would put
    // '𐀀' (lead surrogate 0xD800) before '\ue000'.
    expect(["𐀀", "\ue000", "a"].sort(compareCodePoints)).toEqual(["a", "\ue000", "𐀀"]);
  });
  it("is a total order", () => {
    expect(compareCodePoints("a", "a")).toBe(0);
    expect(compareCodePoints("a", "b")).toBeLessThan(0);
    expect(compareCodePoints("b", "a")).toBeGreaterThan(0);
  });
});

describe("canonicalJson", () => {
  it("matches Python's canonical form for the receipt payload shape", () => {
    const payload = {
      payment: {
        amountTinybars: "20704761",
        asset: "HBAR",
        method: "x402",
        network: "hedera:mainnet",
        payee: "0.0.10860063",
        payer: "0.0.10857765",
        settlementTx: "0.0.10857765@1765365600.000000000",
      },
      inputs: {
        buyerWallet: "0.0.10857765",
        listingId: "bacon-badge",
        priceUsdCents: 1,
        sellerUsername: "bacon-the-dino",
      },
      outputs: {
        awardVerifiedAgainst:
          "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10857765@1765365600.000000000",
        badgeAwarded: true,
        badgeId: "bacon-badge",
        buyerPage: "danny",
        purchaseEvent: { timestamp: "1765365600.000000000", tx: "0.0.10857765@1765365600.000000000" },
      },
    };
    expect(canonicalJson(payload)).toBe(
      '{"inputs":{"buyerWallet":"0.0.10857765","listingId":"bacon-badge","priceUsdCents":1,"sellerUsername":"bacon-the-dino"},"outputs":{"awardVerifiedAgainst":"https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10857765@1765365600.000000000","badgeAwarded":true,"badgeId":"bacon-badge","buyerPage":"danny","purchaseEvent":{"timestamp":"1765365600.000000000","tx":"0.0.10857765@1765365600.000000000"}},"payment":{"amountTinybars":"20704761","asset":"HBAR","method":"x402","network":"hedera:mainnet","payee":"0.0.10860063","payer":"0.0.10857765","settlementTx":"0.0.10857765@1765365600.000000000"}}',
    );
    expect(sha256Hex(canonicalJson(payload))).toBe(
      "3c216b24461d071aaa009e6bdd89bfba521c5e0b19bbc3c2dc701c7d9b1d66c4",
    );
    expect(base64Canonical(Buffer.from(canonicalJson(payload), "utf8"))).toBe(
      "eyJpbnB1dHMiOnsiYnV5ZXJXYWxsZXQiOiIwLjAuMTA4NTc3NjUiLCJsaXN0aW5nSWQiOiJiYWNvbi1iYWRnZSIsInByaWNlVXNkQ2VudHMiOjEsInNlbGxlclVzZXJuYW1lIjoiYmFjb24tdGhlLWRpbm8ifSwib3V0cHV0cyI6eyJhd2FyZFZlcmlmaWVkQWdhaW5zdCI6Imh0dHBzOi8vbWFpbm5ldC5taXJyb3Jub2RlLmhlZGVyYS5jb20vYXBpL3YxL3RyYW5zYWN0aW9ucy8wLjAuMTA4NTc3NjVAMTc2NTM2NTYwMC4wMDAwMDAwMDAiLCJiYWRnZUF3YXJkZWQiOnRydWUsImJhZGdlSWQiOiJiYWNvbi1iYWRnZSIsImJ1eWVyUGFnZSI6ImRhbm55IiwicHVyY2hhc2VFdmVudCI6eyJ0aW1lc3RhbXAiOiIxNzY1MzY1NjAwLjAwMDAwMDAwMCIsInR4IjoiMC4wLjEwODU3NzY1QDE3NjUzNjU2MDAuMDAwMDAwMDAwIn19LCJwYXltZW50Ijp7ImFtb3VudFRpbnliYXJzIjoiMjA3MDQ3NjEiLCJhc3NldCI6IkhCQVIiLCJtZXRob2QiOiJ4NDAyIiwibmV0d29yayI6ImhlZGVyYTptYWlubmV0IiwicGF5ZWUiOiIwLjAuMTA4NjAwNjMiLCJwYXllciI6IjAuMC4xMDg1Nzc2NSIsInNldHRsZW1lbnRUeCI6IjAuMC4xMDg1Nzc2NUAxNzY1MzY1NjAwLjAwMDAwMDAwMCJ9fQ==",
    );
  });

  it("hashes the inputs object to the Python reference digest", () => {
    const inputs = {
      buyerWallet: "0.0.10857765",
      listingId: "bacon-badge",
      priceUsdCents: 1,
      sellerUsername: "bacon-the-dino",
    };
    expect(sha256Digest(canonicalJson(inputs))).toBe(
      "sha256:c51fddd07d7285944b75eae4969a4a717eed4f7c0a379c1725a1962e7ffbce4c",
    );
  });

  it("sorts keys at every level, not just the top", () => {
    expect(canonicalJson({ z: { b: 1, a: 2 }, a: 3 })).toBe('{"a":3,"z":{"a":2,"b":1}}');
  });

  it("serializes arrays in order, booleans and null literally", () => {
    expect(canonicalJson({ a: [true, null, "x"] })).toBe('{"a":[true,null,"x"]}');
  });

  it("refuses floats, non-finite numbers and undefined", () => {
    expect(() => canonicalJson(1.5)).toThrow();
    expect(() => canonicalJson(Number.NaN)).toThrow();
    expect(() => canonicalJson({ a: undefined as unknown as string })).toThrow();
  });
});
