import { describe, expect, it } from "vitest";
import { isX402SettlementProven } from "./x402-core";

describe("isX402SettlementProven", () => {
  it("requires receipt success AND a settle tx id", () => {
    expect(isX402SettlementProven({ success: true, transaction: "0.0.1@1.1" }, "0.0.1@1.1")).toBe(true);
    // HTTP 200 with no receipt proves nothing.
    expect(isX402SettlementProven(null, null)).toBe(false);
    expect(isX402SettlementProven(null, "0.0.1@1.1")).toBe(false);
    // Success without a tx id is unverifiable.
    expect(isX402SettlementProven({ success: true }, null)).toBe(false);
    expect(isX402SettlementProven({ success: true }, "")).toBe(false);
    // A tx id from a failed settlement is not proof of payment.
    expect(isX402SettlementProven({ success: false, transaction: "0.0.1@1.1" }, "0.0.1@1.1")).toBe(false);
    expect(isX402SettlementProven({}, "0.0.1@1.1")).toBe(false);
  });
});
