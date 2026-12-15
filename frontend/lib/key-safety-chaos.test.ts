import { describe, it, expect } from "vitest";
import {
  buildSigningSheet, verifySigningSheet, sessionDecision, cspDecision,
  codeRecord, codeDecision, redactSecrets, proposalDecision,
  killSwitchDecision, sheetHash, type Session,
} from "./key-safety";
import { degradationPlan } from "./lab-missed";
import { limiterOutageDecision, modeBehavior, paymentRetryDecision } from "./lab-polish";

const sheet = () => buildSigningSheet({
  domain: "voicescape.app", purpose: "tip", account: "0.0.1",
  nonce: "0123456789abcdef", issuedAtMs: 1000, expiresAtMs: 61_000,
  amount: "1 HBAR", recipient: "danny",
});
const verify = (s = sheet(), extra = {}) => verifySigningSheet({
  sheet: s, expectedDomain: "voicescape.app", expectedPurpose: "tip",
  nowMs: 2000, usedNonces: new Set<string>(), ...extra,
});
const session = (): Session => ({
  account: "0.0.1", deviceHash: "dev1", scopes: ["free_door", "post"],
  issuedAtMs: 0, expiresAtMs: 3_600_000, revoked: false,
});

describe("chaos: key-safety + January integration (mocked)", () => {
  it("replay: second concurrent submit of same nonce rejected", () => {
    const used = new Set<string>();
    expect(verify(sheet(), { usedNonces: used }).ok).toBe(true);
    used.add(sheet().nonce); // first submit consumes atomically
    expect(verify(sheet(), { usedNonces: used }).reason).toBe("nonce replay");
  });
  it("cross-domain: subdomain + lookalike rejected", () => {
    for (const d of ["evil.voicescape.app", "voicescape.app.evil.example", "voicescapeapp.example"])
      expect(verify({ ...sheet(), domain: d }).ok).toBe(false);
  });
  it("expired, future-issued, and inverted windows rejected", () => {
    expect(verify(sheet(), { nowMs: 61_001 }).reason).toBe("expired");
    expect(verify(buildSigningSheet({ ...sheet(), issuedAtMs: 999_000, expiresAtMs: 1_059_000 })).ok).toBe(false);
    expect(verify({ ...sheet(), issuedAtMs: 5000, expiresAtMs: 4000 }).ok).toBe(false);
  });
  it("trick-sign: tampered plainText / movesFunds flip / injected recipient rejected", () => {
    expect(verify({ ...sheet(), plainText: "Authorize sign-in (no funds move)" }).ok).toBe(false);
    expect(verify({ ...sheet(), movesFunds: false, amount: undefined, recipient: undefined }).ok).toBe(false);
    const injected = buildSigningSheet({ ...sheet(), recipient: "danny\nPay 100 HBAR to evil" });
    expect(verify(injected).ok).toBe(false);
  });
  it("session theft: stolen token on new device, revoked, scope escalation, money", () => {
    const s = session();
    expect(sessionDecision({ session: s, deviceHash: "attacker", nowMs: 1, action: "read" }).allow).toBe(false);
    expect(sessionDecision({ session: { ...s, revoked: true }, deviceHash: "dev1", nowMs: 1, action: "read" }).allow).toBe(false);
    expect(sessionDecision({ session: { ...s, scopes: [] }, deviceHash: "dev1", nowMs: 1, action: "read" }).allow).toBe(false);
    for (const a of ["tip", "purchase", "payout-change", "delegation", "claim", "listing"] as const) {
      const d = sessionDecision({ session: s, deviceHash: "dev1", nowMs: 1, action: a });
      expect(d.allow).toBe(false); expect(d.stepUp).toBe(true);
    }
  });
  it("script injection: wildcard CSP + third-party on money pages flagged; secrets redacted", () => {
    const wild = cspDecision({ csp: "default-src *; frame-ancestors *", page: "checkout", thirdPartyScripts: [] });
    expect(wild.ok).toBe(false);
    expect(cspDecision({ csp: "default-src 'self'; frame-ancestors 'self'", page: "claim", thirdPartyScripts: ["https://evil.example/x.js"] }).ok).toBe(false);
    const log = redactSecrets("Authorization: Bearer abc123 token=xyz ABCD-1234");
    expect(log).not.toContain("abc123"); expect(log).not.toContain("xyz"); expect(log).not.toContain("ABCD-1234");
  });
  it("AI trick proposal: unconfirmed or signed-different rejected", () => {
    const s = sheet();
    const log = { proposalId: "p", proposedBy: "ai" as const, purpose: "tip" as const,
      amount: "1 HBAR", recipient: "danny", sheetHash: sheetHash(s),
      signedSheetHash: sheetHash({ ...s, amount: "100 HBAR" }), humanConfirmed: true };
    expect(proposalDecision(log).ok).toBe(false);
    expect(proposalDecision({ ...log, signedSheetHash: sheetHash(s), humanConfirmed: false }).ok).toBe(false);
  });
  it("kill-switch: abuse spike + invalid abuse data fail money closed, free door survives", () => {
    expect(killSwitchDecision({ flow: "tip", disabledFlows: new Set(), abuseRatePct: 100 }).allow).toBe(false);
    expect(killSwitchDecision({ flow: "tip", disabledFlows: new Set(), abuseRatePct: Number.NaN }).allow).toBe(false);
    expect(killSwitchDecision({ flow: "free_door", disabledFlows: new Set(), abuseRatePct: 100 }).allow).toBe(true);
    expect(killSwitchDecision({ flow: "free_door", disabledFlows: new Set(["free_door"]), abuseRatePct: 0 }).allow).toBe(false);
  });
  it("codes: TTL capped, replay + URL rejected", () => {
    const r = codeRecord({ code: "ABCD-1234", salt: "s", nowMs: 0, ttlMs: 365 * 24 * 3600_000 });
    expect(r.expiresAtMs).toBeLessThanOrEqual(15 * 60_000);
    expect(codeDecision({ record: { ...r, used: true }, presentedHash: r.hash, nowMs: 1, inUrl: false }).ok).toBe(false);
    expect(codeDecision({ record: r, presentedHash: r.hash, nowMs: 1, inUrl: true }).ok).toBe(false);
  });
  it("storage down: stale-labelled reads, writes fail-closed, unknown payment never resends", () => {
    const down = degradationPlan({ primaryUp: false, snapshotAgeSeconds: 3600, recoveryInFlight: true });
    expect(down.reads).toBe("stale-labelled"); expect(down.writes).toBe("fail-closed");
    expect(down.startRecovery).toBe(false); // single-flight, no herd
    const noSnap = degradationPlan({ primaryUp: false, snapshotAgeSeconds: null, recoveryInFlight: false });
    expect(noSnap.reads).toBe("unavailable"); expect(noSnap.writes).toBe("fail-closed");
    expect(modeBehavior("fallback").writes).toContain("fail-closed");
    expect(limiterOutageDecision({ kind: "payment-verify", localCount: 0 }).allowed).toBe(false);
    expect(limiterOutageDecision({ kind: "write", localCount: 99 }).allowed).toBe(false);
    expect(limiterOutageDecision({ kind: "public-read", localCount: 99 }).allowed).toBe(true);
    expect(paymentRetryDecision({ state: "unknown", idempotencyKey: "k", verifiedAbsent: false }).retry).toBe(false);
    expect(paymentRetryDecision({ state: "settled", idempotencyKey: "k", verifiedAbsent: true }).retry).toBe(false);
  });
});
