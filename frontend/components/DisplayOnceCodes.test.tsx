/**
 * DisplayOnceCodes tests (source assertions, repo convention): the
 * display-once screen must show the code grouped with a copy button,
 * the 8 recovery codes with copy-all, and the plain-words warnings —
 * and must never persist or log a code.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "DisplayOnceCodes.tsx"), "utf8");
// Rendered copy in JSX is split across source lines and uses &apos; —
// normalize whitespace/entities before asserting on phrases.
const text = src.replace(/&apos;/g, "'").replace(/\s+/g, " ");

describe("DisplayOnceCodes", () => {
  it("shows the code big and grouped with a copy button", () => {
    expect(src).toContain("groupSigninCode");
    expect(src).toContain("XXXX-XXXX-XXXX-XXXX");
    expect(src).toContain("Copy code");
  });

  it("shows the recovery codes with a copy-all button", () => {
    expect(src).toContain("recoveryCodes");
    expect(src).toContain("Copy all recovery codes");
    expect(src).toContain("each works once");
  });

  it("carries the plain-words warnings from the design (§5.3/§6a/§9)", () => {
    expect(text).toContain("shown once, never again");
    expect(text).toContain("never screenshot this");
    expect(text).toContain("This is NOT your wallet key, NOT a seed phrase, NOT a private key");
    expect(text).toContain("only on voicescape.app");
    expect(text).toContain("Voicescape will never ask for your sign-in code.");
  });

  it("never persists or logs a code", () => {
    // The header comment names localStorage/cookies only to forbid
    // them — assert on actual storage calls, not the words.
    expect(src).not.toContain("localStorage.setItem");
    expect(src).not.toContain("localStorage.getItem");
    expect(src).not.toContain("sessionStorage");
    expect(src).not.toContain("document.cookie");
    expect(src).not.toContain("console.log");
  });

  it("is 375px-safe: the code wraps and buttons wrap", () => {
    expect(src).toMatch(/wordBreak:\s*"break-all"/);
    expect(src).toContain("overflowWrap");
    expect(src).toContain("flexWrap");
  });

  it("ends on an explicit save confirmation, not an auto-dismiss", () => {
    expect(text).toContain("I've saved them");
    expect(src).not.toContain("setTimeout(() => onDone");
  });
});
