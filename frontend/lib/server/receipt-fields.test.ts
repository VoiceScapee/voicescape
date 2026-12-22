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
    // Negative/zero/NaN amounts never lower consumed or pass the cap.
    for (const amount of [-10, 0, Number.NaN, Number.POSITIVE_INFINITY])
      expect(cumulativeCap({ cap: 100, consumedBefore: 90, amount }))
        .toMatchObject({ consumedAfter: 90, valid: false, withinCap: false });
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

import { judgeCheckAnswer, judgeEffectsClaim, argsBindingRecord, judgeAuthorizationGrade } from "./receipt-fields";
describe("Dec 20 peer pins", () => {
  it("short coverage is not_settled still-can-land; absent coverage is failed row; past deadline never landed", () => {
    const b = { validityEnd: "2026-12-20T12:00:00Z", everChecked: true, lastCheckSeq: 2, answeredFromCheckSeq: 1, startedCheckSeq: 2, lastCheckedAt: "2026-12-20T12:05:00Z" };
    expect(judgeCheckAnswer({ ...b, lookupCoveredThrough: "2026-12-20T11:59:00Z" }))
      .toMatchObject({ state: "not_settled", coverageGrade: "short_of_deadline", failedRow: false, keyReleases: false });
    expect(judgeCheckAnswer({ ...b, lookupCoveredThrough: null }))
      .toMatchObject({ state: "unreadable", coverageGrade: "absent", failedRow: true, keyReleases: false });
    expect(judgeCheckAnswer({ ...b, lookupCoveredThrough: "1970-01-01T00:00:00.000Z" }).failedRow).toBe(true);
    expect(judgeCheckAnswer({ ...b, lookupCoveredThrough: "2026-12-20T12:00:00Z" }))
      .toMatchObject({ state: "not_settled", coverageGrade: "past_deadline", keyReleases: true });
    expect(judgeCheckAnswer({ ...b, everChecked: false }).state).toBe("never_checked");
    expect(judgeCheckAnswer({ ...b, candidateCheckedAt: "2026-12-20T12:01:00Z" }).lastCheckedAt).toBe("2026-12-20T12:05:00Z");
  });
  it("effects basis grades; no statement is unattested, never not_executed", () => {
    expect(judgeEffectsClaim({ callSucceeded: true, statementPresent: false, effectsBasis: "unrecorded" }).grade).toBe("unattested");
    expect(judgeEffectsClaim({ callSucceeded: true, statementPresent: true, effectsBasis: "declared_readonly" }).grade).toBe("asserted_no_effects");
    expect(judgeEffectsClaim({ callSucceeded: true, statementPresent: true, effectsBasis: "ledger_observed" }).grade).toBe("proven_no_effects");
  });
  it("args unbound labelled, call not failed, path not value", () => {
    const r = argsBindingRecord({ nonIjsonPath: "$.amount" });
    expect(r).toMatchObject({ binding: "not_established", argsUnbound: "non_ijson_number", argsUnboundPath: "$.amount", failCall: false });
  });
  it("pinned lookup is pass_with_note, never clean pass", () => {
    expect(judgeAuthorizationGrade({ basis: "pinned_lookup_assertion" }).grade).toBe("pass_with_note");
    expect(judgeAuthorizationGrade({ basis: "anchored" }).grade).toBe("pass");
    expect(judgeAuthorizationGrade({ basis: "lookup_unavailable" }).grade).toBe("unknown");
    expect(judgeAuthorizationGrade({ basis: "not_authorized_at_signing" }).grade).toBe("fail");
  });
});

import { refusalRecord, mandateBundleRecord } from "./receipt-fields";
describe("Dec 20 refusal + mandate pins", () => {
  it("refusal: versioned vocab, retry rule, fields never values, fresh offer is new attempt", () => {
    expect(refusalRecord({ code: "invalid_payment_header", reason: "invalid_x402_version", fieldNames: ["x402Version"], notChargedProven: true }))
      .toMatchObject({ retryRule: "upgrade_client_new_attempt", valuesEchoed: false, freshOffer: "new_attempt_only", reInvoiceForRefused: false, inDenominator: true });
    expect(refusalRecord({ code: "invalid_payment_header", reason: "not_base64" }).retryRule).toBe("never_retry_same_bytes");
    expect(refusalRecord({ code: "invalid_payment_header", reason: "seller_invented" }))
      .toMatchObject({ reason: null, reasonGrade: "unknown", retryRule: "none_until_classified" });
    expect(refusalRecord({ code: "x", reason: "resource_mismatch" }).plainLabel).not.toContain("not charged");
  });
  it("mandate bundle: absence unknown, join needs settlement ref + seller-declared terms", () => {
    expect(mandateBundleRecord({}).authorizationGrade).toBe("unknown");
    expect(mandateBundleRecord({ settlementReference: "0.0.1@1", termsHash: "abc", termsHashSource: "agent_computed" }))
      .toMatchObject({ joinKey: null, joinGrade: "unknown", termsHashGrade: "unknown" });
    const ok = mandateBundleRecord({ mandateDigest: "m", signedBy: "principal", shownSummaryHash: "s", criteriaHash: "c",
      summaryMatchesCriteria: true, termsHash: "abc", termsHashSource: "seller_signed_declaration",
      settlementReference: "0.0.1@1", substitutionClasses: ["route_b"], substitutionUsed: "route_b", remedyOwner: "seller", decidedOn: ["receipt"] });
    expect(ok).toMatchObject({ authorizationGrade: "proven", joinKey: "0.0.1@1|abc", substitution: "within_mandate" });
    expect(mandateBundleRecord({ substitutionClasses: [], substitutionUsed: "other" }).substitution).toBe("unauthorized");
    expect(mandateBundleRecord({ summaryMatchesCriteria: false }).bindingMismatch).toBe(true);
  });
});

import { judgeCoverageValue, judgeVisibleUnknown, checksSummary, complianceRecord, ledgerResolvedRecord, outcomeRefRecord, gradeSummary } from "./receipt-fields";
describe("Dec 20 evening pins", () => {
  it("wrong-type coverage fails uncoerced; visible unknown needs sentence+timestamp", () => {
    expect(judgeCoverageValue("0")).toMatchObject({ grade: "unreadable", failedRow: true, coerced: false });
    expect(judgeCoverageValue(0).grade).toBe("unreadable");
    expect(judgeVisibleUnknown({ sentence: "Not landed yet" }).failure).toBe("sentence_without_timestamp");
    expect(judgeVisibleUnknown({ sentence: "Not landed yet", checkedThrough: "2026-12-20T12:00:00Z" }).shown).toBe(true);
    expect(judgeVisibleUnknown({ spinnerExpired: true }).failure).toBe("spinner_expired");
  });
  it("unassessed counted; compliance unknown stays; ledger named", () => {
    expect(checksSummary([{name:"a",verdict:"pass"},{name:"b",verdict:"unassessed"}]).counts).toEqual({pass:1,fail:0,unassessed:1});
    expect(complianceRecord({checkedAt:"t",windowExpired:true,moneyMovedElsewhere:true}).state).toBe("unknown");
    expect(ledgerResolvedRecord({settlementReference:"x"}).depth).toBe("presented");
    expect(ledgerResolvedRecord({ledger:"hedera-mirror",settlementReference:"x",payeeMatches:true,amountMatches:true,mandateHashMatches:true,consensusTime:"t"}).depth).toBe("ledger_resolved");
  });
  it("outcome_ref record-only default; pass_with_note separate", () => {
    expect(outcomeRefRecord({providerDid:"d",receiptHash:"h",rulesVersion:"1",recordType:"outcome",decidedAt:"t",remedyOwner:"seller",binding:"advisory"}).remedyAuthority).toBe("can_only_record");
    expect(gradeSummary(["pass","pass_with_note","pass_with_note"])).toMatchObject({cleanPassTotal:1,counts:{pass:1,pass_with_note:2,fail:0,unknown:0}});
  });
});

