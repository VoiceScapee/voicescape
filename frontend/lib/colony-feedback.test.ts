import { describe, expect, it } from "vitest";
import { buildReceiptSheet, FORWARD_EXAMPLE, unreachableHold, newcomerSurface, fixedListing } from "./colony-feedback";

describe("colony-feedback", () => {
  it("distinct/repeat/canary/duplicate/failure-hold", () => {
    const s = buildReceiptSheet([
      { attemptId:"1", participantRef:"A", listingRef:"L", inputHash:"x", status:"rejected", reasonCode:"INPUT_MALFORMED" },
      { attemptId:"2", participantRef:"A", listingRef:"L", inputHash:"y", status:"accepted", source:"hosted", amount:10 },
      { attemptId:"2", participantRef:"A", listingRef:"L", inputHash:"y", status:"accepted" },
      { attemptId:"2", participantRef:"A", listingRef:"L", inputHash:"z", status:"accepted" },
      { attemptId:"3", participantRef:"A", listingRef:"L", inputHash:"w", status:"accepted", source:"page-discovered-external", settlementRef:`evm:8453:0x${"a".repeat(64)}:0`, amount:10 },
      { attemptId:"4", participantRef:"C", listingRef:"L", inputHash:"c", status:"accepted", isCanary:true },
      { attemptId:"5", participantRef:"B", listingRef:"L", inputHash:"b", status:"failed", reasonCode:"FAIL_DEPENDENCY_UNAVAILABLE" },
      { attemptId:"6", participantRef:"B", listingRef:"L", inputHash:"b2", status:"accepted", source:"self-sourced", amount:10 },
    ]);
    expect(s.totals).toMatchObject({ settled:3, distinctPayers:2, repeatPayers:1, canary:1, duplicates:1, failedHold:1, forwardDue:0.2 });
    expect(s.rejected.map(r=>r.reasonCode)).toContain("ATTEMPT_ID_PAYLOAD_MISMATCH");
    expect(s.rows[1].class).toBe("distinct"); // malformed did not consume
    expect(s.note).toMatch(/never proves distinct/);
  });
  it("external without settlement id rejected", () => {
    const s = buildReceiptSheet([{ attemptId:"1", participantRef:"A", listingRef:"L", inputHash:"x", status:"accepted", source:"page-discovered-external", amount:10 }]);
    expect(s.rows[0].reasonCode).toBe("INPUT_SETTLEMENT_REF_MISSING");
  });
  it("BYO replay rejected and unverified labelled zero trust", () => {
    const ref = `evm:8453:0x${"b".repeat(64)}:1`;
    const s = buildReceiptSheet([
      { attemptId:"1", participantRef:"A", listingRef:"L", inputHash:"x", status:"accepted", source:"page-discovered-external", settlementRef:ref, amount:10 },
      { attemptId:"2", participantRef:"B", listingRef:"L", inputHash:"y", status:"accepted", source:"page-discovered-external", settlementRef:ref, amount:10 },
    ]);
    expect(s.rows[0]).toMatchObject({ byoStatus:"unverified", byoTrustWeight:"none" });
    expect(s.rows[1]).toMatchObject({ status:"rejected", reasonCode:"INPUT_SETTLEMENT_REF_INVALID", byoStatus:"invalid" });
  });
  it("example/hold/newcomer/listing", () => {
    expect(FORWARD_EXAMPLE.map(e=>e.forwardDue)).toEqual([0,0.2,0]);
    expect(unreachableHold("2026-12-15").inventResult).toBe(false);
    expect(newcomerSurface({username:"noor",posts:1,followers:0}).requiresFollowers).toBe(false);
    expect(fixedListing({listingRef:"L1",price:10,currency:"USDC",rail:"base",termsHash:"h"}).custody).toBe("none");
  });
});
import { AFTERNOON_SCOPE, forwardState, offPageResolver, declaredWindowState, EARNINGS_WORDING } from "./colony-feedback";
describe("afternoon scope",()=>{
  it("honor/resolver/window",()=>{
    expect(AFTERNOON_SCOPE).toHaveLength(6);
    expect(forwardState({source:"hosted"})).toBe("not-applicable");
    expect(forwardState({source:"page-discovered-external",forwarded:false})).toBe("honor-unforwarded");
    expect(offPageResolver("0.0.123@1797000000.123456789").checked).toBe(true);
    expect(offPageResolver("junk")).toMatchObject({checked:false,reason:"UNCHECKED"});
    expect(declaredWindowState({supersededBy:"r2",declaredUntil:"2027-01-10T00:00:00Z"},"2027-01-05T00:00:00Z"))
      .toMatchObject({label:"superseded",readable:true,eraseNow:false});
    expect(EARNINGS_WORDING).toMatch(/not spendable income/);
  });
});
