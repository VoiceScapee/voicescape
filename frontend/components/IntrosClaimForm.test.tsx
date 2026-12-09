/**
 * IntrosClaimForm — "Link intro" touch target (source assertions, repo
 * convention): the claim-code form's submit button must meet the 44px
 * mobile touch-target bar (Meta design standard / WCAG AA).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "IntrosClaimForm.tsx"), "utf8");

describe("IntrosClaimForm", () => {
  it("keeps the 'Link intro' button at a 44px touch target", () => {
    // Dec 9 2026 touch-target pass: the button was padding 10px 20px,
    // fontSize 14, no minHeight (~36–42px tall). Slice the button's
    // own style block so a minHeight elsewhere cannot satisfy this.
    const labelAt = src.indexOf("Link intro");
    expect(labelAt).toBeGreaterThan(-1);
    const buttonAt = src.lastIndexOf("<button", labelAt);
    const style = src.slice(buttonAt, labelAt);
    expect(style).toContain("minHeight: 44");
  });

  it("keeps the claim-code copy unchanged", () => {
    expect(src).toContain("Link intro");
    expect(src).toContain("Claim code, e.g. AB12-CD34");
  });
});