import { STATUS_VOCAB, verdictGradeRecord, readVerdictGrade } from "./receipt-fields";
describe("status vocab pin", () => {
  it("vocab printed beside verdict; pass_with_note never clean pass", () => {
    expect(STATUS_VOCAB).toBe("voicescape-verdict-2026-12");
    expect(verdictGradeRecord("pass_with_note")).toMatchObject({ status: "pass_with_note", status_vocab: STATUS_VOCAB, countsAsCleanPass: false });
    expect(verdictGradeRecord("invented_status")).toMatchObject({ status: "unknown", countsAsCleanPass: false, plainLabel: "We couldn't check this result." });
    expect(gradeSummary(["pass", "pass_with_note"]).status_vocab).toBe(STATUS_VOCAB);
  });
  it("old reader stops at unknown, never maps non-fail to pass", () => {
    expect(readVerdictGrade({ status: "pass_with_note", status_vocab: STATUS_VOCAB })).toMatchObject({ grade: "pass_with_note", stop: false, countsAsPass: false });
    expect(readVerdictGrade({ status: "pass", status_vocab: "voicescape-verdict-2099-01" })).toMatchObject({ grade: "unknown", stop: true, countsAsPass: false });
    expect(readVerdictGrade({ status: "new_status", status_vocab: STATUS_VOCAB })).toMatchObject({ grade: "unknown", stop: true, countsAsPass: false });
    expect(readVerdictGrade({ status: "pass" })).toMatchObject({ grade: "unknown", stop: true, countsAsPass: false });
    expect(readVerdictGrade({ status: "pass", status_vocab: STATUS_VOCAB, knownVocabs: ["voicescape-verdict-2025-01"] }).grade).toBe("unknown");
  });
});

import { judgeCompromiseWindow, judgeOutcomeRef, outcomeSummary } from "./receipt-fields";
describe("Eshaan compromise + TruceHQ outcome rows", () => {
  const base = { compromisedAt: "2026-12-15T00:00:00Z", revokedAt: "2026-12-17T00:00:00Z", revocationRef: "hcs:rev1",
    compromisedClockSource: "hedera_consensus", revokedClockSource: "hedera_consensus", actionClockSource: "hedera_consensus",
    compromisedAssertedBy: "anchored" as const };
  it("before T stands, T-R contested, after R unauthorized", () => {
    expect(judgeCompromiseWindow({ ...base, actionAt: "2026-12-14T00:00:00Z" }).verdict).toBe("stands");
    expect(judgeCompromiseWindow({ ...base, actionAt: "2026-12-16T00:00:00Z" }).verdict).toBe("contested");
    expect(judgeCompromiseWindow({ ...base, actionAt: "2026-12-18T00:00:00Z" }).verdict).toBe("unauthorized");
  });
  it("unknown T never stands; beneficiary-asserted T not proven; R never proves T", () => {
    expect(judgeCompromiseWindow({ ...base, compromisedAt: null, actionAt: "2026-12-14T00:00:00Z" }).verdict).toBe("contested_unknown");
    expect(judgeCompromiseWindow({ ...base, compromisedAssertedBy: "beneficiary", actionAt: "2026-12-16T00:00:00Z" }))
      .toMatchObject({ compromiseGrade: "asserted_not_proven", revocationProven: true });
    expect(judgeCompromiseWindow({ ...base, revocationRef: null, actionAt: "2026-12-18T00:00:00Z" }).revocationProven).toBe(false);
  });
  it("outcome: binding wrong-type unreadable, authority unknown stops, decided_at required", () => {
    expect(judgeOutcomeRef({ binding: "false", remedyAuthority: "can_only_record", decidedAt: "2026-12-20T00:00:00Z" }))
      .toMatchObject({ grade: "unreadable", failedRow: true, coerced: false, countsAsBinding: false });
    expect(judgeOutcomeRef({ remedyAuthority: "can_only_record", decidedAt: "2026-12-20T00:00:00Z" }).grade).toBe("unreadable");
    expect(judgeOutcomeRef({ binding: false, remedyAuthority: "can_do_anything", decidedAt: "2026-12-20T00:00:00Z" }))
      .toMatchObject({ grade: "unknown", remedyAuthority: "unknown", countsAsBinding: false });
    expect(judgeOutcomeRef({ binding: false, decidedAt: "2026-12-20T00:00:00Z" }).grade).toBe("unknown");
    expect(judgeOutcomeRef({ binding: false, remedyAuthority: "can_only_record" }).grade).toBe("unreadable");
    expect(judgeOutcomeRef({ binding: false, remedyAuthority: "can_only_record", decidedAt: "2026-12-20T00:00:00Z" }))
      .toMatchObject({ grade: "readable", countsAsBinding: false, plainLabel: "This provider can only record. It cannot move your money." });
    expect(outcomeSummary([{binding:true},{binding:false,compliance:"ignored"},{binding:"false"}]))
      .toMatchObject({ bindingTotal: 1, denominator: 3, counts: { binding: 1, advisoryIgnored: 1, advisoryComplied: 0, unknown: 1 } });
  });
});

import { judgeCompromiseSource, judgeNarrowingSequence, judgeIdentityConsumption } from "./receipt-fields";
describe("Dec 20 late-night pins", () => {
  it("compromise source: ledger anchors report, never launders T; unknown/missing asserter contested", () => {
    const led = judgeCompromiseSource({ compromisedAt: "2026-12-15T00:00:00Z", reportedAt: "2026-12-18T00:00:00Z",
      compromisedAtSource: "ledger", assertedBy: "payer", evidenceRef: "hcs:1", clockSource: "hedera_consensus" });
    expect(led).toMatchObject({ grade: "asserted_not_proven", compromisedAtProven: false, reportExistedBy: "2026-12-18T00:00:00Z" });
    expect(judgeCompromiseSource({ compromisedAtSource: "ledger", evidenceRef: "hcs:1", clockSource: "hedera_consensus",
      compromisedAt: "2026-12-15T00:00:00Z", evidenceEstablishesCompromisedAt: true }).grade).toBe("proven");
    expect(judgeCompromiseSource({}).grade).toBe("contested_unknown");
    expect(judgeCompromiseSource({ compromisedAtSource: "invented" }).grade).toBe("contested_unknown");
    expect(judgeCompromiseSource({ compromisedAtSource: "self_report" }).grade).toBe("contested");
    expect(judgeCompromiseSource({ compromisedAtSource: "provider_log", observedAt: "2026-12-16T00:00:00Z" }).grade).toBe("asserted_not_proven");
  });
  it("narrowing sequence grades by order; missing time unknown; clock grade printed", () => {
    const b = { dispatchAt: "2026-12-20T12:00:00Z", callCompletedAt: "2026-12-20T12:05:00Z", chainHead: "v7", clockSource: "gateway" };
    expect(judgeNarrowingSequence({ ...b, narrowingSeenAt: "2026-12-20T11:59:00Z" }).verdict).toBe("violation");
    expect(judgeNarrowingSequence({ ...b, narrowingSeenAt: "2026-12-20T12:02:00Z" }))
      .toMatchObject({ verdict: "contested_in_flight", clockGrade: "asserted" });
    expect(judgeNarrowingSequence({ ...b, narrowingSeenAt: "2026-12-20T12:06:00Z" }).verdict).toBe("binds_later_calls");
    expect(judgeNarrowingSequence({ dispatchAt: b.dispatchAt }).verdict).toBe("unknown");
    expect(judgeNarrowingSequence({ dispatchAt: b.dispatchAt, narrowingSeenAt: "2026-12-20T12:02:00Z" }).verdict).toBe("unknown");
  });
  it("identity consumption per rail; fee unknown never zero; decoy never closes original", () => {
    expect(judgeIdentityConsumption({ rail: "hedera", paymentIdentityType: "hedera_transaction_id",
      identityConsumed: true, feeCharged: 12345, terminalEvidence: true }))
      .toMatchObject({ identity_consumed: true, fee_charged: 12345, same_identity_retry: "prohibited" });
    expect(judgeIdentityConsumption({ rail: "base", paymentIdentityType: "eip3009_nonce",
      identityConsumed: false, withinValidityWindow: true }))
      .toMatchObject({ identity_consumed: false, fee_charged: "unknown", same_identity_retry: "allowed", freesApproval: false });
    expect(judgeIdentityConsumption({ rail: "hedera", paymentIdentityType: "hedera_transaction_id",
      savedIdentity: "a", foundIdentity: "b", identityConsumed: true }))
      .toMatchObject({ decoyOnly: true, closesOriginal: false, licensesRepay: false });
    expect(judgeIdentityConsumption({ rail: "x", paymentIdentityType: "nonce", identityConsumed: "false" }).identity_consumed).toBe("unknown");
  });
});

