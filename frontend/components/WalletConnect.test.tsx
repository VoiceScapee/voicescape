/**
 * Lost-response fix — wallet panel (source assertions, repo convention).
 * The Dec 7 "wallet box that never closes" survived exactly in the
 * signing state; these tests pin the panel so it can always be
 * dismissed, always offers an exit, and shows the lost / deep-link /
 * resumed states.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "WalletConnect.tsx"), "utf8");

describe("D — panel dismissible while signing", () => {
  it("dismissal is not gated on signing anymore", () => {
    expect(src).toContain("const canDismiss = true;");
    expect(src).not.toContain("const canDismiss = !signing;");
  });

  it("the collapsed pill shows the signing state", () => {
    expect(src).toContain("signing…");
    expect(src).toMatch(/\{shortAccount\(account\)\}[\s\S]*?\{signing \? " · signing…" : ""\}/);
  });

  it("the pill re-expands to the full panel (Cancel / Check again / fresh request)", () => {
    expect(src).toContain("onClick={expandPanel}");
  });
});

describe("A — lost response offers a fresh request", () => {
  it("shows the lost copy and a fresh-request button, not Check again", () => {
    expect(src).toContain("SIGN_LOST_COPY");
    expect(src).toContain("Send a fresh request");
    expect(src).toContain("onFreshRequest");
    // When lost, Check again is replaced — the lost branch renders
    // instead of the waiting branch.
    expect(src).toMatch(/\{lost \? \(/);
  });

  it("Cancel stays available while signing", () => {
    expect(src).toContain("onCancel");
    expect(src).toMatch(/>\s*Cancel\s*</);
  });
});

describe("C — deep-link failure is visible in the panel", () => {
  it("renders the plain failure copy while signing", () => {
    expect(src).toContain("DEEP_LINK_FAILED_COPY");
    expect(src).toContain("deepLinkFailed");
  });
});

describe("B — resumed attempt from a previous load", () => {
  it("offers a fresh request and a dismiss for a resumed attempt", () => {
    expect(src).toContain("resumedPendingSign");
    expect(src).toContain("dismissResumedPendingSign");
    expect(src).toContain("didn&apos;t finish");
  });
});
