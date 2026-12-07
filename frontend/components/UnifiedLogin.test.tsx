/**
 * Unified login (Variant B) — session layer tests (source assertions,
 * repo convention): passkey session storage, the new context methods,
 * the wallet-wins effective session, the SignInButton menu, and the
 * /account page + More-sheet surfacing.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const sessionSrc = readFileSync(join(here, "..", "lib", "session.tsx"), "utf8");
const messageSrc = readFileSync(join(here, "..", "lib", "session-message.ts"), "utf8");
const accountSrc = readFileSync(join(here, "..", "app", "account", "page.tsx"), "utf8");
const navSrc = readFileSync(join(here, "NavShell.tsx"), "utf8");
const builderSrc = readFileSync(join(here, "..", "app", "builder", "page.tsx"), "utf8");

describe("session-message — passkey sessions", () => {
  it("accepts authMethod passkey on StoredSession and createSession", () => {
    expect(messageSrc).toContain('"wallet" | "code" | "passkey"');
    expect(messageSrc).toContain('args.authMethod === "code" || args.authMethod === "passkey"');
  });
});

describe("session — passkey storage", () => {
  it("keeps the passkey session under its own key, never mixed with wallet or code", () => {
    expect(sessionSrc).toContain('PASSKEY_SESSION_STORAGE_KEY = "vs-passkey-session-v1"');
    expect(sessionSrc).toContain("readStoredPasskey");
    expect(sessionSrc).toContain("writeStoredPasskey");
    expect(sessionSrc).toContain('session?.authMethod === "passkey"');
  });

  it("restores the passkey session on mount and on route change", () => {
    expect(sessionSrc).toContain("readStoredPasskey()");
    expect(sessionSrc).toContain("passkeyOk");
  });
});

describe("session — new context methods", () => {
  it("exposes the passkey session and every Variant B method", () => {
    for (const name of [
      "passkeySession",
      "passkeyUsername",
      "signInWithPasskey",
      "signUpWithCode",
      "recoverWithCode",
      "enrollPasskey",
      "listPasskeys",
      "removePasskey",
      "signOutPasskey",
      "signOutEverywhere",
      "attachWallet",
      "refreshSession",
    ]) {
      expect(sessionSrc).toContain(name);
    }
  });

  it("signs in with a passkey via WebAuthn options → startAuthentication → verify", () => {
    expect(sessionSrc).toContain("/api/auth/passkeys/authenticate/options");
    expect(sessionSrc).toContain("startAuthentication");
    expect(sessionSrc).toContain("/api/auth/passkeys/authenticate/verify");
    expect(sessionSrc).toContain("assertionResponse");
  });

  it("enrolls a passkey via options → startRegistration → verify", () => {
    expect(sessionSrc).toContain("/api/auth/passkeys/register/options");
    expect(sessionSrc).toContain("startRegistration");
    expect(sessionSrc).toContain("/api/auth/passkeys/register/verify");
    expect(sessionSrc).toContain("attestationResponse");
  });

  it("signs up with a code and recovers with a recovery code, per the contract", () => {
    expect(sessionSrc).toContain("/api/auth/code/signup");
    expect(sessionSrc).toContain("/api/auth/code/recover");
    expect(sessionSrc).toContain("recoveryCodes");
  });

  it("refreshes best-effort within 7 days of expiry, silently on failure", () => {
    expect(sessionSrc).toContain("/api/auth/code/refresh");
    expect(sessionSrc).toContain("REFRESH_WITHIN_MS");
    expect(sessionSrc).toContain("silent");
  });

  it("signs out everywhere and attaches a wallet via the contract routes", () => {
    expect(sessionSrc).toContain("/api/auth/code/signout-everywhere");
    expect(sessionSrc).toContain("/api/auth/code/attach-wallet");
    expect(sessionSrc).toContain("walletToken");
  });

  it("removes a passkey only with a code or wallet token — passkey-only gets plain words", () => {
    expect(sessionSrc).toContain("/api/auth/passkeys/remove");
    expect(sessionSrc).toContain("passkeyManagerToken");
    expect(sessionSrc).toContain("signed in with a passkey only");
  });

  it("reads the passkey list under `passkeys` (the live shape), tolerating `credentials`", () => {
    expect(sessionSrc).toContain("json as { passkeys?: unknown; credentials?: unknown }");
    expect(sessionSrc).toContain("?.passkeys");
  });

  it("reads the post-remove count back with a fresh list — the server returns no count", () => {
    expect(sessionSrc).toContain("const remaining = await listPasskeys();");
    expect(sessionSrc).toContain("return remaining.length;");
  });

  it("handles attach-wallet's signInAgain: the pre-bind token is dead, sign in once more", () => {
    expect(sessionSrc).toContain("signInAgain");
    expect(sessionSrc).toContain("Tokens minted before the bind stop verifying");
  });
});

describe("session — effective session and safety rules", () => {
  it("effective session is wallet, then passkey, then code", () => {
    expect(sessionSrc).toContain("session ?? passkeySession ?? codeSession");
  });

  it("rejects seed-phrase-shaped input in code and recovery paths, never sends it", () => {
    expect(sessionSrc).toContain("assertNotSeedPhrase");
    expect(sessionSrc).toContain("recovery phrase (12 or 24 words)");
  });

  it("never logs a code or recovery code", () => {
    expect(sessionSrc).not.toMatch(/console\.log\([^)]*(code|recovery)/i);
    expect(sessionSrc).not.toContain("localStorage.setItem(CODE_SESSION_STORAGE_KEY, code");
  });

  it("keeps the wallet sign-in, code sign-in, and sign-outs intact", () => {
    expect(sessionSrc).toContain("signInWithCode");
    expect(sessionSrc).toContain("signOutCode");
    expect(sessionSrc).toContain("/api/auth/code/logout");
    expect(sessionSrc).toContain("/api/auth/passkeys/logout");
  });
});

describe("SignInButton menu", () => {
  it("gains passkey sign-in, create-an-account, and recovery-code paths", () => {
    expect(sessionSrc).toContain("Sign in with passkey");
    expect(sessionSrc).toContain("Create an account");
    expect(sessionSrc).toContain("Use a recovery code");
  });

  it("shows signup/recovery secrets on the display-once screen", () => {
    expect(sessionSrc).toContain("DisplayOnceCodes");
    expect(sessionSrc).toContain("setDisplayOnce");
  });

  it("carries the never-ask line on the code form", () => {
    expect(sessionSrc).toContain("Voicescape will never ask for your sign-in code.");
    expect(sessionSrc).toContain("Only enter your code on voicescape.app");
  });
});

describe("account page and surfacing", () => {
  it("gates /account behind RequireSession and renders the card + passkey manager", () => {
    expect(accountSrc).toContain("RequireSession");
    expect(accountSrc).toContain("SigninCodeCard");
    expect(accountSrc).toContain("PasskeyManager");
    expect(accountSrc).toContain('showPasskeys={false}');
  });

  it("resolves the handle from the code/passkey session, and asks a wallet-only user", () => {
    expect(accountSrc).toContain("codeUsername ?? passkeyUsername");
    expect(accountSrc).toContain("doesn&apos;t carry a page name");
  });

  it("links /account from the More sheet's Community group", () => {
    expect(navSrc).toContain('{ href: "/account", title: "Account"');
    expect(navSrc).toContain('"/forum", "/messages", "/following", "/account", "/intros"');
  });

  it("builder publish success auto-issues the code through the existing card", () => {
    expect(builderSrc).toContain("<SigninCodeCard username={pendingPage} autoIssue />");
  });
});
