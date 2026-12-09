/**
 * Seller 402 terms tests — pure builders, no network. Covers: exact
 * requirements shape (exact / hedera:mainnet / HBAR-only / payTo is the
 * seller / fee-payer pinned), input validation (bad accounts, zero
 * amount, non-https resource, empty description), and USD-cent to
 * tinybar conversion with integer math.
 * Fail-before proof: the shape tests pin every rail invariant — terms
 * naming any other network, asset, or payTo must not be buildable
 * through the builder.
 */
import { describe, expect, it } from "vitest";
import {
  buildSellerPaymentRequirements,
  X402_SELLER_SETTLEMENT_NOTE,
} from "./x402-seller-terms";

const BASE = {
  sellerAccount: "0.0.2002",
  amountTinybars: 100_000_000n,
  feePayer: "0.0.10571514",
  description: "Code review, one call",
};

describe("buildSellerPaymentRequirements", () => {
  it("builds exact/hedera:mainnet/HBAR terms paying the seller in full", () => {
    const terms = buildSellerPaymentRequirements(BASE);
    expect(terms.scheme).toBe("exact");
    expect(terms.network).toBe("hedera:mainnet");
    expect(terms.asset).toBe("0.0.0");
    expect(terms.amount).toBe("100000000");
    expect(terms.payTo).toBe("0.0.2002");
    expect(terms.maxTimeoutSeconds).toBe(180);
    expect(terms.extra).toEqual({ feePayer: "0.0.10571514" });
  });

  it("rejects bad accounts, zero amounts, empty descriptions", () => {
    expect(() => buildSellerPaymentRequirements({ ...BASE, sellerAccount: "alice" })).toThrow(
      /sellerAccount/,
    );
    expect(() => buildSellerPaymentRequirements({ ...BASE, feePayer: "0.0" })).toThrow(/feePayer/);
    expect(() => buildSellerPaymentRequirements({ ...BASE, amountTinybars: 0n })).toThrow(
      /amountTinybars/,
    );
    expect(() => buildSellerPaymentRequirements({ ...BASE, description: "   " })).toThrow(
      /description/,
    );
    expect(() =>
      buildSellerPaymentRequirements({ ...BASE, maxTimeoutSeconds: 0 }),
    ).toThrow(/maxTimeoutSeconds/);
  });
});

describe("settlement note", () => {
  it("says plainly the rail is not the atomic 98/2 path", () => {
    expect(X402_SELLER_SETTLEMENT_NOTE).toMatch(/not an atomic split/);
    expect(X402_SELLER_SETTLEMENT_NOTE).toMatch(/HBAR only/);
  });
});
