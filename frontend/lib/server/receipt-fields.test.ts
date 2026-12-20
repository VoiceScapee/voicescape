import { describe, it, expect } from "vitest";
import { judgeExpiry, conflictFields, observedButNotAdmissible, verdictRecord, aggregationKey, cumulativeCap, attemptEpochRecord, escalationRecord, judgeStatementVisibility } from "./receipt-fields";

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
      .toMatchObject({ state: "landed_but_failed", keyFreedBy: "landed_but_failed", keyBlocked: false, charges: 3 });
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
  it("key reuse after terminal attempt increments epoch (void and landed_but_failed)", () => {
    expect(attemptEpochRecord({ priorEpoch: 1, priorAttemptState: "void", priorKeyFreedBy: "authorization_expired_unused" }))
      .toMatchObject({ keyReusedAfterTerminal: true, attemptEpoch: 2, priorAttemptState: "void" });
    expect(attemptEpochRecord({ priorEpoch: 2, priorAttemptState: "landed_but_failed", priorKeyFreedBy: "landed_but_failed" }))
      .toMatchObject({ keyReusedAfterTerminal: true, attemptEpoch: 3, priorKeyFreedBy: "landed_but_failed" });
    expect(attemptEpochRecord({ priorEpoch: 1, priorAttemptState: "settling", priorKeyFreedBy: "none" }))
      .toMatchObject({ keyReusedAfterTerminal: false, attemptEpoch: 1 });
  });
  it("statement readable while task working is premature closure, never admissible", () => {
    // Maxim's pause case: runTask resolved, handle.complete not yet called,
    // resources/read already returns completed, tasks/get still working.
    expect(judgeStatementVisibility({ taskState: "working", statementState: "completed", statementReadable: true, terminalRecorded: false }))
      .toMatchObject({ verdict: "premature_closure", admissible: false, closure: false, taskState: "working", observedButNotAdmissible: true });
    expect(judgeStatementVisibility({ taskState: "working", statementState: "not_executed", statementReadable: true, terminalRecorded: false }))
      .toMatchObject({ verdict: "premature_closure", admissible: false, closure: false });
    expect(judgeStatementVisibility({ taskState: "working", statementState: "completed", statementReadable: false, terminalRecorded: false }))
      .toMatchObject({ verdict: "pending", statementVisibility: "hidden_until_terminal_recorded", closure: false });
  });
  it("statement admissible only at recorded terminal state, version-bound", () => {
    expect(judgeStatementVisibility({ taskState: "completed", statementState: "completed", statementReadable: true, terminalRecorded: true, taskStateVersion: 3, statementStateVersion: 3 }))
      .toMatchObject({ verdict: "admissible", admissible: true, closure: true });
    expect(judgeStatementVisibility({ taskState: "completed", statementState: "completed", statementReadable: true, terminalRecorded: false }))
      .toMatchObject({ verdict: "premature_closure", admissible: false, closure: false });
    expect(judgeStatementVisibility({ taskState: "completed", statementState: "completed", statementReadable: true, terminalRecorded: true, taskStateVersion: 4, statementStateVersion: 3 }))
      .toMatchObject({ verdict: "unresolved_state_mismatch", admissible: false, closure: false });
    expect(judgeStatementVisibility({ taskState: "completed", statementState: "not_executed", statementReadable: true, terminalRecorded: true }))
      .toMatchObject({ verdict: "unresolved_state_mismatch", admissible: false });
  });
  it("escalation never releases or upgrades unknown", () => {
    expect(escalationRecord({ reservedAt: end, escalateAt: "2027-01-10T01:00:00.000Z", now: "2027-01-10T02:00:00.000Z" }))
      .toMatchObject({ state: "unknown", escalation: "human_review", onEscalation: "state_stays_unknown", autoReleased: false });
    expect(escalationRecord({ reservedAt: end, escalateAt: "2027-01-10T01:00:00.000Z", now: end }))
      .toMatchObject({ escalation: "none", autoReleased: false });
  });
});
