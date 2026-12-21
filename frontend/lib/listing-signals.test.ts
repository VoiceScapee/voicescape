import { describe, expect, it } from "vitest";
import { funnelLabel, fundedLabel, unknownListingSignals } from "./listing-signals";
describe("listing signals", () => {
  it("unknown prints unknown, never zero", () => {
    const s = unknownListingSignals();
    expect(funnelLabel(s.funnel)).toMatch(/unknown/);
    expect(fundedLabel(s.funded)).toBe("Funded: unknown — not checked");
  });
  it("declared never wears checked badge", () => {
    expect(fundedLabel({ status: "declared", asOf: "2026-12-21" })).toMatch(/declared, not checked/);
    expect(fundedLabel({ status: "checked", asOf: "2026-12-21" })).toMatch(/checked as of/);
  });
});
