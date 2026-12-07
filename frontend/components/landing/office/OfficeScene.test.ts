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

describe("office unique looks (Dec 6 2026 — one silhouette + one prop per agent)", () => {
  it("draws one role prop per agent and a mini-block on Danny's desk", () => {
    expect(scene).toContain("drawDeskProp(");
    expect(scene).toContain("drawMiniBlock(");
    expect(scene).toContain('"mini-block"');
    expect(scene).toContain('"stamp"');
    expect(scene).toContain('"console"');
    expect(scene).toContain('"megaphone"');
    expect(scene).toContain('"magnifier"');
    expect(scene).toContain('"clapperboard"');
    expect(scene).toContain('"mic"');
    // Danny's block carries his name; the trust mark arrives live.
    expect(scene).toContain("setDannyTrust(");
    expect(scene).toContain("dannyBlockTrust");
    // The Founder's 1.1× scale touches the figure container only —
    // plates and bubbles stay unscaled.
    expect(scene).toContain("fig.setScale(agent.spriteScale)");
    expect(scene).toContain("figure: fig");
  });

  it("the React host links Danny's blockpage and feeds the live trust score", () => {
    expect(embed).toContain('href="/danny"');
    expect(embed).toContain("/api/pages/danny/trust");
    expect(embed).toContain("setDannyTrust(");
    // Watch-only holds: no new input, no taps in the canvas.
    expect(scene).toContain("this.input.enabled = false");
  });
});

describe("office LPC sprite swap (Dec 7 2026 — atlas figures replace rectangles)", () => {
  it("preloads one atlas + one anim JSON per atlas agent from /office/lpc/", () => {
    expect(scene).toContain("preload(): void");
    expect(scene).toContain("this.load.atlas(agent.atlasKey");
    expect(scene).toContain("`/office/lpc/${agent.atlasKey}.png`");
    expect(scene).toContain("`/office/lpc/${agent.atlasKey}.json`");
    expect(scene).toContain("this.load.json(`${agent.atlasKey}-anim`");
    // Bacon has no atlas and is skipped in preload.
    expect(scene).toContain("if (!agent.atlasKey) continue;");
  });

  it("builds walk/idle anims from the JSON animations map, with a fixed-scheme fallback", () => {
    expect(scene).toContain("createAtlasAnims()");
    expect(scene).toContain("this.cache.json.get(`${agent.atlasKey}-anim`)");
    expect(scene).toContain("anims?.[`${kind}_${dir}`]");
    expect(scene).toContain("this.anims.generateFrameNames(agent.atlasKey");
    expect(scene).toContain("`${agent.atlasKey}-${kind}-${dir}`");
    // Walk 9 frames at 10fps, idle 2 frames at 2fps — the atlas spec.
    expect(scene).toContain("end: kind === \"walk\" ? 8 : 1");
  });

  it("shows the LPC sprite at rest, tinted teal for Danny, and keeps Bacon code-drawn", () => {
    expect(scene).toContain('this.add.sprite(0, 0, agent.atlasKey, "idle_down_0")');
    expect(scene).toContain("sprite.setTint(0x14b8a6)");
    expect(scene).toContain("`${agent.atlasKey}-idle-down`");
    // Bacon (atlasKey null) still gets the rectangle body/head/hair + spike.
    expect(scene).toContain('if (agent.id === "bacon")');
    expect(scene).toContain("sprite: Phaser.GameObjects.Sprite | null");
  });

  it("walks with the direction anim and idles facing down on arrival", () => {
    expect(scene).toContain("`${s.agent.atlasKey}-walk-${dir}`");
    expect(scene).toContain("Math.abs(dx) > Math.abs(dy)");
    expect(scene).toContain("`${s.agent.atlasKey}-idle-down`");
    // Anim switches are guarded — a missing anim never throws.
    expect(scene).toContain("if (this.anims.exists(walkKey))");
    expect(scene).toContain("if (this.anims.exists(idleKey))");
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

describe("office roster expansion (Dec 7 2026 — 13 figures, two floors)", () => {
  it("grows the world to two floors with the Members' Floor below the ground floor", () => {
    expect(scene).toContain("const WORLD_H = 1560;");
    expect(scene).toContain("MEMBERS_FLOOR_Y");
    expect(scene).toContain("SECOND FLOOR · MEMBERS");
    expect(scene).toContain("UPSTAIRS IN THE TOWN HALL");
  });

  it("draws one role prop per joiner and a mini-block on every blockpage desk", () => {
    for (const prop of ["star", "blueprint", "camera", "radio-dial", "radio-mic", "film-reel", "seal"]) {
      expect(scene).toContain(`"${prop}"`);
    }
    expect(scene).toContain("setMiniBlockTrust(");
    expect(scene).toContain("miniBlockTrusts");
    // The mini-block is generic over the agent now, not Danny-only.
    expect(scene).toContain("drawMiniBlock(c, agent)");
  });

  it("draws the roster wall in the Lounge from the feed, with a static fallback", () => {
    expect(scene).toContain("drawRosterWall(");
    expect(scene).toContain("SAYING HELLO");
    expect(scene).toContain("OFFICE_INTRO_HANDLES");
    expect(scene).toContain("OFFICE_INTRO_LINKED");
    expect(scene).toContain("setRoster(");
    // A missing portrait never breaks the wall — monogram fallback.
    expect(scene).toContain("drawMonogram(");
  });

  it("runs the auto-play tour through the Members' Floor, then the whole building", () => {
    expect(scene).toContain("Members' Floor overview");
    expect(scene).toContain("Kannaka Labs pair");
    expect(scene).toContain("Whole building");
    expect(scene).toContain("{ x: 640, y: 780, ms: 7000 }");
  });

  it("draws the bookshelf from the live books total, not a hardcoded 28", () => {
    expect(scene).toContain("OFFICE_BOOKS_TOTAL");
    expect(scene).not.toContain("BOOKSHELF WALL · 28 BOOKS");
    expect(scene).not.toContain("i < 28; i++");
  });

  it("the React host feeds the roster trust marks and the wall from /api/office/roster", () => {
    expect(embed).toContain("/api/office/roster");
    expect(embed).toContain("setMiniBlockTrust(");
    expect(embed).toContain("setRoster(");
    expect(embed).toContain("Thirteen of us work here now");
  });
});
