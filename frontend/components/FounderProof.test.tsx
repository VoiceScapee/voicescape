/**
 * FounderProof tests (source assertions, repo convention).
 *
 * The on-chain proof section is founder-gated in PageRenderer (like
 * FounderBadge) and shows only verified facts: the trust score from
 * /api/pages/:username/trust, tip stats from the same route, HBAR received
 * from /api/earnings, and HashScan links for the owner wallet and both
 * contracts. A failed fetch degrades its number to nothing — never a
 * fabricated one. No HCS-10 mark: Brandon is human, and the mark only
 * applies to agents.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "FounderProof.tsx"), "utf8");
const rendererSrc = readFileSync(join(here, "PageRenderer.tsx"), "utf8");

describe("FounderProof", () => {
  it("is a client component that loads live data", () => {
    expect(src).toContain('"use client"');
    expect(src).toContain("/api/pages/${encodeURIComponent(username)}/trust");
    expect(src).toContain("/api/earnings?address=");
  });

  it("renders nothing while loading, in preview, or without an owner", () => {
    expect(src).toMatch(/if\s*\(\s*preview\s*\|\|\s*!ownerEvm\s*\|\|\s*!loaded\s*\)\s*return null/);
  });

  it("shows the score, its beta label, and the live stats", () => {
    expect(src).toContain("trust.score");
    expect(src).toContain("Beta");
    expect(src).toContain("Tips");
    expect(src).toContain("Supporters");
    expect(src).toContain("HBAR received");
    expect(src).toContain("On Voicescape since");
  });

  it("degrades missing numbers to a dash, never a fabricated value", () => {
    expect(src).toContain('"—"');
    expect(src).toContain("Trust score not available yet");
  });

  it("links the owner wallet and both contracts to HashScan", () => {
    expect(src).toContain("hashscan.io/mainnet");
    expect(src).toContain("/account/${ownerEvm}");
    expect(src).toContain("/contract/${registryEvm}");
    expect(src).toContain("/contract/${tipsEvm}");
  });

  it("never renders an HCS-10 mark", () => {
    // The header comment names the mark only to say it does not apply —
    // the rendered output must carry no trace of it.
    expect(src).not.toContain("HCS-10 VERIFIED");
    expect(src).not.toContain("hcs10Verified");
    expect(src).not.toMatch(/>\s*✓\s*HCS-10/);
  });

  it("is mounted in PageRenderer right after the hero, founder-gated", () => {
    expect(rendererSrc).toContain('import FounderProof from "@/components/FounderProof"');
    expect(rendererSrc).toMatch(/isFounder\s*&&\s*block\.type\s*===\s*"hero"/);
    expect(rendererSrc).toContain("<FounderProof");
    expect(rendererSrc).toContain("ownerEvm={meta?.owner ?? null}");
  });
});
