import { describe, it, expect } from "vitest";
import { parseSettlementRef, validateByoSettlement, distinctInference, BYO_RAILS } from "./byo-validation";

const ref = `evm:8453:0x${"a".repeat(64)}:3`;
const observed = { chainId: 8453, token: BYO_RAILS[8453].token, from: "0xBuyer", to: "0xSeller",
  amountAtomic: "10000000", success: true, confirmations: 20, source: "rpc" as const };
const base = { settlementRef: ref, expectedPayee: "0xseller", expectedAmountAtomic: "10000000", observed };

describe("BYO settlement validation", () => {
  it("canonical ref parses; junk and unknown chain rejected", () => {
    expect(parseSettlementRef(ref)?.replayKey).toContain(":3");
    expect(parseSettlementRef("0xabc")).toBeNull();
    expect(parseSettlementRef(`evm:999:0x${"a".repeat(64)}:0`)).toBeNull();
  });
  it("RPC exact match = verified full trust", () => {
    expect(validateByoSettlement(base)).toMatchObject({ status: "verified", trustWeight: "full" });
  });
  it("indexer-only provisional, self-asserted unverified, both zero trust", () => {
    expect(validateByoSettlement({ ...base, observed: { ...observed, source: "indexer" } }))
      .toMatchObject({ status: "provisional", trustWeight: "none" });
    expect(validateByoSettlement({ ...base, observed: { ...observed, source: "self-asserted" } }))
      .toMatchObject({ status: "unverified", trustWeight: "none" });
  });
  it("wrong token/payee/amount/finality/replay invalid", () => {
    for (const o of [{ ...observed, token: "0xdead" }, { ...observed, to: "0xOther" },
      { ...observed, amountAtomic: "1" }, { ...observed, confirmations: 1 }, { ...observed, success: false }])
      expect(validateByoSettlement({ ...base, observed: o }).trustWeight).toBe("none");
    const key = parseSettlementRef(ref)!.replayKey;
    expect(validateByoSettlement({ ...base, usedReplayKeys: new Set([key]) }).status).toBe("invalid");
  });
});

describe("distinct inference", () => {
  it("47 settled zero repeat alone does NOT prove 47 distinct", () => {
    const r = distinctInference({ settled: 47, repeatPayers: 0 });
    expect(r.distinctPayers).toBeNull(); expect(r.bounds).toEqual([1, 47]);
  });
  it("participant refs derive distinct; attested same-set subtracts exclusions", () => {
    expect(distinctInference({ settled: 3, repeatPayers: 1, participantRefs: ["a", "b", "a"] }).distinctPayers).toBe(2);
    expect(distinctInference({ settled: 47, repeatPayers: 0, sameSetAttested: true, excludedHouseCanary: 5 }).distinctPayers).toBe(42);
  });
});
