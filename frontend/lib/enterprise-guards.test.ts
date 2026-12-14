import { describe, expect, it } from "vitest";
import {
  checkHtsCustomFee, planAtomicBatch, planScheduledTx, planMirrorSubscription,
  checkThresholdTreasury, checkMarketplaceListing, classifyHandoff,
  checkSpectator, checkMcpTool, mcpError,
} from "./enterprise-guards";

describe("HTS custom fee", () => {
  const base = {
    grossAmount: "1000000",
    fee: { feeType: "fractional" as const, numerator: 2, denominator: 100, collector: "0.0.9", minAmount: null, maxAmount: null, allCollectorsExempt: false },
    platformAccount: "0.0.9",
    associated: { buyer: true, seller: true, platform: true },
  };
  it("exact 2% fractional fee passes with 98/2 amounts", () => {
    expect(checkHtsCustomFee(base)).toMatchObject({ ok: true, expectedFee: "20000", sellerNet: "980000" });
  });
  it("wrong rate/collector/association/min-max rejected", () => {
    expect(checkHtsCustomFee({ ...base, fee: { ...base.fee, numerator: 3 } }).ok).toBe(false);
    expect(checkHtsCustomFee({ ...base, fee: { ...base.fee, collector: "0.0.1" } }).ok).toBe(false);
    expect(checkHtsCustomFee({ ...base, associated: { ...base.associated, buyer: false } }).reasons.join()).toMatch(/associated/);
    expect(checkHtsCustomFee({ ...base, fee: { ...base.fee, maxAmount: "10000" } }).ok).toBe(false);
  });
});

describe("atomic batch + scheduled tx", () => {
  it("batch legs sum to gross, direct, bound to listing", () => {
    const p = planAtomicBatch({ listingId: "L1", tokenId: "0.0.5", grossAmount: "1000000", buyer: "0.0.1", seller: "0.0.2", platform: "0.0.9" });
    expect(p.ok).toBe(true);
    expect(p.legs.map((l) => l.amount)).toEqual(["980000", "20000"]);
    expect(planAtomicBatch({ listingId: "L1", tokenId: "0.0.5", grossAmount: "100", buyer: "0.0.1", seller: "0.0.1", platform: "0.0.9" }).ok).toBe(false);
    expect(planAtomicBatch({ listingId: "L1", tokenId: "0.0.5", grossAmount: "100", buyer: "0.0.1", seller: "0.0.2", platform: "0.0.9", custodyAccount: "0.0.7" }).ok).toBe(false);
  });
  it("scheduled tx: user-signed, cancellable, no platform key", () => {
    const s = { purpose: "wantnext_expiry" as const, creator: "0.0.1", payer: "0.0.1", payees: ["0.0.2"], platform: "0.0.9", executeAt: 2000, expiresAt: 3000, now: 1000, creatorSigned: true, platformKeyRequired: false, cancellableByCreator: true };
    expect(planScheduledTx(s).ok).toBe(true);
    expect(planScheduledTx({ ...s, platformKeyRequired: true }).ok).toBe(false);
    expect(planScheduledTx({ ...s, payer: "0.0.3" }).ok).toBe(false);
    expect(planScheduledTx({ ...s, expiresAt: 1500 }).ok).toBe(false);
  });
});

describe("mirror subscription + threshold treasury", () => {
  it("lag over SLO degrades to polling fallback; poll floor enforced", () => {
    expect(planMirrorSubscription({ topicIds: ["0.0.1"], accountIds: [], cursor: null, lagSeconds: 10, fallbackPollSeconds: 60 }))
      .toMatchObject({ ok: true, mode: "subscription", degraded: false });
    expect(planMirrorSubscription({ topicIds: ["0.0.1"], accountIds: [], cursor: null, lagSeconds: 300, fallbackPollSeconds: 60 }).degraded).toBe(true);
    expect(planMirrorSubscription({ topicIds: ["0.0.1"], accountIds: [], cursor: null, lagSeconds: 0, fallbackPollSeconds: 5 }).ok).toBe(false);
  });
  it("M-of-N, caps, whitelist, nonce, no server key", () => {
    const t = { threshold: 2, signers: ["a", "b", "c"], serverKeySigner: false, maxPerTransfer: "1000", maxPerPeriod: "5000", amount: "500", recipient: "r", whitelist: ["r"], nonce: 5, highestUsedNonce: 4, expiresAt: 2000, now: 1000 };
    expect(checkThresholdTreasury(t).ok).toBe(true);
    expect(checkThresholdTreasury({ ...t, serverKeySigner: true }).ok).toBe(false);
    expect(checkThresholdTreasury({ ...t, threshold: 1 }).ok).toBe(false);
    expect(checkThresholdTreasury({ ...t, nonce: 4 }).ok).toBe(false);
    expect(checkThresholdTreasury({ ...t, amount: "2000" }).ok).toBe(false);
  });
});

describe("marketplace / helpdesk / office / MCP Lab checks", () => {
  it("marketplace guards", () => {
    const m = { sellerWalletClaimed: true, ownershipVerified: true, termsSigned: true, reservation: "timed" as const, platformCanMoveAssets: false, deliveryProofHash: "h", disputeWindowSeconds: 86400 };
    expect(checkMarketplaceListing(m).ok).toBe(true);
    expect(checkMarketplaceListing({ ...m, platformCanMoveAssets: true }).ok).toBe(false);
    expect(checkMarketplaceListing({ ...m, sellerWalletClaimed: false }).ok).toBe(false);
  });
  it("pointed vs connected hand-off", () => {
    expect(classifyHandoff({ caseId: null, assignedAgentId: null, acceptedAt: null, firstResponseAt: null, closedAt: null, humanAuthored: false, outcome: null }))
      .toMatchObject({ kind: "pointed", countsClean: false });
    expect(classifyHandoff({ caseId: "c1", assignedAgentId: "a1", acceptedAt: 1, firstResponseAt: 2, closedAt: 3, humanAuthored: true, outcome: "done" }))
      .toMatchObject({ kind: "connected", countsClean: true, missing: [] });
  });
  it("spectator privacy", () => {
    const o = { consent: true, roomPublic: true, spectatorIndicator: true, optOutAvailable: true, recording: false, recordingConsent: false, exposesPrivateDmOrScreen: false, auditLog: true };
    expect(checkSpectator(o).ok).toBe(true);
    expect(checkSpectator({ ...o, recording: true }).ok).toBe(false);
    expect(checkSpectator({ ...o, exposesPrivateDmOrScreen: true }).ok).toBe(false);
  });
  it("MCP ergonomics + structured error", () => {
    expect(checkMcpTool({ name: "find_receipt", fieldCount: 3, maxDepth: 1, pagination: "cursor", defaultsDocumented: true }).ok).toBe(true);
    expect(checkMcpTool({ name: "find_receipt", fieldCount: 20, maxDepth: 5, pagination: "both", defaultsDocumented: false }).ok).toBe(false);
    expect(mcpError("RATE_LIMITED", "slow down", "retry later", 30)).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 30 });
  });
});
