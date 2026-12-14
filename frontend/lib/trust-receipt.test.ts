import { describe, expect, it } from "vitest";
import { buildTrustBlock, validateTrustBlock, normalizedError, byoReceipt } from "./trust-receipt";

const base = { attempted: 10, settled: 7, failed: 1, refunded: 1, policyRefused: 1, serviceDown: 0, otherError: 0, uncounted: 2, distinctPayers: 5, repeatPayers: 1 };

describe("trust guards Dec14", () => {
  it("denominators coverage repeat-payer", () => {
    const b = buildTrustBlock(base);
    expect(b.formulaVersion).toBe("trust-v1");
    expect(b.coverageDenominator).toBe(12);
    expect(b.repeatPayerShare).toBeCloseTo(0.2);
    expect(validateTrustBlock(b)).toBe(true);
  });
  it("zero denominator safe, partition enforced", () => {
    expect(buildTrustBlock({ ...base, attempted: 0, settled: 0, failed: 0, refunded: 0, policyRefused: 0, uncounted: 0, distinctPayers: 0, repeatPayers: 0 }).successRate).toBe(0);
    expect(() => buildTrustBlock({ ...base, settled: 8 })).toThrow();
  });
  it("policy vs down retry shapes differ", () => {
    expect(normalizedError("policy_refused", "X").retry).toBe("never");
    expect(normalizedError("service_down", "kv")).toMatchObject({ retry: "later", httpStatus: 503 });
  });
  it("BYO unverified zero fee no trust; forwarded needs proof", () => {
    const r = byoReceipt({ payer: "a", payee: "b", amount: "1", currency: "USDC", rail: "x402-base", settlementChannel: "external-unverified", sessionId: "s", externalRefHash: null, disclaimerVersion: "d1", proofStatus: "SETTLED", reasonCode: null, appealStatus: "NONE", expiresAt: null });
    expect(r).toMatchObject({ platformFeeBps: 0, trustWeight: "none" });
    expect(() => byoReceipt({ ...r, settlementChannel: "forwarded" })).toThrow();
  });
});
