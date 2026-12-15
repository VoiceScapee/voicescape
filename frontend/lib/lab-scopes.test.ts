import { describe, expect, it } from "vitest";
import { verifyByoForward, verifyAuthorization, validateActor, canAct, checkApiAccess, type ByoForwardReceipt, type AuthorizationV1 } from "./lab-scopes";

const receipt: ByoForwardReceipt = { saleId: "s1", seller: "0xSeller", buyerHash: "h", grossAmount: "1000000", feeAmount: "20000", currency: "USDC", platformAddress: "0xPlatform", railId: "base", chainId: 8453, timestamp: 1000 };
const proof = { txHash: "0x" + "a".repeat(64), from: "0xseller", to: "0xplatform", amount: "20000", chainId: 8453, timestamp: 1100, signatureVerified: true };
const opts = { platformAddress: "0xPlatform", now: 1200 };

describe("BYO EVM forward", () => {
  it("verified forward counts full trust", () => {
    expect(verifyByoForward(receipt, proof, new Set(), opts)).toMatchObject({ status: "verified", trustWeight: "full" });
  });
  it("unforwarded flagged, unverified/replay/disputed zero weight", () => {
    expect(verifyByoForward(receipt, null, new Set(), opts).status).toBe("unforwarded");
    expect(verifyByoForward(receipt, { ...proof, amount: "1" }, new Set(), opts).status).toBe("unverified");
    const used = new Set([verifyByoForward(receipt, proof, new Set(), opts).receiptHash]);
    expect(verifyByoForward(receipt, proof, used, opts).status).toBe("replay");
    expect(verifyByoForward({ ...receipt, disputed: true }, proof, new Set(), opts).trustWeight).toBe("none");
  });
  it("zero fee/forward and future timestamps never verify", () => {
    expect(verifyByoForward({ ...receipt, grossAmount: "10", feeAmount: "0" }, { ...proof, amount: "0" }, new Set(), opts).status).toBe("unverified");
    expect(verifyByoForward(receipt, { ...proof, timestamp: 999999 }, new Set(), opts).status).toBe("unverified");
  });
});

describe("AuthorizationV1", () => {
  const auth: AuthorizationV1 = { version: "AuthorizationV1", seller: "0.0.1", desk: "desk", scopes: ["attest"], railId: null, nonce: "n1", issuedAt: 0, expiresAt: 2000, constraintsHash: null, chainId: 295, domain: "VOICESCAPE_DESK" };
  const state = { revokedNonces: new Set<string>(), usedNonces: new Set<string>() };
  const o = { desk: "desk", chainId: 295, now: 1000, requiredScope: "attest" as const };
  it("attest mandate ok; revoked/replayed/expired rejected", () => {
    expect(verifyAuthorization(auth, true, state, o).ok).toBe(true);
    expect(verifyAuthorization(auth, true, { ...state, revokedNonces: new Set(["n1"]) }, o).ok).toBe(false);
    expect(verifyAuthorization(auth, true, { ...state, usedNonces: new Set(["n1"]) }, o).ok).toBe(false);
    expect(verifyAuthorization({ ...auth, expiresAt: 500 }, true, state, o).ok).toBe(false);
  });
});

describe("actor/delegation", () => {
  it("agent needs principal; delegation scope/expiry/revoke enforced", () => {
    expect(validateActor({ id: "a", type: "agent", principalId: null, controllers: ["c"] })).toMatch(/principal/);
    expect(validateActor({ id: "a", type: "agent", principalId: "h", controllers: ["c"] })).toBeNull();
    const d = { id: "d", identityId: "h", agentId: "a", scopes: ["post"], expiresAt: 2000, maxUses: 2, uses: 0, revoked: false };
    expect(canAct(d, "post", 1000).ok).toBe(true);
    expect(canAct({ ...d, revoked: true }, "post", 1000).ok).toBe(false);
    expect(canAct(d, "spend", 1000).ok).toBe(false);
  });
});

describe("API free denials", () => {
  const base = { status: "ACTIVE" as const, scopes: ["post"], requiredScope: "post", usedInWindow: 0, quota: 100, windowResetAt: 2000, now: 1000 };
  it("structured denials: banned/scope/rate-limit", () => {
    expect(checkApiAccess(base)).toBeNull();
    expect(checkApiAccess({ ...base, status: "BANNED" })?.error).toMatchObject({ code: "AGENT_BANNED", http: 403, retry: "never" });
    expect(checkApiAccess({ ...base, scopes: [] })?.error.code).toBe("SCOPE_NOT_GRANTED");
    expect(checkApiAccess({ ...base, usedInWindow: 100 })?.error).toMatchObject({ code: "RATE_LIMITED", retryAfter: 1000 });
    expect(checkApiAccess({ ...base, status: "LIMITED", usedInWindow: 25 })?.error.code).toBe("RATE_LIMITED");
  });
});
