import { describe, it, expect } from "vitest";
import { judgeExpiry, conflictFields, observedButNotAdmissible, verdictRecord, aggregationKey, cumulativeCap } from "./receipt-fields";

const end = "2027-01-10T00:10:00.000Z";
describe("receipt-fields", () => {
  it("phase one: consensus inside window stays settling/blocked, key not freed", () => {
    expect(judgeExpiry({ consensusTimeAtCheck: "2027-01-10T00:05:00.000Z", validBefore: end }))
      .toMatchObject({ state: "settling", keyBlocked: true, keyFreedBy: "none", expiryJudgedAgainst: "consensus_time" });
  });
  it("phase two needs coverage past window end; early absence is unknown", () => {
    expect(judgeExpiry({ consensusTimeAtCheck: "2027-01-10T00:11:00.000Z", validBefore: end, lookupCoveredThrough: "2027-01-10T00:09:00.000Z" }))
      .toMatchObject({ state: "unknown", keyBlocked: true, keyFreedBy: "none" });
    expect(judgeExpiry({ consensusTimeAtCheck: "2027-01-10T00:11:00.000Z", validBefore: end, lookupCoveredThrough: "2027-01-10T00:11:00.000Z" }))
      .toMatchObject({ state: "void", keyBlocked: false, keyFreedBy: "authorization_expired_unused", freshChallengeRequires: "new_idempotency_key" });
  });
  it("landed branch: settled vs landed_but_failed with real charges", () => {
    expect(judgeExpiry({ consensusTimeAtCheck: end, validBefore: end, landed: "success" }))
      .toMatchObject({ state: "settled", keyFreedBy: "settlement_lookup_closed" });
    expect(judgeExpiry({ consensusTimeAtCheck: end, validBefore: end, landed: "failed", charges: 3 }))
      .toMatchObject({ state: "landed_but_failed", charges: 3 });
  });
  it("conflictFields in declaration order; observed-but-not-admissible split", () => {
    expect(conflictFields({ a: 1, b: 2, c: 3 }, { a: 1, b: 9, c: 8 }, ["c", "b", "a"])).toEqual(["c", "b"]);
    expect(observedButNotAdmissible([{ id: "A" }, { id: "B" }], (r) => r.id === "A"))
      .toEqual({ admissible: [{ id: "A" }], observedButNotAdmissible: ["B"] });
  });
  it("could_not_evaluate is not a refusal; same-identity retry only", () => {
    expect(verdictRecord("could_not_evaluate", "rpc_unreachable"))
      .toMatchObject({ countsAsRefusal: false, retryLicence: "same_identity", inDenominator: true });
    expect(verdictRecord("deny", "over_cap")).toMatchObject({ countsAsRefusal: true, retryLicence: "none" });
  });
  it("aggregation key + cumulative cap catches splitting", () => {
    expect(aggregationKey({ principal: "p", canonicalPayee: "v", purpose: "data", windowStart: "2027-01-10" })).toBe("p|v|data|2027-01-10");
    expect(cumulativeCap({ cap: 100, consumedBefore: 90, amount: 15 })).toMatchObject({ consumedAfter: 105, withinCap: false });
  });
});
