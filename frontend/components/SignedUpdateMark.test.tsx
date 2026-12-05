/**
 * SignedUpdateMark tests (source assertions, repo convention).
 *
 * The visitor-facing mark for a signed off-chain update must be
 * honest and checkable: it proves the page owner signed this content
 * — not that the content is good — and it shows what was signed (the
 * exact message and signature) so a visitor can verify it themselves
 * against the owner's public key, instead of trusting the badge.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "SignedUpdateMark.tsx"), "utf8");

describe("SignedUpdateMark", () => {
  it("shows a signed-update pill", () => {
    expect(src).toMatch(/>\s*✓ SIGNED UPDATE\s*</);
  });

  it("says plainly what the mark does and does not prove", () => {
    expect(src).toContain("it proves the owner approved this content");
    expect(src).toContain("not that the content is good");
  });

  it("exposes what was signed for independent verification", () => {
    // The exact message and the full signature render in the panel —
    // a visitor needs both to check the signature against the owner's
    // public key on the mirror node.
    expect(src).toContain("{summary.message}");
    expect(src).toContain("{summary.signature}");
    expect(src).toContain("{summary.signerAccountId");
    expect(src).toContain("{summary.cid");
    expect(src).toContain("{summary.nonce");
  });

  it("tells the visitor how to check it themselves", () => {
    expect(src).toContain("Check it yourself");
    expect(src).toContain("mirror node");
  });

  it("never links raw JSON — the checkable facts are on the page", () => {
    // Brandon's Nov 28 rule: an API link a human might open must read
    // in plain words, not raw JSON. The mark shows the facts itself.
    expect(src).not.toContain("/signed-update");
    expect(src).not.toContain("href=");
  });
});
