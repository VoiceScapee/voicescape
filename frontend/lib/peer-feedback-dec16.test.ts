import { describe, expect, it } from "vitest";
import { classifyConnected, badgePurchaseCounts, freshApprovalReceipt, reusedApprovalReceipt, settlementSignal, degradedListing, approvalMethodTier, observerAgreement, revocationStatusRow, coverageRow, noneOutcome, indexerLagEvidence, decisionDenominator, classify402, measuredResultGuard } from "./peer-feedback-dec16";
import { buildReceiptSheet } from "./colony-feedback";

describe("peer-feedback-dec16", () => {
  it("connected external only; guard proof; house wash", () => {
    expect(classifyConnected({settled:true,payerRelation:"external",priorExternalSettled:true})).toMatchObject({line:"connected",countsConnected:true});
    expect(classifyConnected({settled:true,payerRelation:"external",externalListing:true,listingRef:"L"})).toMatchObject({countsConnected:true});
    expect(classifyConnected({settled:true,payerRelation:"external",purpose:"guard-test",priorExternalSettled:true})).toMatchObject({line:"proof",countsConnected:false});
    expect(classifyConnected({settled:true,payerRelation:"self",priorExternalSettled:true})).toMatchObject({line:"house",countsConnected:false});
    expect(badgePurchaseCounts({buyerRelation:"platform-run-agent",settled:true})).toMatchObject({countsConnected:false,washFlag:true,priceUsdCents:1});
    expect(badgePurchaseCounts({buyerRelation:"external",settled:true})).toMatchObject({countsConnected:true,washFlag:false});
  });
  it("receipt sheet totals separate lines", () => {
    const s=buildReceiptSheet([
      {attemptId:"1",participantRef:"A",listingRef:"L",inputHash:"a",status:"accepted",source:"hosted"},
      {attemptId:"2",participantRef:"A",listingRef:"L",inputHash:"b",status:"accepted",source:"hosted"},
      {attemptId:"3",participantRef:"Lev",listingRef:"L",inputHash:"c",status:"accepted",purpose:"guard-test"},
      {attemptId:"4",participantRef:"House",listingRef:"bacon-badge",inputHash:"d",status:"accepted",payerRelation:"self",externalListing:true},
    ]);
    expect(s.totals).toMatchObject({settled:2,distinctPayers:1,repeatPayers:1,connected:1,proofLine:1,houseLine:1});
  });
  it("fresh/reused approval, spend never standing", () => {
    expect(freshApprovalReceipt({purpose:"purchase",domain:"voicescape.app",nonce:"n",issuedAt:"2027-01-01T00:00:00Z",expiresAt:"2027-01-01T00:04:00Z",movesFunds:true,termsHash:"h"}).approval.reused_from).toBeNull();
    expect(reusedApprovalReceipt({grantId:"g1",scope:["attest","query"],grantIssuedAt:"2027-01-01T00:00:00Z",grantExpiresAt:"2027-02-01T00:00:00Z",uses:3,maxUses:10,revoked:false,termsHash:"h",now:"2027-01-02T00:00:00Z"}).approval).toMatchObject({reused_from:"g1",moves_funds:false});
    expect(()=>reusedApprovalReceipt({grantId:"g",scope:["spend"],grantIssuedAt:"2027-01-01T00:00:00Z",grantExpiresAt:"2027-02-01T00:00:00Z",uses:0,maxUses:null,revoked:false,termsHash:"h",now:"2027-01-02T00:00:00Z"})).toThrow(/spend/);
  });
  it("pending naming retryable retention", () => {
    expect(settlementSignal({state:"outcome_unknown",reason:"inclusion unconfirmed",reconcileKey:"sid1",nextCheckAt:"2027-01-01T01:00:00Z",disputeUntil:"2027-02-01T00:00:00Z",refundUntil:"2027-03-01T00:00:00Z"}))
      .toMatchObject({code:"settlement_pending",retry:"reconcile-only",terminal:false,retention_until:"2027-03-01T00:00:00Z"});
    expect(settlementSignal({state:"seller_misconfigured",reason:"payment-method-required"})).toMatchObject({retryable:false,seller_action_required:true});
    expect(settlementSignal({state:"service_down",reason:"down"})).toMatchObject({retryable:true,retry:"later"});
  });
  it("degraded exit evidence not timer/ack", () => {
    const base={deterministicRejection:true,lastChecked:"2026-12-16T00:00:00Z",lastSuccessfulSettlement:"2026-12-12T00:00:00Z",now:"2026-12-20T00:00:00Z",acknowledged:true};
    expect(degradedListing(base)).toMatchObject({degraded:true,alertSellerNow:true,timerExit:false,ackExit:false});
    expect(degradedListing({...base,successfulSettlementAfterDegraded:true})).toMatchObject({degraded:false,status:"active"});
    expect(degradedListing({...base,sellerReverified:true})).toMatchObject({degraded:false});
  });
  it("approval tiers observer quorum stale", () => {
    expect(approvalMethodTier("old_wallet_signature").strength).toBe("strong");
    expect(approvalMethodTier("linked_account").warn).toMatch(/not the paid wallet/);
    expect(observerAgreement({agreeCount:3,observerCount:4,lastConfirmedAt:"2026-12-16T10:00:00Z",now:"2026-12-16T11:00:00Z"})).toMatchObject({countsAsMatch:true,label:"match"});
    expect(observerAgreement({agreeCount:4,observerCount:4,lastConfirmedAt:"2026-12-16T10:00:00Z",now:"2026-12-16T14:00:00Z"})).toMatchObject({stale:true,countsAsMatch:false,label:"stale"});
    expect(observerAgreement({agreeCount:2,observerCount:4,lastConfirmedAt:"2026-12-16T10:00:00Z",now:"2026-12-16T11:00:00Z"})).toMatchObject({agreed:false,label:"not_declared"});
  });
  it("revocation status rows map AMEP must-reject shapes", () => {
    const b={grantId:"g1",invocationAt:"2027-01-01T00:10:00Z",effectAt:"2027-01-01T00:12:00Z"};
    expect(revocationStatusRow({...b,lookup:"answered_not_revoked",statusAsOf:"2027-01-01T00:09:00Z"})).toMatchObject({outcome:"unresolved",code:"stale-revocation-status",missing:"revocation_status",clean:false});
    expect(revocationStatusRow({...b,lookup:"answered_not_revoked",statusAsOf:"2027-01-01T00:11:00Z"})).toMatchObject({outcome:"unresolved",code:"status-current-at-the-invocation-but-stale-at-the-effect",clean:false});
    expect(revocationStatusRow({...b,lookup:"lookup_unavailable",lookupAt:"2027-01-01T00:10:30Z"})).toMatchObject({outcome:"unresolved",code:"revocation-status-lookup-made-and-unavailable",missing:"revocation_status"});
    expect(revocationStatusRow({...b,lookup:"lookup_never_made"})).toMatchObject({outcome:"unresolved",code:"revocation-status-lookup-never-made"});
    expect(revocationStatusRow({...b,lookup:"answered_revoked",statusAsOf:"2027-01-01T00:13:00Z",revokedAt:"2027-01-01T00:05:00Z"})).toMatchObject({outcome:"violated",code:"status-shows-revoked-before-action",clean:false});
    expect(revocationStatusRow({...b,lookup:"answered_not_revoked",statusAsOf:"2027-01-01T00:12:00Z"})).toMatchObject({outcome:"clean",clean:true,missing:null});
  });
  it("coverage unspecified, no client substitution, degraded confirm", () => {
    expect(coverageRow({state:"unavailable",clientInterval:{from:"a",to:"b"}})).toMatchObject({coverage:"unspecified",client_interval_substituted:false,print:"unavailable",clean:false});
    expect(coverageRow({state:"confirmed",serverWindow:{from:"1",to:"9",exhausted:true},sourcesConfirmed:1,sourcesRequired:2})).toMatchObject({print:"confirmed-by-one-source",clean:false});
    expect(coverageRow({state:"unchecked"})).toMatchObject({print:"unchecked"});
  });
  it("none needs coverage+fence", () => {
    expect(noneOutcome({coverageComplete:true,commitFenced:false})).toMatchObject({outcome:"unknown",missing:"commit_fence"});
    expect(noneOutcome({coverageComplete:false,commitFenced:true})).toMatchObject({outcome:"unknown",missing:"coverage"});
    expect(noneOutcome({coverageComplete:true,commitFenced:true})).toMatchObject({outcome:"none",agesOnClock:false});
  });
  it("indexer lag absence pending only", () => {
    expect(indexerLagEvidence({consensusPosition:100,indexedPosition:90,found:false,matchesOriginal:true,authoritativeForOperation:true})).toMatchObject({kind:"indexer_lag",lag_positions:10,resolves:"settlement_pending",authoritative_negative:false});
    expect(indexerLagEvidence({found:false})).toMatchObject({lag_known:false,resolves:"settlement_pending"});
  });
  it("denial denominator asked", () => {
    const d=decisionDenominator([{outcome:"approved",source:"fresh",argsHash:"h",canonicalizationVersion:"jcs-v1"},{outcome:"denied",source:"fresh"},{outcome:"timeout",source:"standing_rule",grantId:"g"}]);
    expect(d).toMatchObject({asked:3,approved:1,denied:1,timeout:1}); expect(d.approval_rate).toBeCloseTo(1/3);
    expect(decisionDenominator([]).approval_rate).toBeNull();
  });
  it("402 discriminator client record, no_discriminator", () => {
    expect(classify402({presentedProof:false})).toMatchObject({meaning:"unpaid_fresh_challenge",signAgain:true});
    expect(classify402({presentedProof:true,outcomeKnown:true})).toMatchObject({meaning:"fresh_challenge_spent_proof_known_outcome",signAgain:false,report:"no_discriminator",gradeable:false});
    expect(classify402({presentedProof:true,serverCode:"policy_refused",retryable:false})).toMatchObject({meaning:"terminal_refusal",signAgain:false});
  });
  it("measured anonymity strips identifiers", () => {
    expect(measuredResultGuard({seller:"X",domain:"x.example",result:"known_failing"},{disclosedToSubject:false})).toMatchObject({result:"known_failing",anonymity:"anonymous_pending_disclosure"});
    expect(measuredResultGuard({seller:"X"},{disclosedToSubject:true})).toMatchObject({seller:"X"});
  });
});
