/**
 * ChainPulseStats tests (source assertions, repo convention).
 *
 * The LIVE badge belongs only to the two mirror-node numbers
 * (blockpages registered, tips settled). The 98% creator share is a
 * fixed constant, not a live read — it never wears the badge — and no
 * badge shows while a number is still loading ("—" is not a live
 * number). Dec 9 2026 honest-live fix.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "ChainPulseStats.tsx"), "utf8");

describe("ChainPulseStats — LIVE badge only on mirror-node numbers", () => {
  it("gives the badge to pages + tips, never to the static 98%", () => {
    // The two mirror-node stats pass live; the share stat does not.
    expect(src).toContain('labelKey="landing.pulsePages"');
    expect(src).toContain('labelKey="landing.pulseTips"');
    expect(src).toContain('labelKey="landing.pulseShare"');
    const liveProps = src.match(/\n\s*live\n/g) ?? [];
    // Exactly two bare `live` props — pages and tips. The 98% Stat
    // carries no live prop at all.
    expect(liveProps).toHaveLength(2);
    expect(src).not.toMatch(/labelKey="landing\.pulseShare"[\s\S]{0,80}?live/);
  });

  it("hides the badge while a number is still loading", () => {
    expect(src).toContain("live && !loading");
  });

  it("still hides the whole strip on error, never fabricating numbers", () => {
    expect(src).toContain("if (failed) return null;");
    expect(src).toContain("setFailed(true)");
  });
});
