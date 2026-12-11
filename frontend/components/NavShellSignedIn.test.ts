/**
 * NavShell signed-in indicator tests (source assertions, repo pattern).
 *
 * Dec 9 2026 human polish: a signed-in user can tell at a glance they
 * are signed in — a green dot + "Signed in · @handle" in the top bar
 * (dot-only on phones so the 375px row stays logo + pulse + avatar)
 * and a dot in the desktop rail foot. Signed out → nothing: the
 * Connect-wallet / builder entry already says so.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const navSrc = readFileSync(join(here, "NavShell.tsx"), "utf8");
const globals = readFileSync(join(here, "..", "app", "globals.css"), "utf8");

describe("NavShell — persistent signed-in indicator", () => {
  it("reads the session (wallet, code, or passkey) from useSession", () => {
    expect(navSrc).toContain('import { SignInButton, useSession } from "@/lib/session"');
    expect(navSrc).toContain("isAuthenticated, codeUsername, passkeyUsername");
  });

  it("shows the indicator only while signed in, in the top bar and the rail foot", () => {
    expect(navSrc).toContain("SignedInBadge");
    expect(navSrc).toContain("{isAuthenticated && (");
    expect(navSrc).toContain("<SignedInBadge username={signedInName} account={account} />");
    expect(navSrc).toContain("<SignedInBadge username={signedInName} account={account} compact />");
  });

  it("names the signed-in handle — code/passkey username first, else the wallet's page name", () => {
    expect(navSrc).toContain("codeUsername ??");
    expect(navSrc).toContain("passkeyUsername ??");
    expect(navSrc).toContain("Signed in · {label}");
    expect(navSrc).toContain("Signed in as ${label}");
  });

  it("signed out renders nothing — the Connect-wallet entry already says so", () => {
    expect(navSrc).toContain("if (!label) return null;");
  });

  it("the words hide below 768px so the 375px top bar stays logo + pulse + avatar", () => {
    expect(globals).toContain(".vs-signed-in-label");
    expect(globals).toMatch(
      /@media \(max-width: 767px\) \{[^}]*\.vs-signed-in-label \{\s*display: none;/,
    );
  });
});
