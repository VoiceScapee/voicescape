import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  issueSquidAttributionToken, resolveSquidIntegratorId,
  squidAttributionConfigured, verifySquidAttributionToken,
} from "./squid-attribution";

beforeEach(() => {
  process.env.SQUID_INTEGRATOR_ID = "fake-id";
  process.env.SQUID_ATTRIBUTION_HMAC_SECRET = "test-secret-at-least-32-characters-long";
});
afterEach(() => { delete process.env.SQUID_INTEGRATOR_ID; delete process.env.SQUID_ATTRIBUTION_HMAC_SECRET; });

describe("squid attribution", () => {
  it("issues and verifies a short-lived token without exposing the ID", () => {
    const issued = issueSquidAttributionToken("0xAAA", "0xBBB", 1_000_000)!;
    expect(issued.token).not.toContain("fake-id");
    expect(verifySquidAttributionToken(issued.token, 1_001_000)).not.toBeNull();
    expect(resolveSquidIntegratorId(issued.token, 1_001_000)).toBe("fake-id");
  });
  it("rejects expired, tampered, and wrong-secret tokens", () => {
    const issued = issueSquidAttributionToken("0xAAA", "0xBBB", 1_000_000)!;
    expect(verifySquidAttributionToken(issued.token, 1_000_000 + 11 * 60_000)).toBeNull();
    expect(verifySquidAttributionToken(issued.token + "x", 1_001_000)).toBeNull();
    process.env.SQUID_ATTRIBUTION_HMAC_SECRET = "rotated-secret-at-least-32-characters-x";
    expect(verifySquidAttributionToken(issued.token, 1_001_000)).toBeNull();
  });
  it("unconfigured env issues nothing", () => {
    delete process.env.SQUID_INTEGRATOR_ID;
    expect(squidAttributionConfigured()).toBe(false);
    expect(issueSquidAttributionToken("0xAAA", "0xBBB")).toBeNull();
  });
});