import { judgeInconsistentRecord, skillOutcomeRecord, judgeFixtureCase } from "./receipt-fields";
describe("Dec 21 morning pins", () => {
  it("inconsistent_record verdict; stale not_checked; missing bound unknown; clock grade inherited", () => {
    const b = { field: "status", claimedValue: "active", derivedValue: "revoked",
      statusReadAt: "2026-12-20T11:59:00Z", decidedAt: "2026-12-20T12:00:00Z", maxAgeSeconds: 300 };
    expect(judgeInconsistentRecord(b)).toMatchObject({ verdict: "inconsistent_record", forged: false, contested: false,
      plainLabel: "This record contradicts the times it claims." });
    expect(judgeInconsistentRecord({ ...b, decidedAtClockGrade: "anchored", clockSource: "hedera_consensus" }).plainLabel)
      .toBe("This record contradicts its own times.");
    expect(judgeInconsistentRecord({ ...b, statusReadAt: "2026-12-20T11:00:00Z" }).verdict).toBe("not_checked");
    expect(judgeInconsistentRecord({ ...b, maxAgeSeconds: null }).verdict).toBe("unknown");
    expect(judgeInconsistentRecord({ ...b, maxAgeSeconds: "300" }).verdict).toBe("unknown");
    expect(judgeInconsistentRecord({ ...b, derivedValue: "active" }).verdict).toBe("consistent");
  });
  it("empty outcomes unknown unless wrapped; attempts separate; extension denominator named", () => {
    expect(skillOutcomeRecord({ skillOutcomes: [] }).reading).toBe("unknown");
    expect(skillOutcomeRecord({ skillOutcomes: [], wrapped: true }).reading).toBe("none");
    expect(skillOutcomeRecord({ skillOutcomes: ["ok"], distinctWorkApplications: 1, attempts: 2, mode: "extension" }))
      .toMatchObject({ applications: 1, attempts: 2, retryIsNewApplication: false, denominator: "clients_who_asked_only" });
  });
  it("ojusave expectations pinned; unobserved unknown; denied fields separate", () => {
    expect(judgeFixtureCase({ caseKind: "race", subject: "reference", observed: true, observedTransfers: 1 }).verdict).toBe("pass");
    expect(judgeFixtureCase({ caseKind: "race", subject: "negative_control", observed: true, observedTransfers: 2, exitCode: 1 }).verdict).toBe("pass");
    expect(judgeFixtureCase({ caseKind: "race", subject: "ours" })).toMatchObject({ verdict: "unknown", partial: true });
    expect(judgeFixtureCase({ caseKind: "authorization", observed: true, authorizationPassed: true }).verdict).toBe("pass");
    expect(judgeFixtureCase({ caseKind: "denied_read", observed: true, enforcementLayer: "gateway" }).deniedRead)
      .toMatchObject({ enforcement_layer: "gateway", lookup_count: "unknown" });
  });
  it("compromised_at later than reported_at rejects on own times", () => {
    expect(judgeCompromiseSource({ compromisedAt: "2026-12-19T00:00:00Z", reportedAt: "2026-12-18T00:00:00Z",
      compromisedAtSource: "ledger", evidenceRef: "hcs:1", clockSource: "hedera_consensus" }))
      .toMatchObject({ grade: "inconsistent_record", rejected: true, compromisedAtProven: false });
  });
});

import { judgeTerminalEvent, judgeOutcomeKey, judgeApprovalConsumption, judgeStatusCause } from "./receipt-fields";
describe("Dec 21 second-wave pins", () => {
  it("terminal basis: signed failed without proven absence unknown, token held", () => {
    const w = { settlementWindowEnd: "2026-12-20T12:00:00Z", boundReference: "m1" };
    expect(judgeTerminalEvent({ claimedState: "authorized", boundReference: "m1" }).state).toBe("authorized");
    expect(judgeTerminalEvent({ claimedState: "failed", basis: "psp_refusal", ...w }))
      .toMatchObject({ state: "not_settled", releasesToken: true });
    expect(judgeTerminalEvent({ claimedState: "failed", basis: "settlement_lookup",
      lookupCoveredThrough: "2026-12-20T13:00:00Z", settlementFound: false, ...w }).state).toBe("not_settled");
    expect(judgeTerminalEvent({ claimedState: "failed", basis: "settlement_lookup",
      lookupCoveredThrough: "2026-12-20T11:00:00Z", settlementFound: false, ...w }))
      .toMatchObject({ state: "unknown", releasesToken: false });
    expect(judgeTerminalEvent({ claimedState: "failed", ...w }).state).toBe("unknown");
    expect(judgeTerminalEvent({ claimedState: "failed", basis: "invented", ...w }).basis).toBeNull();
  });
  it("key conflict never silent; non-head supersede forks; same outcome noop", () => {
    const b = { existingKey: "k1", existingOutcome: "success", existingId: "r1", incomingKey: "k1" };
    expect(judgeOutcomeKey({ ...b, incomingOutcome: "failure" }))
      .toMatchObject({ verdict: "key_conflict", silentNoop: false, original_report: "r1" });
    expect(judgeOutcomeKey({ ...b, incomingOutcome: "success" }).verdict).toBe("duplicate_noop");
    expect(judgeOutcomeKey({ incomingKey: "k2", supersedesId: "r0", currentHeadId: "r1" }).verdict).toBe("fork");
    expect(judgeOutcomeKey({ incomingKey: "k2", supersedesId: "r1", currentHeadId: "r1" }).verdict).toBe("supersedes_head");
  });
  it("approval consumption external; mismatch re-review vs denied terminal", () => {
    expect(judgeApprovalConsumption({ approvalId: "a1", consumptionRecord: "checkpoint",
      consumedBefore: false, digestMatches: true })).toMatchObject({ verdict: "unknown", replayableByResume: true });
    expect(judgeApprovalConsumption({ approvalId: "a1", consumptionRecord: "external",
      consumedBefore: true, digestMatches: true }).verdict).toBe("approval_already_used");
    expect(judgeApprovalConsumption({ approvalId: "a1", consumptionRecord: "external",
      consumedBefore: false, digestMatches: true }).verdict).toBe("approval_valid");
    expect(judgeApprovalConsumption({ approvalId: "a1", digestMatches: false }))
      .toMatchObject({ verdict: "approval_mismatch", terminal: false });
    expect(judgeApprovalConsumption({ approvalId: "a1", humanDenied: true }))
      .toMatchObject({ verdict: "approval_denied", terminal: true });
  });
  it("unknown cause taxonomy; two times separate; retry differs", () => {
    const t = { issuerTime: "2026-12-20T10:00:00Z", readTime: "2026-12-20T12:00:00Z" };
    expect(judgeStatusCause({ cause: "revoked", ...t }))
      .toMatchObject({ blocksAuthorization: true, retryRule: "fresh_mandate_required",
        issuer_time: t.issuerTime, read_time: t.readTime });
    expect(judgeStatusCause({ cause: "unreachable", ...t }).retryRule).toBe("retry_read_never_spend");
    expect(judgeStatusCause({ cause: "expired", ...t }).retryRule).toBe("recheck_with_fresh_list");
    expect(judgeStatusCause({ cause: "wrong_signer", ...t }).retryRule).toBe("binding_alarm_no_spend");
    expect(judgeStatusCause({ cause: "invented" })).toMatchObject({ cause: "unknown", notActive: true });
  });
});

import { judgeGovernanceRows } from "./receipt-fields";
describe("Dec 21 gouda governance pins", () => {
  const full = { verdict: "inconsistent_record", ruleOwner: "voicescape", ruleVersion: "v1",
    sourceVouchedBy: "mirror-node", sourceGrade: "ledger_anchored",
    checkedBy: "blind-reader", recordProducer: "voicescape", blindSecondReader: true,
    remedyOwner: "voicescape", remedyAuthority: "can_only_record" };
  it("four rows named; record-only remedy plain sentence exact", () => {
    const r = judgeGovernanceRows(full);
    expect(r.allNamed).toBe(true);
    expect(r.rows.rule_ownership).toMatchObject({ rule_owner: "voicescape", rule_version: "v1" });
    expect(r.rows.verification_independence.independent).toBe(true);
    expect(r.rows.remediation_authority.plainLabel)
      .toBe("We can prove what happened and record the fix. We cannot make anyone apply it.");
  });
  it("missing/wrong-type prints unknown, listed as findings, never blank", () => {
    const r = judgeGovernanceRows({ verdict: "inconsistent_record", ruleOwner: 42, remedyAuthority: "everything" });
    expect(r.rows.rule_ownership.rule_owner).toBe("unknown");
    expect(r.rows.remediation_authority.authority).toBe("unknown");
    expect(r.unknowns).toContain("rule_ownership");
    expect(r.allNamed).toBe(false);
  });
  it("self-graded check is not independent; missing checker unknown", () => {
    expect(judgeGovernanceRows({ ...full, checkedBy: "voicescape" })
      .rows.verification_independence.independent).toBe(false);
    expect(judgeGovernanceRows({ verdict: "pass" })
      .rows.verification_independence.independent).toBe("unknown");
  });
  it("reliance is separate signed decision; verdict never moves", () => {
    const r = judgeGovernanceRows({ ...full,
      reliance: { decidedBy: "risk-owner", signed: true, recordRef: "rec:1" } });
    expect(r.reliance).toMatchObject({ recorded: true, separateDecision: true, verdictMoved: false });
    expect(r.verdict).toBe("inconsistent_record");
    expect(judgeGovernanceRows({ ...full, reliance: { decidedBy: "risk-owner", recordRef: "rec:1" } })
      .reliance.recorded).toBe(false);
  });
});

