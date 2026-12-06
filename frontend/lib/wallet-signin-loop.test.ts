/**
 * Wallet sign-in loop regression (Dec 6 2026): every blockpage → home
 * trip popped HashPack for a re-sign, then repeated. Root cause, three
 * parts: (1) WalletConnect auto-fired session.signIn() 1.5s after every
 * mount with a connected-but-unsigned wallet; (2) the session layer
 * wiped the stored session whenever the connected wallet differed — a
 * wallet switch, or the same ECDSA wallet reporting its alias EVM
 * address (0x30c6…) instead of 0.0.x; (3) NavShell unmounts on
 * blockpages, so every return home reset the once-per-mount guard.
 * A failed sign wiped the session too, re-arming the next popup.
 *
 * The fix: sign-in is explicit-only (tap "Sign in"), a stored session
 * is never wiped on wallet mismatch, and a failed/cancelled re-sign
 * restores the session the user already had.
 *
 * Repo convention: source assertions (no DOM in this suite).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const walletSrc = readFileSync(
  new URL("../components/WalletConnect.tsx", import.meta.url),
  "utf8",
);
const sessionSrc = readFileSync(new URL("./session.tsx", import.meta.url), "utf8");

describe("wallet sign-in loop — no unsolicited signature prompt", () => {
  it("WalletConnect has no auto-sign effect left", () => {
    expect(walletSrc).not.toContain("autoSignFor");
    expect(walletSrc).not.toContain("autoSignArmed");
    expect(walletSrc).not.toContain("skipAutoSignIn");
    // The auto-sign fired as a bare void call from a timeout; the only
    // signIn() calls left are the explicit user taps (awaited).
    expect(walletSrc).not.toContain("void session.signIn()");
    expect(walletSrc).toContain("await session.signIn(adapterId);");
    expect(walletSrc).toContain("await session.signIn();");
  });

  it("sign-in stays available as an explicit tap", () => {
    expect(walletSrc).toContain("onClick={handleSignIn}");
    expect(walletSrc).toContain('t("wallet.signIn")');
    // Funnel telemetry for a wallet connection survives — no prompt
    // attached, just the aggregate counter.
    expect(walletSrc).toContain('recordConversionEvent("wallet_connected")');
  });

  it("the wallet picker closes on route change", () => {
    expect(walletSrc).toContain("usePathname");
    expect(walletSrc).toContain("}, [pathname]);");
    expect(walletSrc).toContain("setShowOptions(false);");
  });
});

describe("wallet sign-in loop — a stored session is never wiped on mismatch", () => {
  it("the account-sync effect no longer wipes on a different wallet", () => {
    expect(sessionSrc).not.toContain(
      "A different wallet connected — the old session belongs to someone else.",
    );
    expect(sessionSrc).toContain("NEVER wiped here");
    // Combined deploy (Dec 6): the claim-code credential authenticates
    // alongside the wallet session — a stored wallet session still means
    // authenticated whatever the wallet reports (bearer-token semantics),
    // and a code session alone authenticates too.
    expect(sessionSrc).toContain(
      'stored || codeOk ? "authenticated" : account ? "connected" : "anonymous"',
    );
  });

  it("a failed or cancelled re-sign restores the prior session", () => {
    expect(sessionSrc).toContain("const priorSession = sessionRef.current;");
    expect(sessionSrc).toContain("setSessionBoth(priorSession);");
  });

  it("sign-in still canonicalises the wallet address for the new session", () => {
    expect(sessionSrc).toContain("canonicalAddress(activeAccount)");
  });
});
