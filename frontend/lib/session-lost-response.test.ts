/**
 * Lost-response fix — session provider wiring (source assertions, repo
 * convention). The async sign-in flow itself is exercised on Brandon's
 * phone (§6 of the diagnosis); these tests pin the wiring so a later
 * edit can't silently drop the recovery paths.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "session.tsx"), "utf8");

describe("A — foreground rewake + re-check while signing", () => {
  it("rewakes the relay on foreground return while a sign is in flight", () => {
    expect(src).toContain("await rewakeHederaPairing()");
    // The listener acts while status is "signing" — both the first wait
    // and the waiting state — not only when waiting.
    expect(src).toMatch(/if \(statusRef\.current !== "signing"\) return;/);
  });

  it("counts a still-unsettled promise toward lost after the grace", () => {
    expect(src).toContain("LOST_SIGN_GRACE_MS");
    expect(src).toContain("noteStillWaitingRecheck()");
  });

  it("declares the response lost at the limit and offers a fresh request", () => {
    expect(src).toContain("shouldDeclareSignLost(count)");
    expect(src).toContain("SIGN_LOST_COPY");
    expect(src).toContain("requestFreshSignIn");
  });

  it("a fresh request supersedes the lost attempt instead of re-reading it", () => {
    expect(src).toMatch(/if \(signInLostRef\.current\) \{[\s\S]*?pendingWalletSignRef\.current = null;/);
    expect(src).toContain("return await signIn();");
  });
});

describe("B — pending sign attempt persists across reloads", () => {
  it("writes the attempt when the request is sent", () => {
    expect(src).toContain("writePendingSignAttempt({ accountId, adapterId, message, nonce, startedAt: Date.now() })");
  });

  it("clears the persisted attempt on success, cancel, and failure", () => {
    const occurrences = src.match(/clearPendingSignAttempt\(\);/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(4);
  });

  it("resumes a persisted attempt on boot instead of dropping it", () => {
    expect(src).toContain("readPendingSignAttempt()");
    expect(src).toContain("setResumedPendingSign(persistedAttempt)");
    expect(src).toContain("pending-resumed");
  });
});

describe("C — deep-link failures are observable", () => {
  it("checks the deep-link return value at every fire site", () => {
    const checks = src.match(/const opened = openWalletForSignRequest\(/g) ?? [];
    expect(checks.length).toBe(3);
  });

  it("reports the failure reason to the outcome log", () => {
    expect(src).toContain("getWalletDeepLinkFailureReason(");
    expect(src).toContain('"deep-link-failed"');
  });

  it("surfaces the failure in state for the panel", () => {
    expect(src).toContain("setDeepLinkFailed(true)");
    expect(src).toContain("deepLinkFailed,");
  });
});

describe("E — sign-in outcome instrumentation", () => {
  it("logs request sent, response received, rewake, and first-wait timeout", () => {
    for (const step of [
      '"request-sent"',
      '"response-received"',
      '"rewake"',
      '"first-wait-timeout"',
      '"response-lost"',
      '"fresh-request"',
    ]) {
      expect(src).toContain(step);
    }
  });
});

describe("frozen mechanics untouched", () => {
  it("sign-in stays explicit-only (no auto-sign)", () => {
    expect(src).not.toMatch(/useEffect\(\(\) => \{\s*void signIn\(\)/);
  });

  it("the stored session is still a bearer token, never wiped on wallet mismatch", () => {
    expect(src).toContain("a stored session is a bearer token and stays valid");
  });
});