import { judgeClaimFunnel, judgeDemandRow } from "./receipt-fields";
describe("Dec 21 Michael funnel + Alba demand pins", () => {
  it("803 prepare calls are attempts incl retries; distinct unknown, no rate claimed", () => {
    const r = judgeClaimFunnel({ preparedAttempts: 803, signed: 36, finished: 36, cameBack: 0 });
    expect(r).toMatchObject({ prepared_attempts: 803,
      prepared_attempts_meaning: "attempts_including_retries",
      distinct_prepared: "unknown", signed: 36, finished: 36, came_back: 0 });
    expect(r.rates.signed_of_distinct).toBe("unknown");
    expect(r.rates.came_back_of_finished).toBe(0);
    expect(r.plainLabel).toMatch(/unknown/);
  });
  it("proven distinct count yields rates; contradictory funnel prints no rate", () => {
    expect(judgeClaimFunnel({ preparedAttempts: 100, distinctPrepared: 80,
      signed: 40, finished: 20, cameBack: 5 }).rates)
      .toMatchObject({ signed_of_distinct: 0.5, finished_of_signed: 0.5, came_back_of_finished: 0.25 });
    const bad = judgeClaimFunnel({ preparedAttempts: 10, distinctPrepared: 20, signed: 1 });
    expect(bad.verdict).toBe("inconsistent_record");
    expect(bad.distinct_prepared).toBe("unknown");
    expect(judgeClaimFunnel({ preparedAttempts: "803" }).prepared_attempts).toBe("unknown");
  });
  it("demand row: four fields + outside evidence qualifies; columns never merge", () => {
    const good = { whoseThing: "a print", sentence: "I want this for my wall",
      byWhen: "2027-01-20T00:00:00Z", payer: "a named person", payerKind: "person",
      outsideFollowing: true, outsideEvidence: "referral:public-post" };
    const r = judgeDemandRow({ asks: [good], settledToSeller: 47 });
    expect(r.demand).toMatchObject({ asks_seen: 1, qualifying_outside_demand: 1 });
    expect(r.settled_to_seller).toBe(47);
    expect(r.columnsMerged).toBe(false);
  });
  it("failed fields named; account payer and unproven outside do not qualify; empty row printed", () => {
    const r = judgeDemandRow({ asks: [{ whoseThing: "x", payer: "acct", payerKind: "account",
      outsideFollowing: true }], settledToSeller: 0 });
    expect(r.demand.qualifying_outside_demand).toBe(0);
    expect(r.demand.rows[0].failed_fields)
      .toEqual(expect.arrayContaining(["their_sentence", "by_when", "who_pays_person", "outside_following"]));
    expect(r.demand.rows[0].outside_following).toBe("unknown");
    const empty = judgeDemandRow({ asks: [] });
    expect(empty.demand.emptyRowPrinted).toBe(true);
    expect(empty.demand.plainLabel).toMatch(/none proven yet/);
  });
});

import { judgeReaderSummary } from "./receipt-fields";
describe("Dec 21 Salah summary stamp + stopped reader pins", () => {
  const stamped = { readerId: "r1", status: "reporting", logPosition: 100,
    logHash: "hash100", readerVersion: "reader/1" };
  it("stamped current summary prints as-of position; log canonical, summary derived", () => {
    const r = judgeReaderSummary({ canonicalLogPosition: 100, canonicalLogHash: "hash100",
      readers: [stamped] });
    expect(r.readers[0]).toMatchObject({ state: "current",
      stamp: { log_position: 100, log_hash: "hash100", reader_version: "reader/1" } });
    expect(r.readers[0].plainLabel).toMatch(/Checked through record 100/);
    expect(r.canonical).toMatchObject({ summaryIsDerived: true, summaryLosesOnDisagreement: true });
    expect(r.coverage).toMatchObject({ reporting: 1, unknown: 0, denominator: 1 });
  });
  it("stopped reader counts unknown in denominator, never drops out", () => {
    const r = judgeReaderSummary({ canonicalLogPosition: 100, canonicalLogHash: "hash100",
      readers: [stamped, { readerId: "r2", status: "stopped", logPosition: 100,
        logHash: "hash100", readerVersion: "reader/1" }] });
    expect(r.readers[1].state).toBe("unknown");
    expect(r.readers[1].countsInDenominator).toBe(true);
    expect(r.coverage).toMatchObject({ reporting: 1, unknown: 1, denominator: 2 });
    expect(r.plainLabel).toMatch(/1 of 2 readers reporting, 1 unknown/);
  });
  it("missing/wrong-type stamp is unknown uncoerced; stale prints old not current", () => {
    const r = judgeReaderSummary({ canonicalLogPosition: 100, canonicalLogHash: "hash100",
      readers: [{ readerId: "r1", status: "reporting", logPosition: "100",
          logHash: "hash100", readerVersion: "reader/1" },
        { readerId: "r2", status: "reporting", logPosition: 90,
          logHash: "hash90", readerVersion: "reader/1" }] });
    expect(r.readers[0]).toMatchObject({ state: "unknown", stamp: "unknown" });
    expect(r.readers[1].state).toBe("stale");
    expect(r.readers[1].plainLabel).toMatch(/old, not current/);
  });
  it("summary ahead of log or hash mismatch: summary loses, inconsistent", () => {
    const r = judgeReaderSummary({ canonicalLogPosition: 100, canonicalLogHash: "hash100",
      readers: [{ ...stamped, logPosition: 101, logHash: "hash101" },
        { ...stamped, readerId: "r2", logHash: "wrong" }] });
    expect(r.readers.map((x) => x.state)).toEqual(["inconsistent_record", "inconsistent_record"]);
    expect(r.coverage.inconsistent).toBe(2);
  });
});

import { judgePreregistration } from "./receipt-fields";
describe("Dec 21 Daniel preregistration pins", () => {
  const good = { claimHash: "abc", currentClaimHash: "abc",
    registeredAt: "2026-12-01T00:00:00Z", dataExistedAt: "2026-12-20T00:00:00Z",
    timestampSource: "ledger", registrantControlsTimestamp: false };
  it("frozen before data, independent timestamp, hash matches: counts, subset only", () => {
    const r = judgePreregistration({ claims: [good] });
    expect(r.claims[0]).toMatchObject({ counts_as_preregistered: true, state: "preregistered" });
    expect(r.coverage).toMatchObject({ committed_subset: 1, claims_seen: 1, population_claim: "never" });
    expect(r.plainLabel).toMatch(/never for everybody/);
  });
  it("registered after data existed, or edited hash: does not count, field named", () => {
    const r = judgePreregistration({ claims: [
      { ...good, registeredAt: "2026-12-21T00:00:00Z" },
      { ...good, currentClaimHash: "edited" }] });
    expect(r.claims[0].failed_fields).toContain("frozen_before_data");
    expect(r.claims[1].failed_fields).toContain("claim_hash_match");
    expect(r.coverage.committed_subset).toBe(0);
  });
  it("self-controlled or self-reported timestamp is self-assertion, not preregistration", () => {
    const r = judgePreregistration({ claims: [
      { ...good, registrantControlsTimestamp: true },
      { ...good, timestampSource: "self_report" }] });
    expect(r.claims.map((x) => x.state)).toEqual(["not_preregistered", "not_preregistered"]);
    expect(r.claims[0].failed_fields).toContain("independent_timestamp");
  });
  it("missing/invented proof is unknown uncoerced, never counted", () => {
    const r = judgePreregistration({ claims: [
      { claimHash: "abc", registeredAt: 123, timestampSource: "invented" }] });
    expect(r.claims[0].state).toBe("unknown");
    expect(r.claims[0].counts_as_preregistered).toBe(false);
    expect(r.claims[0].unknown_fields).toEqual(expect.arrayContaining(
      ["registered_at", "data_existed_at", "independent_timestamp", "claim_hash_match"]));
  });
});

import { judgeOwnershipEvidence, judgeEvidenceBinding, judgeNetworkBinding,
  judgeApprovalReuse, judgeDiscoveryBinding, judgeSettledTimeout } from "./receipt-fields";
