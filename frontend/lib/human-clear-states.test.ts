/**
 * Human-clear states (Dec 6 2026, Brandon: "a human can't really
 * understand what is happening, make it clear").
 *
 * Source assertions for the plain-words rewrite of the sign-in, loading,
 * error and preview states. Every state must say what is happening, what
 * the user should do, and what happens next — with no jargon a human
 * can't act on ("relay", "pairing", "sign request", "on-chain resolve",
 * "session"). If a state needs jargon to be accurate, the state is
 * wrong, not the user.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const sessionSrc = readFileSync(new URL("./session.tsx", import.meta.url), "utf8");
const walletConnectSrc = readFileSync(
  new URL("../components/WalletConnect.tsx", import.meta.url),
  "utf8",
);
const blockpageSrc = readFileSync(
  new URL("../app/[username]/BlockpageClient.tsx", import.meta.url),
  "utf8",
);
const errorSrc = readFileSync(new URL("../app/error.tsx", import.meta.url), "utf8");
const builderSrc = readFileSync(new URL("../app/builder/page.tsx", import.meta.url), "utf8");
const walletSrc = readFileSync(new URL("./wallet.tsx", import.meta.url), "utf8");
const dictionariesSrc = readFileSync(
  new URL("./i18n/dictionaries.ts", import.meta.url),
  "utf8",
);

describe("human-clear sign-in states", () => {
  it("the sign timeout says what happened and what to do, in plain words", () => {
    expect(sessionSrc).toContain(
      "We stopped waiting — your approval in your wallet app may still count. Tap Check again, or try again.",
    );
    expect(sessionSrc).not.toContain("Your wallet didn't answer the sign request");
    expect(sessionSrc).not.toContain("sign request — try again");
    // Dec 7 2026 race fix: the old copy claimed the wallet never
    // answered; the request was still alive and a late approval was
    // discarded. The timeout is now a waiting state, not a failure.
    expect(sessionSrc).not.toContain("No answer from your wallet yet");
  });

  it("no sign-in copy says 'Check your wallet' with no action", () => {
    expect(sessionSrc).not.toContain("Check your wallet");
    expect(walletConnectSrc).not.toContain("Check your wallet");
    expect(sessionSrc).toContain("Waiting for approval…");
  });

  it("the connected panel says what is done and what is next, without steps or 'sign the login'", () => {
    expect(walletConnectSrc).toContain("Wallet connected (");
    expect(walletConnectSrc).toContain("Now approve the sign-in in your wallet");
    expect(walletConnectSrc).toContain("Waiting for your approval in your wallet app…");
    expect(walletConnectSrc).not.toContain("Step 1 — wallet connected");
    expect(walletConnectSrc).not.toContain("Step 2 — sign the login request");
    expect(walletConnectSrc).not.toContain("Step 2 — check your wallet");
  });

  it("the waiting state tells the user what to do and that it costs nothing", () => {
    expect(walletConnectSrc).toContain("Waiting for your approval in your wallet app…");
    expect(walletConnectSrc).toContain("Open your wallet and tap Approve");
    expect(walletConnectSrc).toContain("no payment, no fee");
    expect(walletConnectSrc).not.toContain("just a signature, no transaction, no fee");
  });
});

describe("human-clear connect / connecting states", () => {
  it("the entry button says 'Wallet', not 'Connect' (Dec 15 CTA consolidation: Sign in free is the one primary sign-in)", () => {
    expect(dictionariesSrc).toContain('"wallet.signInWithWallet": "Wallet"');
    expect(walletConnectSrc).toContain('t("wallet.signInWithWallet")');
  });

  it("a connecting button explains what it is waiting for and what to do", () => {
    expect(walletConnectSrc).toContain(
      "Waiting for your wallet — open the wallet app and approve the connection.",
    );
    expect(walletConnectSrc).toContain("Checking whether you&apos;re still signed in…");
    // The label itself stays "Connecting…" — the words underneath do the explaining.
    expect(walletConnectSrc).toContain('t("wallet.connecting")');
  });

  it("a failed boot restore says so instead of silently reverting", () => {
    expect(walletSrc).toContain(
      "We couldn't reach your wallet just now — nothing was signed in. Tap Sign in to try again.",
    );
    expect(walletSrc).toContain('pairingOutcome === "failed"');
    // Clean absence stays silent: nothing was lost, nothing to explain.
    expect(walletSrc).toContain(
      'pairingOutcome = outcome.status === "failed" && !pairing ? "failed" : "absent"',
    );
  });
});

describe("human-clear page states", () => {
  it("the blockpage loader says it is loading the page, not resolving on-chain", () => {
    expect(blockpageSrc).toContain("Loading");
    expect(blockpageSrc).toContain("Finding it and putting it together");
    expect(blockpageSrc).not.toContain("Resolving <span");
    expect(blockpageSrc).not.toContain("Hedera couldn't be reached");
  });

  it("the error boundary says the page didn't load, on our side", () => {
    expect(errorSrc).toContain("This page didn&apos;t load");
    expect(errorSrc).not.toContain("Something broke on this page");
    expect(errorSrc).not.toContain("unexpected error");
  });

  it("preview mode still names itself and says signing in costs nothing", () => {
    expect(builderSrc).toContain("Preview mode");
    expect(builderSrc).toContain("Signing in costs nothing");
  });
});
