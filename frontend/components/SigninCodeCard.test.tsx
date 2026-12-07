/**
 * SigninCodeCard tests (source assertions, repo convention): the card
 * keeps its wallet issue/rotate/revoke flow, gains the account surface
 * (recovery count + new set, passkeys, wallet attach, sign-out
 * everywhere, audit), and the wording is voicescape.app everywhere.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "SigninCodeCard.tsx"), "utf8");

describe("SigninCodeCard — wording", () => {
  it("says voicescape.app, never voicescape.vercel.app", () => {
    expect(src).toContain("voicescape.app");
    expect(src).not.toContain("voicescape.vercel.app");
  });

  it("keeps the plain-words NOT-a-key warning", () => {
    expect(src).toContain("This is NOT your wallet key, NOT a seed phrase, NOT a private key");
  });

  it("states the code can never sign a page update", () => {
    expect(src).toContain("can never sign a page update");
  });
});

describe("SigninCodeCard — wallet flow kept", () => {
  it("still issues, rotates, and revokes by wallet proof", () => {
    expect(src).toContain('"/api/auth/code/issue"');
    expect(src).toContain('"/api/auth/code/rotate"');
    expect(src).toContain('"/api/auth/code/revoke"');
    expect(src).toContain("Get your sign-in code");
    expect(src).toContain("Rotate code");
    expect(src).toContain("Revoke code");
  });

  it("shows the fresh code through DisplayOnceCodes, not its own box", () => {
    expect(src).toContain("DisplayOnceCodes");
    expect(src).not.toContain("Your sign-in code — shown once, never again");
  });

  it("says the new code replaces the old one when rotated", () => {
    expect(src).toContain("This replaces your old code");
  });
});

describe("SigninCodeCard — account surface", () => {
  it("reads the account endpoint for both wallet and code/passkey sessions", () => {
    expect(src).toContain("/api/auth/code/account");
    expect(src).toContain("/api/auth/code/account?username=");
  });

  it("derives hasCode from codeVersion — the account endpoint sends no hasCode flag", () => {
    expect(src).toContain('hasCode: typeof data.codeVersion === "number"');
    expect(src).toContain("lastRecoveryUse");
    expect(src).not.toContain("lastUsedAt");
  });

  it("shows recovery-codes-remaining with a make-a-new-set path", () => {
    expect(src).toContain("Recovery codes left");
    expect(src).toContain("recoveryCodesRemaining");
    expect(src).toContain("Make a new set");
    expect(src).toContain("recoveryCode: code");
  });

  it("renders the passkey section and the audit view", () => {
    expect(src).toContain("PasskeyManager");
    expect(src).toContain("Recent activity");
    expect(src).toContain("account.audit");
  });

  it("offers wallet attach when no wallet is bound, and sign-out-everywhere", () => {
    expect(src).toContain("Link a wallet");
    expect(src).toContain("attachWallet()");
    expect(src).toContain("Sign out everywhere");
    expect(src).toContain("signOutEverywhere()");
  });

  it("lets a code/passkey session manage the account instead of a dead end", () => {
    expect(src).toContain("accountSession");
    expect(src).not.toContain("sign in with your wallet to manage this page's code.");
  });

  it("auto-issues once after publish when asked (builder)", () => {
    expect(src).toContain("autoIssue");
    expect(src).toContain("autoIssueAttempted");
  });
});