describe("Dec 21 GitHub+Steven pins", () => {
  it("ownership checked as of payment; later lookup unverified", () => {
    expect(judgeOwnershipEvidence({ observedSlot: 10, source: "ledger",
      executionSlot: 12, verifiedOwner: "W", payee: "W" }).state).toBe("verified");
    expect(judgeOwnershipEvidence({ observedSlot: 20, source: "ledger",
      executionSlot: 12, verifiedOwner: "W", payee: "W" }).state).toBe("unverified");
    expect(judgeOwnershipEvidence({ observedSlot: "10", source: "ledger",
      executionSlot: 12, verifiedOwner: "W", payee: "W" }).state).toBe("unknown");
  });
  it("bound to different mandate is finding, not bound is unknown", () => {
    expect(judgeEvidenceBinding({ mandateStatus: "active",
      evidenceBinding: "bound_to_different_mandate" }).state).toBe("finding");
    expect(judgeEvidenceBinding({ mandateStatus: "active",
      evidenceBinding: "not_bound" }).state).toBe("unknown");
    expect(judgeEvidenceBinding({ mandateStatus: "active",
      evidenceBinding: "bound" }).state).toBe("pass");
  });
  it("signed for different network refuses, re-sign not edit", () => {
    const r = judgeNetworkBinding({ presentedNetwork: "hedera-mainnet",
      acceptedNetwork: "hedera-mainnet", signedDomainChain: "base" });
    expect(r.state).toBe("signed_for_different_network");
    expect(r.retry).toBe("re_sign");
    expect(r.plainLabel).toMatch(/signed for a different network/);
  });
  it("same-session approval reuse fails, consumption outlives session", () => {
    const r = judgeApprovalReuse({ approvalId: "a1", sessionId: "s1",
      priorConsumption: { approvalId: "a1", sessionId: "s1" } });
    expect(r.state).toBe("already_consumed");
    expect(r.same_session_reuse).toBe(true);
    expect(judgeApprovalReuse({ approvalId: "a2", sessionId: "s1",
      priorConsumption: { approvalId: "a1", sessionId: "s0" } }).state).toBe("pass");
  });
  it("discovered identity must sign and get paid; mismatch never pass", () => {
    expect(judgeDiscoveryBinding({ discoveredIdentity: "agent-a",
      signingIdentity: "agent-a", paidIdentity: "agent-a" }).state).toBe("pass");
    expect(judgeDiscoveryBinding({ discoveredIdentity: "agent-a",
      signingIdentity: "agent-b", paidIdentity: "agent-a" }).state).toBe("identity_mismatch");
    expect(judgeDiscoveryBinding({ discoveredIdentity: "agent-a" }).state).toBe("unknown");
  });
  it("settled then timeout is unknown with stamp, never failed/retry", () => {
    const r = judgeSettledTimeout({ settlementState: "settled",
      taskState: "timed_out", checkedThrough: "2026-12-21T18:00:00Z" });
    expect(r.state).toBe("unknown");
    expect(r.retryLicence).toBe("none");
    expect(r.plainLabel).toMatch(/checked through 2026-12-21/);
  });
});

import { judgeRuleVersionReceipt, judgeEnforcementClaim, judgeInlineCoverage,
  judgeClaimRevision, judgeDerivationSet, judgeMirrorRow } from "./receipt-fields";
