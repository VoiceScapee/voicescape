/**
 * Office smooth rendering + Christmas dressing (Dec 6 2026 round 2).
 *
 * Source assertions (the Phaser scene draws to a canvas, so the config
 * and the date-gating are what the suite can pin — the visual result is
 * verified in the round-2 375px phone check).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const scene = readFileSync(join(here, "OfficeScene.ts"), "utf8");
const embed = readFileSync(join(here, "..", "OfficeEmbed.tsx"), "utf8");

describe("office smooth rendering (Dec 6 2026 round 2 — pixelArt off)", () => {
  it("disables pixelArt and roundPixels in the Phaser game config", () => {
    expect(embed).toContain("pixelArt: false");
    expect(embed).toContain("roundPixels: false");
    expect(embed).not.toContain("pixelArt: true");
  });

  it("keeps the watch-only contract and the live-tip gold burst", () => {
    expect(embed).toContain("pixelArt: false");
    expect(scene).toContain("this.input.enabled = false");
    expect(scene).toContain('announce(');
    expect(scene).toContain("xmas-gold-dot");
  });
});

describe("office Christmas dressing (Dec 6 2026 round 2)", () => {
  it("is date-gated: garlands, wreaths and tree ornaments revert with the season", () => {
    expect(scene).toContain("isSeasonActive()");
    expect(scene).toContain("drawTree(");
    expect(scene).toContain("drawGarlands()");
    expect(scene).toContain("drawWreath(");
    // The dressing helpers only run inside an isSeasonActive() guard
    // (drawTree itself draws the plain tree off-season and returns
    // before the ornaments).
    expect(scene).toMatch(/if \(isSeasonActive\(\)\) \{\s*this\.drawGarlands\(\)/);
    expect(scene).toMatch(/if \(!festive\) return;/);
  });

  it("twinkles warm lights only, and stays static under reduced motion", () => {
    expect(scene).toContain("startXmasTwinkle");
    expect(scene).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
    expect(scene).toContain("0xfff7d6");
    // Warm-white/amber/gold only — no multicolor flashing.
    expect(scene).not.toContain("0xff0000");
    expect(scene).not.toContain("0x0000ff");
  });

  it("keeps the Founder label and the auto-play camera", () => {
    expect(scene).toContain("startAutoPlay");
    expect(scene).toContain("standUp");
    const data = readFileSync(join(here, "office-data.ts"), "utf8");
    expect(data).toContain("Founder");
  });
});
