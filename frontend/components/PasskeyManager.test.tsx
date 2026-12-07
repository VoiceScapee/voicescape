/**
 * PasskeyManager tests (source assertions, repo convention): enroll
 * (face/fingerprint, one tap), list with label/created/last-used,
 * remove with confirm — and the plain-words rule that a passkey-only
 * session cannot manage passkeys.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "PasskeyManager.tsx"), "utf8");
// Rendered copy in JSX is split across source lines and uses &apos; —
// normalize whitespace/entities before asserting on phrases.
const text = src.replace(/&apos;/g, "'").replace(/\s+/g, " ");

describe("PasskeyManager", () => {
  it("enrolls with one tap via the session's enrollPasskey", () => {
    expect(src).toContain("Add a passkey to this device");
    expect(src).toContain("enrollPasskey(");
    expect(src).toContain("face or fingerprint");
  });

  it("lists passkeys with label, created, and last-used", () => {
    expect(src).toContain("listPasskeys()");
    expect(src).toContain("c.label");
    expect(src).toContain("fmtDate(c.createdAt)");
    expect(src).toContain("fmtDate(c.lastUsedAt)");
  });

  it("removes only after an explicit confirm", () => {
    expect(src).toContain("Really remove this passkey?");
    expect(src).toContain("removePasskey(");
    expect(src).toContain("confirmRemove");
  });

  it("says plainly when a passkey-only session cannot manage passkeys", () => {
    expect(text).toContain("signed in with a passkey only");
    expect(text).toContain("sign in with your sign-in code or your wallet first");
    expect(src).toContain("canManage");
  });

  it("states the passkey's scope plainly: never money, never page content", () => {
    expect(text).toContain("only works on voicescape.app");
    expect(text).toContain("never move money or change your page");
  });

  it("never persists or logs a credential", () => {
    expect(src).not.toContain("localStorage");
    expect(src).not.toContain("console.log");
  });
});