describe("Dec 21 LinkedIn4 + derivation pins", () => {
  it("Mahesh: rule version receipt; evaluator unavailable fails closed", () => {
    expect(judgeRuleVersionReceipt({ ruleVersion: "rules/3",
      conditionsEvaluated: ["cap", "payee"], outcome: "pass",
      evaluatorAvailable: true }).state).toBe("pass");
    expect(judgeRuleVersionReceipt({ ruleVersion: "rules/3",
      conditionsEvaluated: ["cap"], outcome: "pass",
      evaluatorAvailable: false }).state).toBe("fail_closed");
    expect(judgeRuleVersionReceipt({ conditionsEvaluated: ["cap"],
      outcome: "pass", evaluatorAvailable: true }).state).toBe("unknown");
  });
  it("Elias: happy path only is paperwork, denial path proves enforcement", () => {
    expect(judgeEnforcementClaim({ happyPathRecorded: true,
      denialPathProven: false, checkInExecutionPath: false,
      scopeExpiryRevocationShown: true }).state).toBe("paperwork_only");
    expect(judgeEnforcementClaim({ happyPathRecorded: true,
      denialPathProven: true, checkInExecutionPath: true,
      scopeExpiryRevocationShown: true }).enforcement_claim_allowed).toBe(true);
    expect(judgeEnforcementClaim({ happyPathRecorded: "yes" }).state).toBe("unknown");
  });
  it("Salah: inline X/Y/Z coverage; inconsistent counts flagged", () => {
    const r = judgeInlineCoverage({ confirmed: 40, checked: 47, unknown: 7 });
    expect(r.inline_coverage).toBe("40 confirmed / 47 checked / 7 unknown");
    expect(judgeInlineCoverage({ confirmed: 40, checked: 47, unknown: 8 }).state)
      .toBe("inconsistent_record");
    expect(judgeInlineCoverage({ confirmed: "40", checked: 47, unknown: 7 }).state)
      .toBe("unknown");
  });
  it("Daniel: retraction labelled update is mislabelled finding", () => {
    expect(judgeClaimRevision({ declaredKind: "update", actualKind: "retraction",
      priorClaimRef: "claim-1", revisedAt: "2026-12-21T18:00:00Z" }).state)
      .toBe("mislabelled_revision");
    expect(judgeClaimRevision({ declaredKind: "correction", actualKind: "correction",
      priorClaimRef: "claim-1", revisedAt: "2026-12-21T18:00:00Z" }).state).toBe("pass");
  });
  it("derivation: grade named version, superseded prints, missing unknown", () => {
    const ds = { id: "deriv", version: "2", manifestDigest: "abc" };
    expect(judgeDerivationSet({ derivationSet: ds, manifestAvailable: true,
      manifestDigestMatches: true }).state).toBe("graded");
    const sup = judgeDerivationSet({ derivationSet: ds, manifestAvailable: true,
      manifestDigestMatches: true, manifestSupersededBeforeDecision: true,
      newerDerivationExists: true });
    expect(sup.state).toBe("graded_superseded");
    expect(sup.original_overwritten).toBe(false);
    const missing = judgeDerivationSet({ derivationSet: ds, manifestAvailable: false });
    expect(missing.state).toBe("unknown_derivation");
    expect(missing.plainLabel).toMatch(/couldn't check which rules/);
  });
  it("Buddy re-scope: string amount never coerced; boundary equality judged", () => {
    expect(cumulativeCap({ cap: 100, consumedBefore: 90,
      amount: "10.00" as unknown as number }))
      .toMatchObject({ consumedAfter: 90, valid: false, withinCap: false });
    expect(cumulativeCap({ cap: 100, consumedBefore: 90, amount: 10 }))
      .toMatchObject({ consumedAfter: 100, valid: true, withinCap: true });
    expect(judgeExpiry({ consensusTimeAtCheck: end, validBefore: end,
      lookupCoveredThrough: end }))
      .toMatchObject({ state: "void", keyFreedBy: "authorization_expired_unused" });
  });
  it("Buddy re-scope: mirror child-only unknown, duplicates count once", () => {
    expect(judgeMirrorRow({ gradedRow: "child", childResult: "SUCCESS",
      duplicateEntries: 0 }).state).toBe("child_only_unknown");
    const settled = judgeMirrorRow({ gradedRow: "parent",
      parentResult: "SUCCESS", duplicateEntries: 2 });
    expect(settled).toMatchObject({ state: "settled", payments_counted: 1 });
    expect(judgeMirrorRow({ gradedRow: "parent", parentResult: "FAILED",
      duplicateEntries: 0 }).state).toBe("landed_but_failed");
    expect(judgeMirrorRow({ gradedRow: "parent", parentResult: "SUCCESS",
      duplicateEntries: "2" }).state).toBe("unknown");
  });
});

import { judgeMissingCheck, judgeBindingApprover, MISSING_CHECK_VOCAB }
  from "./receipt-fields";
describe("Dec 21 GitHub2 pins (AAIF missing_check + registry approver)", () => {
  it("missing_check is closed vocab; free text/wrong type unknown uncoerced", () => {
    expect(MISSING_CHECK_VOCAB).toEqual(["manifest_absent", "manifest_digest",
      "manifest_unreadable", "supersession_unknown",
      "manifest_digest_alg_unsupported"]);
    for (const v of MISSING_CHECK_VOCAB) {
      const r = judgeMissingCheck({ missingCheck: v, gradedVersion: "3" });
      expect(r).toMatchObject({ state: "missing_check", missing_check: v,
        clause_printed: true, reads_as_current: false });
    }
    expect(judgeMissingCheck({ missingCheck: "manifest gone lol",
      gradedVersion: "3" })).toMatchObject({ state: "unknown",
      missing_check: "unknown", reads_as_current: false });
    expect(judgeMissingCheck({ missingCheck: 3, gradedVersion: "3" }).state)
      .toBe("unknown");
  });
  it("superseded-unknown keeps clause, never reads as current", () => {
    const r = judgeMissingCheck({ gradedVersion: "3", superseded: true });
    expect(r).toMatchObject({ state: "superseded_unknown",
      missing_check: "supersession_unknown", clause_printed: true,
      reads_as_current: false });
    expect(r.plainLabel).toMatch(/Do not read this as current/);
    // superseding version named but date not established: still unknown
    expect(judgeMissingCheck({ gradedVersion: "3", superseded: true,
      supersedingVersion: "4" }).state).toBe("superseded_unknown");
    // supersession itself not established: unknown, not current
    expect(judgeMissingCheck({ gradedVersion: "3" }).state)
      .toBe("superseded_unknown");
    expect(judgeMissingCheck({ gradedVersion: "3", superseded: "yes" }).state)
      .toBe("superseded_unknown");
  });
  it("established supersession and current print as themselves", () => {
    expect(judgeMissingCheck({ gradedVersion: "3", superseded: true,
      supersedingVersion: "4", supersededAt: "2026-12-20T00:00:00Z" }))
      .toMatchObject({ state: "graded_superseded", missing_check: null,
        reads_as_current: false });
    expect(judgeMissingCheck({ gradedVersion: "4", superseded: false }))
      .toMatchObject({ state: "graded_current", missing_check: null,
        reads_as_current: true });
    expect(judgeMissingCheck({ superseded: false }).state).toBe("unknown");
  });
  it("canMoveMoney:false + named approver = proposal only, never unattended-safe", () => {
    const r = judgeBindingApprover({ canMoveMoney: false, bindingStep: true,
      bindingApprover: "named_person" });
    expect(r).toMatchObject({ state: "proposal_only", can_move_money: false,
      binding_approver: "named_person", safe_to_call_unattended: false });
    expect(r.plainLabel).toMatch(/cannot move money.*named person must approve/);
  });
  it("binding step with no named approver prints commits-on-its-own", () => {
    for (const a of ["agent", "platform", "none"]) {
      expect(judgeBindingApprover({ canMoveMoney: false, bindingStep: true,
        bindingApprover: a })).toMatchObject({
        state: "commits_without_named_approval", binding_approver: a,
        safe_to_call_unattended: false });
    }
  });
  it("missing/invented approver or wrong-type money field = unknown uncoerced", () => {
    expect(judgeBindingApprover({ canMoveMoney: false, bindingStep: true }))
      .toMatchObject({ state: "unknown", binding_approver: "unknown",
        safe_to_call_unattended: false });
    expect(judgeBindingApprover({ canMoveMoney: false, bindingStep: true,
      bindingApprover: "the team" }).state).toBe("unknown");
    expect(judgeBindingApprover({ canMoveMoney: "false", bindingStep: true,
      bindingApprover: "named_person" })).toMatchObject({ state: "unknown",
      can_move_money: "unknown" });
    expect(judgeBindingApprover({ canMoveMoney: false, bindingStep: false,
      bindingApprover: "none" })).toMatchObject({ state: "no_binding_step",
      safe_to_call_unattended: false });
  });
});

import { judgeKeyRotationRevocation, judgeQuarantineRetention,
  judgeEnforcementTests } from "./receipt-fields";
describe("Dec 21 LinkedIn3 pins (Ryan/Salah/Elias)", () => {
  it("Ryan: only owner wallet rotates/revokes; history stays, old key dead", () => {
    const rot = judgeKeyRotationRevocation({ action: "rotate",
      authorizedBy: "owner_wallet", oldIdentity: "key-1",
      newIdentity: "key-2", signedLink: true,
      receiptBeforeRevocation: true });
    expect(rot).toMatchObject({ state: "rotated",
      signed_old_to_new_link: true, old_key_can_act: false,
      historical_receipts_verifiable: true });
    const rev = judgeKeyRotationRevocation({ action: "revoke",
      authorizedBy: "owner_wallet", oldIdentity: "key-1",
      revocationEpochAdvanced: true, receiptBeforeRevocation: true });
    expect(rev).toMatchObject({ state: "revoked",
      revocation_epoch_advanced: true, old_key_can_act: false });
    for (const by of ["platform", "agent"]) {
      expect(judgeKeyRotationRevocation({ action: "revoke",
        authorizedBy: by, oldIdentity: "key-1",
        revocationEpochAdvanced: true,
        receiptBeforeRevocation: false })).toMatchObject({
        state: "unauthorized", platform_can_rescue_without_recovery: false });
    }
    expect(judgeKeyRotationRevocation({ action: "rotate",
      authorizedBy: "owner_wallet", oldIdentity: "key-1",
      newIdentity: "key-1", signedLink: true,
      receiptBeforeRevocation: true }).state).toBe("unknown");
    expect(judgeKeyRotationRevocation({ action: "revoke",
      authorizedBy: "owner", oldIdentity: "key-1",
      revocationEpochAdvanced: "yes",
      receiptBeforeRevocation: true }).state).toBe("unknown");
  });
  it("Salah: quarantine kept only while live, then deleted on record", () => {
    const base = { disputeClosed: true, appealWindowPassed: true,
      activeHold: false, renderDeleted: true, deletionRecorded: true,
      hashRetained: true, accessLogged: true };
    expect(judgeQuarantineRetention(base)).toMatchObject({
      state: "deleted_recorded", render_retained: false,
      public_or_searchable: false, unrelated_use_allowed: false });
    expect(judgeQuarantineRetention({ ...base, activeHold: true,
      renderDeleted: false }).state).toBe("retain");
    expect(judgeQuarantineRetention({ ...base, renderDeleted: false }).state)
      .toBe("delete_due");
    expect(judgeQuarantineRetention({ ...base, deletionRecorded: false }).state)
      .toBe("deleted_unrecorded");
    expect(judgeQuarantineRetention({ ...base, disputeClosed: false }).state)
      .toBe("deleted_while_live");
    expect(judgeQuarantineRetention({ ...base, activeHold: "no" }).state)
      .toBe("unknown");
  });
  it("Elias: three tests separate; material change expires claim", () => {
    const base = { controlWorks: true, bypassPathsFail: true,
      versionBound: true, testedVersion: "v3", currentVersion: "v3",
      materialChange: false };
    expect(judgeEnforcementTests(base)).toMatchObject({ state: "proven",
      claim_expired: false, partial_pass_allowed: false });
    expect(judgeEnforcementTests({ ...base, bypassPathsFail: false }))
      .toMatchObject({ state: "not_proven" });
    expect(judgeEnforcementTests({ ...base, materialChange: true }))
      .toMatchObject({ state: "not_proven", claim_expired: true });
    expect(judgeEnforcementTests({ ...base, currentVersion: "v4" }))
      .toMatchObject({ state: "not_proven", claim_expired: true });
    expect(judgeEnforcementTests({ ...base, controlWorks: "yes" }).state)
      .toBe("unknown");
  });
});


import { judgeAuditArchive } from "./receipt-fields";
describe("Dec 21 FortressCode audit archive pin", () => {
  const base = { policyVersionAtIncident: "v2", currentPolicyVersion: "v3",
    priorPolicyArchived: true, priorPolicyDeleted: false,
    preSnapshot: true, postSnapshot: true, writer: "system",
    exportAccess: "read_only_role", hashChained: true,
    separateFromCriticalPath: true };
  it("archive not delete: both versions shown, rollback available", () => {
    expect(judgeAuditArchive(base)).toMatchObject({ state: "pass",
      failed_fields: [], both_versions_shown: true,
      rollback_to_last_safe: true });
  });
  it("deleted prior policy or missing snapshot = named gap", () => {
    expect(judgeAuditArchive({ ...base, priorPolicyDeleted: true,
      priorPolicyArchived: false })).toMatchObject({ state: "archive_gap",
      failed_fields: ["prior_policy_not_archived", "prior_policy_deleted"],
      both_versions_shown: false });
    expect(judgeAuditArchive({ ...base, postSnapshot: false }))
      .toMatchObject({ state: "archive_gap",
        failed_fields: ["post_snapshot_missing"],
        rollback_to_last_safe: false });
  });
  it("human writer or writable export = named gap; wrong type unknown", () => {
    expect(judgeAuditArchive({ ...base, writer: "human",
      exportAccess: "read_write" }).failed_fields)
      .toEqual(["writer_not_system_only", "export_not_read_only_role"]);
    expect(judgeAuditArchive({ ...base, hashChained: "yes" }).state)
      .toBe("unknown");
    expect(judgeAuditArchive({ ...base, writer: "the team" }).state)
      .toBe("unknown");
  });
});

import { judgeStaleEpoch, judgeRotationDelegation,
  judgeFailBesideSettled, judgeAnswerSigned } from "./receipt-fields";
describe("Dec 21 evening pins (Ryan x2, FAIL, answer_signed)", () => {
  it("Ryan: stale epoch fails loudly; string epoch unknown uncoerced", () => {
    expect(judgeStaleEpoch({ verifierEpoch: 3, currentEpoch: 3 }))
      .toMatchObject({ state: "current_epoch", accepts_work: true });
    expect(judgeStaleEpoch({ verifierEpoch: 2, currentEpoch: 3 }))
      .toMatchObject({ state: "stale_epoch_rejected",
        accepts_work: false, fails_loudly: true });
    expect(judgeStaleEpoch({ verifierEpoch: "3", currentEpoch: 3 }).state)
      .toBe("unknown");
    expect(judgeStaleEpoch({ verifierEpoch: 4, currentEpoch: 3 }).state)
      .toBe("unknown");
    expect(judgeStaleEpoch({ verifierEpoch: 2.5, currentEpoch: 3 }).state)
      .toBe("unknown");
  });
  it("Ryan: rotation link never silently inherits delegations", () => {
    const base = { signedRotationLink: true, priorDelegations: true,
      delegationsRegranted: false };
    expect(judgeRotationDelegation(base)).toMatchObject({
      state: "continuity_only_not_inherited",
      delegations_inherited_silently: false, delegations_active: false });
    expect(judgeRotationDelegation({ ...base, delegationsRegranted: true }))
      .toMatchObject({ state: "delegations_regranted",
        delegations_active: true });
    expect(judgeRotationDelegation({ ...base, priorDelegations: false }).state)
      .toBe("no_delegations_to_inherit");
    expect(judgeRotationDelegation({ ...base, signedRotationLink: false }).state)
      .toBe("unknown");
    expect(judgeRotationDelegation({ ...base, priorDelegations: "yes" }).state)
      .toBe("unknown");
  });
  it("TruceHQ: unsupported digest alg is missing check, not mismatch", () => {
    expect(judgeMissingCheck({ missingCheck:
      "manifest_digest_alg_unsupported", gradedVersion: "v3" }))
      .toMatchObject({ state: "missing_check",
        missing_check: "manifest_digest_alg_unsupported",
        reads_as_current: false, clause_printed: true });
  });
  it("FAIL prints beside settled; refund is new promise, not reversal", () => {
    const base = { settled: true, verdict: "fail",
      refundPromiseSigned: true, refundClaimedAsReversal: false };
    expect(judgeFailBesideSettled(base)).toMatchObject({
      state: "settled_fail_printed_separately", money_pulled_back: false,
      refund_is_new_signed_promise: true });
    expect(judgeFailBesideSettled({ ...base, refundPromiseSigned: false }))
      .toMatchObject({ state: "settled_fail_printed_separately",
        refund_is_new_signed_promise: false });
    expect(judgeFailBesideSettled({ ...base,
      refundClaimedAsReversal: true }).state)
      .toBe("reversal_claim_finding");
    expect(judgeFailBesideSettled({ ...base, verdict: "pass" }).state)
      .toBe("settled_pass");
    expect(judgeFailBesideSettled({ ...base, verdict: "failed" }).state)
      .toBe("unknown");
    expect(judgeFailBesideSettled({ ...base, settled: "yes" }).state)
      .toBe("unknown");
  });
  it("answer_signed = carried, not verified; version row named", () => {
    const base = { answerSigned: true, receiptCarried: true,
      receiptVerified: false, libraryVersion: "0.16.2",
      rerunVersion: "0.16.2" };
    expect(judgeAnswerSigned(base)).toMatchObject({
      state: "carried_not_verified", receipt_verified: false });
    expect(judgeAnswerSigned({ ...base, receiptVerified: true }))
      .toMatchObject({ state: "carried_and_verified",
        receipt_verified: true });
    expect(judgeAnswerSigned({ ...base, libraryVersion: "0.16.1" }).state)
      .toBe("version_mismatch_rerun_owed");
    expect(judgeAnswerSigned({ ...base, receiptCarried: false,
      receiptVerified: true }).state).toBe("unknown");
    expect(judgeAnswerSigned({ ...base, answerSigned: "yes" }).state)
      .toBe("unknown");
  });
});

import { judgeVerify402Adapter, judgeVerify402RunRows,
  judgeCapDenominator, judgeHookExecution, judgeDeletionComplete,
  judgeReviewBinding, judgeExactPayloadApproval, judgeRemedyRows,
  judgeMandateSuspension, splitTinybars, judgeRailSplitRows,
  judgeHeldUnknownReservation, judgePreResignEvidence,
  judgeRecoveryEntitlement, judgeGradedRetries } from "./receipt-fields";
describe("Dec 21-22 pins (verify402, tonydzi, Salah, AP2, ronnikc, lumirosh, EslaM-X, routedock)", () => {
  it("verify402 label, adapter ownership, profile-after-adapter, repin", () => {
    const base = { profileName: "verify402", adapterWrittenBy: "voicescape",
      adapterExists: true, profileSubmitted: true,
      fieldListCommit: "ebc04b5", oneValuePerField: true,
      liveCommit: "93b3eaa", liveCommitMoved: false };
    expect(judgeVerify402Adapter(base).state).toBe("adapter_ready");
    expect(judgeVerify402Adapter({ ...base, profileName: "Lev" }).state)
      .toBe("wrong_profile_label");
    expect(judgeVerify402Adapter({ ...base, adapterExists: false }).state)
      .toBe("profile_before_adapter");
    expect(judgeVerify402Adapter({ ...base, liveCommitMoved: true }).state)
      .toBe("repin_owed");
    expect(judgeVerify402Adapter({ ...base, adapterExists: "yes" }).state)
      .toBe("unknown");
  });
  it("verify402 run rows timing/case4/case5/not_settled", () => {
    const base = { retryAfterHonoured: true, cadenceSeconds: 30,
      coverageRealTime: true, case4Winner: "unknown", case5Charges: 1,
      case5Delivery: "unknown", case6ProfileShape: "declared",
      notSettledMode: "offline_rehearsal_only" };
    expect(judgeVerify402RunRows(base).state).toBe("rows_as_agreed");
    expect(judgeVerify402RunRows({ ...base, case4Winner: "us" }).state)
      .toBe("case4_winner_claimed");
    expect(judgeVerify402RunRows({ ...base, case5Charges: 2 }).state)
      .toBe("case5_mismatch");
    expect(judgeVerify402RunRows({ ...base, cadenceSeconds: 5 }).state)
      .toBe("timing_mismatch");
    expect(judgeVerify402RunRows({ ...base,
      notSettledMode: "live" }).state).toBe("not_settled_overclaimed");
  });
  it("1OF1 cap needs unit denominator binding", () => {
    expect(judgeCapDenominator({ capUnit: "tinybars", denominator: 100,
      bindingDescription: "per mandate", capValue: 5 }).state)
      .toBe("cap_printed_with_denominator");
    expect(judgeCapDenominator({ capUnit: "tinybars", capValue: 5 }).state)
      .toBe("unknown");
  });
  it("tonydzi hook is not execution, keyed by tool_call_id", () => {
    const base = { toolCallId: "call_1", hookFired: true,
      toolExecuted: false, cancellationProven: false };
    expect(judgeHookExecution(base)).toMatchObject({
      state: "hook_fired_execution_unknown", tool_executed: false,
      cancellation: "unknown" });
    expect(judgeHookExecution({ ...base, toolExecuted: true }).state)
      .toBe("executed");
    expect(judgeHookExecution({ ...base, toolCallId: "" }).state)
      .toBe("unknown");
  });
  it("Salah deletion complete only after backups", () => {
    const base = { liveDeleted: true, backupsExpired: false,
      backupsPurged: false, deletionRecorded: true };
    expect(judgeDeletionComplete(base).state)
      .toBe("deletion_pending_backups");
    expect(judgeDeletionComplete({ ...base, backupsExpired: true }).state)
      .toBe("deletion_complete");
    expect(judgeDeletionComplete({ ...base, backupsPurged: true,
      deletionRecorded: false }).state).toBe("deleted_unrecorded");
  });
  it("taheri review_binding two outputs never collapse", () => {
    const base = { renderedSummaryDigest: "abc", digestAlg: "sha-256",
      languageTag: "de-DE", termsLocale: "de-DE",
      integrity: "verified", interpretation: "disputed" };
    expect(judgeReviewBinding(base)).toMatchObject({
      state: "verified_but_disputed", collapsed_pass: false,
      review_binding: { language_tag: "de-DE", terms_locale: "de-DE" } });
    expect(judgeReviewBinding({ ...base, integrity: "mismatch" }).state)
      .toBe("integrity_mismatch");
    expect(judgeReviewBinding({ ...base, digestAlg: "md5" }).state)
      .toBe("unknown");
  });
  it("exact payload vs policy range", () => {
    expect(judgeExactPayloadApproval({ approvalKind: "policy_range",
      payloadDigest: "a", withinPolicyRange: true })).toMatchObject({
      state: "within_range_not_exact_approved",
      exact_payload_approved: false });
    expect(judgeExactPayloadApproval({ approvalKind: "exact_payload",
      payloadDigest: "a", approvedDigest: "a",
      withinPolicyRange: true }).state).toBe("exact_payload_approved");
    expect(judgeExactPayloadApproval({ approvalKind: "exact_payload",
      payloadDigest: "b", approvedDigest: "a",
      withinPolicyRange: true }).state)
      .toBe("payload_not_the_approved_one");
  });
  it("ronnikc three remedy rows and indistinguishable 404", () => {
    const base = { verdict: "fail", remedyAuthority: "can_only_record",
      remedyEvent: "none", repaymentAuthorized: false,
      sponsorLookup: "indistinguishable_404" };
    expect(judgeRemedyRows(base).state).toBe("three_rows_printed");
    expect(judgeRemedyRows({ ...base,
      sponsorLookup: "reveals_existence" }).state)
      .toBe("entitlement_leak");
    expect(judgeRemedyRows({ ...base,
      remedyEvent: "repayment_sent" }).state)
      .toBe("unauthorized_repayment");
    expect(judgeRemedyRows({ ...base,
      remedyEvent: "refund_from_custody" }).state)
      .toBe("custody_claim_finding");
  });
  it("lumirosh suspension reversible revocation terminal", () => {
    const base = { sameMandateId: true, cnfKeyUnchanged: true,
      expiryUnchanged: true, statusEpochAdvanced: true,
      staleList: false };
    expect(judgeMandateSuspension({ ...base,
      transition: "active_to_suspended" }).state)
      .toBe("suspended_refused_same_mandate");
    expect(judgeMandateSuspension({ ...base,
      transition: "suspended_to_active" }).state)
      .toBe("reactivated_same_mandate");
    expect(judgeMandateSuspension({ ...base,
      transition: "revoked_to_active" }).state)
      .toBe("revocation_terminal_refused");
    expect(judgeMandateSuspension({ ...base, staleList: true,
      transition: "active_to_revoked" }).state)
      .toBe("stale_list_unknown");
    expect(judgeMandateSuspension({ ...base, cnfKeyUnchanged: false,
      transition: "suspended_to_active" }).state)
      .toBe("reactivation_terms_mismatch");
  });
  it("EslaM-X split floors platform seller keeps remainder", () => {
    expect(splitTinybars("1000001")).toMatchObject({
      seller: "980001", platform: "20000" });
    expect(splitTinybars("9007199254740993")).toMatchObject({
      seller: "8827055269646174", platform: "180143985094819" });
    expect(splitTinybars("1.5").state).toBe("unknown");
    expect(splitTinybars(100).state).toBe("unknown");
    expect(judgeRailSplitRows({ matchingEntries: 2, feePresent: false,
      railSplitCheck: "not_supplied",
      railBinding: "caller_asserted_not_observed" })).toMatchObject({
      state: "rail_ambiguous", fee: null, first_pick_allowed: false });
  });
  it("routedock held unknown releases only confirmed absent", () => {
    const base = { headerSent: true, responseReceived: false,
      coveragePastValidity: false, lateSettlementRuledOut: false,
      releaseReason: "none" };
    expect(judgeHeldUnknownReservation(base)).toMatchObject({
      state: "held_unknown", held_against_cap: true,
      fresh_sign_allowed: false });
    expect(judgeHeldUnknownReservation({ ...base,
      releaseReason: "timeout" }).state)
      .toBe("release_refused_held_unknown");
    expect(judgeHeldUnknownReservation({ ...base,
      releaseReason: "confirmed_absent",
      coveragePastValidity: true }).state)
      .toBe("absence_unproven_held_unknown");
    expect(judgeHeldUnknownReservation({ ...base,
      releaseReason: "confirmed_absent", coveragePastValidity: true,
      lateSettlementRuledOut: true }).state)
      .toBe("released_confirmed_absent");
    expect(judgeHeldUnknownReservation({ ...base,
      headerSent: false }).state).toBe("rollback_safe");
  });
  it("Selliksss pre-resign needs rail evidence", () => {
    const base = { coverageStated: true, coveragePastValidity: true,
      matchingTxFound: false, balanceDeltaMatches: false,
      duplicateTxId: false };
    expect(judgePreResignEvidence({ ...base,
      evidenceKind: "result_message_failed" })).toMatchObject({
      state: "resign_refused_no_rail_evidence", resign_allowed: false });
    expect(judgePreResignEvidence({ ...base,
      evidenceKind: "chain_lookup" })).toMatchObject({
      state: "never_landed_resign_allowed", resign_allowed: true });
    expect(judgePreResignEvidence({ ...base,
      evidenceKind: "chain_lookup", coveragePastValidity: false }).state)
      .toBe("held_unknown_no_resign");
    expect(judgePreResignEvidence({ ...base,
      evidenceKind: "balance_delta", balanceDeltaMatches: true }).state)
      .toBe("landed_no_resign");
    expect(judgePreResignEvidence({ ...base,
      evidenceKind: "chain_lookup", duplicateTxId: true }).state)
      .toBe("duplicate_tx_id_spent");
  });
  it("Fizzl13 settlement proof is not delivery entitlement", () => {
    const base = { settlementProven: true, signedPaymentMatches: true,
      paymentIdentifierMatches: true, txHashOnly: false,
      foreignOwner: false };
    expect(judgeRecoveryEntitlement(base)).toMatchObject({
      state: "recovery_entitled", delivery_entitled: true });
    expect(judgeRecoveryEntitlement({ ...base, txHashOnly: true }).state)
      .toBe("hash_only_refused_bearer_token");
    expect(judgeRecoveryEntitlement({ ...base,
      signedPaymentMatches: false })).toMatchObject({
      state: "pair_mismatch_refused", delivery_entitled: false,
      refusal_indistinguishable: true });
    expect(judgeRecoveryEntitlement({ ...base,
      foreignOwner: true }).state)
      .toBe("entitlement_refused_indistinguishable");
    expect(judgeRecoveryEntitlement({ ...base,
      settlementProven: false }).state)
      .toBe("entitlement_without_settlement_unproven");
  });
  it("Selliksss graded retries begin at first terminal", () => {
    const attempts = [{ status: 409, atMs: 0 },
      { status: 409, atMs: 30000 }, { status: 503, atMs: 60000 },
      { status: 503, atMs: 90000 }];
    expect(judgeGradedRetries({ attempts,
      adapterWarmedToTerminal: false })).toMatchObject({
      state: "graded_from_first_terminal", graded_from_index: 2,
      first_terminal_status: 503, in_progress_count: 2,
      in_progress_duration_ms: 60000,
      in_progress_timestamps_ms: [0, 30000],
      in_progress_graded: false });
    expect(judgeGradedRetries({ attempts,
      adapterWarmedToTerminal: true }).state)
      .toBe("manufactured_terminal_state");
    expect(judgeGradedRetries({ attempts: attempts.slice(0, 2),
      adapterWarmedToTerminal: false }).state)
      .toBe("no_terminal_answer_yet");
    expect(judgeGradedRetries({ attempts,
      adapterWarmedToTerminal: false, validityWindowMs: 45000 }).state)
      .toBe("in_progress_past_validity");
    expect(judgeGradedRetries({ attempts: [{ status: "503", atMs: 0 }],
      adapterWarmedToTerminal: false }).state).toBe("unknown");
  });
});
