import { describe, it, expect } from "vitest";
import {
  buildSigningSheet, sheetHash, verifySigningSheet, sessionDecision,
  cspDecision, codeRecord, codeDecision, redactSecrets,
  proposalDecision, killSwitchDecision, EDUCATION_LINE, THREAT_MODEL,
  type Session,
} from "./key-safety";

const sheet = () => buildSigningSheet({
  domain: "voicescape.app", purpose: "tip", account: "0.0.1",
  nonce: "0123456789abcdef", issuedAtMs: 0, expiresAtMs: 60_000,
  amount: "1 HBAR", recipient: "danny",
});
const session = (): Session => ({
  account: "0.0.1", deviceHash: "dev1", scopes: ["free_door", "post"],
  issuedAtMs: 0, expiresAtMs: 3_600_000, revoked: false,
});

describe("key safety", () => {
  it("signing sheet is human-readable, education line present", () => {
    const s = sheet();
    expect(s.movesFunds).toBe(true);
    expect(s.plainText).toContain("Pay 1 HBAR to danny");
    expect(s.plainText).toContain(EDUCATION_LINE);
    expect(sheetHash(s)).toBe(sheetHash(sheet()));
  });
  it("domain/nonce/expiry binding rejects replay + cross-domain", () => {
    const base = { sheet: sheet(), expectedDomain: "voicescape.app",
      expectedPurpose: "tip" as const, nowMs: 1000, usedNonces: new Set<string>() };
    expect(verifySigningSheet(base).ok).toBe(true);
    expect(verifySigningSheet({ ...base, expectedDomain: "evil.example" }).ok).toBe(false);
    expect(verifySigningSheet({ ...base, usedNonces: new Set(["0123456789abcdef"]) }).reason)
      .toBe("nonce replay");
    expect(verifySigningSheet({ ...base, nowMs: 61_000 }).reason).toBe("expired");
  });
  it("scoped session: post ok, money step-up, new device step-up", () => {
    const s = session();
    expect(sessionDecision({ session: s, deviceHash: "dev1", nowMs: 1, action: "post" }).allow).toBe(true);
    const money = sessionDecision({ session: s, deviceHash: "dev1", nowMs: 1, action: "tip" });
    expect(money.allow).toBe(false); expect(money.stepUp).toBe(true);
    expect(sessionDecision({ session: s, deviceHash: "dev2", nowMs: 1, action: "read" }).stepUp).toBe(true);
    expect(sessionDecision({ session: { ...s, revoked: true }, deviceHash: "dev1", nowMs: 1, action: "read" }).allow).toBe(false);
  });
  it("CSP guard flags unsafe + third-party on money pages", () => {
    expect(cspDecision({ csp: "default-src 'self'; frame-ancestors 'self'",
      page: "checkout", thirdPartyScripts: [] }).ok).toBe(true);
    const bad = cspDecision({ csp: "script-src 'unsafe-inline'",
      page: "sign-in", thirdPartyScripts: ["tracker.js"] });
    expect(bad.ok).toBe(false); expect(bad.violations.length).toBeGreaterThanOrEqual(3);
  });
  it("hashed codes single-use, TTL, never in URL; logs redacted", () => {
    const r = codeRecord({ code: "ABCD-1234", salt: "s", nowMs: 0 });
    expect(r.hash).not.toContain("ABCD");
    expect(codeDecision({ record: r, presentedHash: r.hash, nowMs: 1, inUrl: false }).ok).toBe(true);
    expect(codeDecision({ record: { ...r, used: true }, presentedHash: r.hash, nowMs: 1, inUrl: false }).ok).toBe(false);
    expect(codeDecision({ record: r, presentedHash: r.hash, nowMs: 1, inUrl: true }).ok).toBe(false);
    expect(redactSecrets("token=abc code=ABCD-1234")).not.toContain("abc");
  });
  it("AI proposes, human confirms; signed mismatch flagged", () => {
    const log = { proposalId: "p1", proposedBy: "ai" as const, purpose: "tip" as const,
      sheetHash: "sheet-a", signedSheetHash: "sheet-a", humanConfirmed: true };
    expect(proposalDecision(log).ok).toBe(true);
    expect(proposalDecision({ ...log, humanConfirmed: false }).ok).toBe(false);
    expect(proposalDecision({ ...log, signedSheetHash: "sheet-b" }).ok).toBe(false);
  });
  it("kill-switch disables flow, free door survives abuse spike", () => {
    expect(killSwitchDecision({ flow: "tip", disabledFlows: new Set(["tip"]), abuseRatePct: 0 }).allow).toBe(false);
    expect(killSwitchDecision({ flow: "tip", disabledFlows: new Set(), abuseRatePct: 30 }).allow).toBe(false);
    expect(killSwitchDecision({ flow: "free_door", disabledFlows: new Set(), abuseRatePct: 30 }).allow).toBe(true);
    expect(THREAT_MODEL.defends).toContain("trick-signing");
  });
});
