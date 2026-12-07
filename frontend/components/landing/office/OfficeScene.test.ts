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

describe("office phone framing (Dec 7 2026 — tour camera clips labels)", () => {
  it("runs a separate portrait tour that frames labels, not bare points", () => {
    expect(scene).toContain("PORTRAIT_STOPS");
    expect(scene).toContain("DESKTOP_STOPS");
    expect(scene).toContain("frameStop(");
    expect(scene).toContain("stopRect(");
    expect(scene).toContain("frameForRect(");
    expect(scene).toContain("labelBoundsFor(");
    // Every portrait stop frames something: a focus list of agents or
    // an explicit world box. The whole-building and Members'-Floor
    // overview stops do not exist on phones — 13 figures render too
    // small to read there.
    expect(scene).toContain('focus: ["brandon", "buddy"]');
    // One stop per joiner downstairs: the joiners stand 180px apart
    // while their bubbles run ~200px wide, so a group stop piles
    // neighbours' labels over the focused figure's text (Dec 7
    // screenshots: "First agent page, bui", "Checking..." over
    // "First human Buddy bui"). No group stop survives on phones.
    expect(scene).toContain('focus: ["echo"]');
    expect(scene).toContain('focus: ["ash-rook"]');
    expect(scene).toContain('focus: ["clearance-run-agent"]');
    expect(scene).toContain('focus: ["flaukowski"]');
    expect(scene).toContain('focus: ["kannaka"]');
    expect(scene).toContain('focus: ["voicescape-webseries"]');
    expect(scene).not.toContain('focus: ["echo", "ash-rook", "clearance-run-agent"]');
    expect(scene).not.toContain('focus: ["flaukowski", "kannaka"]');
    expect(scene).toContain("box: { x: 665, y: 824, w: 606, h: 231 }"); // Lounge tree + roster wall
    expect(scene).toContain("box: { x: 45, y: 565, w: 210, h: 110 }"); // Wall board
    expect(scene).toContain("box: { x: 440, y: 1510, w: 400, h: 50 }"); // Bookshelf
    // The box stops carry a focus for label visibility only: the
    // Lounge keeps Information in Motion's labels (his studio is
    // right above the wall); the board and bookshelf show no figure
    // labels, so the Members' Floor bubbles the tall portrait view
    // catches below the frame cannot pile onto each other.
    expect(scene).toContain('box: { x: 665, y: 824, w: 606, h: 231 }, focus: ["informinmotion"]');
    expect(scene).toContain('box: { x: 45, y: 565, w: 210, h: 110 }, focus: []');
    expect(scene).toContain('box: { x: 440, y: 1510, w: 400, h: 50 }, focus: []');
    const portrait = scene.slice(scene.indexOf("const PORTRAIT_STOPS"));
    expect(portrait).not.toContain("Whole building");
    expect(portrait).not.toContain("Members' Floor overview");
  });

  it("keeps the desktop tour exactly as before (same stops, same zoom rule)", () => {
    expect(scene).toContain("const DESKTOP_STOPS");
    expect(scene).toContain("{ x: 640, y: 780, ms: 7000 }"); // Whole building
    expect(scene).toContain("{ x: 640, y: 1330, ms: 6000 }"); // Members' Floor overview
    expect(scene).toContain("cam.zoomTo(Math.max(this.closeZoom(), this.fitZoom() * 1.7), 900)");
    expect(scene).toContain("cam.zoomTo(this.fitZoom(), 900)");
  });

  it("opens phones on the Founder + Buddy pair, framed — not the old (960, 350) centre", () => {
    expect(scene).toContain('focus: ["brandon", "buddy"]');
    expect(scene).toMatch(/private setupCamera\(\): void \{[\s\S]*?focus: \["brandon", "buddy"\]/);
    // The old centre survives only as the fallback when the pair
    // cannot resolve.
    expect(scene).toContain("this.centerOnWorld(960, 350)");
  });

  it("clamps every bubble, plate, badge and room label inside the viewport, every frame", () => {
    expect(scene).toContain("clampLabels()");
    expect(scene).toContain("clampables");
    expect(scene).toContain("plate: Phaser.GameObjects.Text");
    expect(scene).toContain("badge: Phaser.GameObjects.Text | null");
    // Only partly-visible labels move; off-screen-at-home labels are
    // parked at home.
    expect(scene).toContain("if (home.right < view.left || home.left > view.right");
    expect(scene).toContain("c.obj.setPosition(c.homeX, c.homeY);");
    expect(scene).toContain("c.obj.setPosition(c.homeX + dx, c.homeY + dy)");
    // The delta is computed from the HOME bounds, never the current
    // position: nudging from the current position oscillates — the
    // label snaps back home (clipped) the frame after it was nudged
    // inside, and flickers every frame. (Caught live Dec 7: the
    // CEO CABIN label sat clipped at home until a manual clamp
    // call moved it.)
    expect(scene).toContain("cur.x + (c.homeX - c.obj.x)");
  });

  it("hides non-focus figures' labels on portrait stops, so neighbours' bubbles cannot cover the focused text", () => {
    expect(scene).toContain("setStopFocus(");
    expect(scene).toContain("this.setStopFocus(portrait ? s.focus : undefined)");
    // Desktop stops carry no focus list, so everything stays visible
    // there, exactly as before.
    expect(scene).toContain("const show = !focus || focus.includes(s.agent.id);");
    expect(scene).toContain("label.setVisible(false);");
    // The clamp skips hidden labels.
    expect(scene).toContain("if (!c.obj.active || !c.obj.visible) continue;");
    // The opening view shows stop-01's labels, so nothing pops out
    // of view when the tour starts.
    expect(scene).toMatch(/private setupCamera\(\): void \{[\s\S]*?this\.setStopFocus\(\["brandon", "buddy"\]\)/);
    // A real on-chain announcement is always shown, even when the
    // tour is on another figure's stop.
    expect(scene).toMatch(/announce\(text: string\)[\s\S]*?danny\.bubble\.setVisible\(true\)/);
    expect(scene).toMatch(/announce\(text: string\)[\s\S]*?danny\.plate\.setVisible\(true\)/);
  });

  it("moves the lounge tree off the roster wall and the wreath off the portraits", () => {
    expect(scene).toContain("this.drawTree(1200, 1055, 0.8)");
    expect(scene).not.toContain("this.drawTree(1170, 1000, 1.15)");
    expect(scene).toContain("this.drawWreath(700, 1035)");
    expect(scene).not.toContain("this.drawWreath(700, 852)");
    // The meeting-room tree does not move.
    expect(scene).toContain("this.drawTree(585, 745, 0.8)");
  });

  it("explains the red ? in the host status bar (watch-only: no tap)", () => {
    expect(scene).toContain("blockedLegendText");
    expect(embed).toContain("blockedLegendText");
    expect(embed).toContain("blockedLegend");
    // No input is added to the scene to explain the badge.
    expect(scene).toContain("this.input.enabled = false");
    // The title-bar live label wraps on phones instead of running
    // off the edge: it was cut at "06:2x P" on 375px (Dec 7
    // screenshots) because it was whiteSpace nowrap. Only the short
    // engine title keeps nowrap (with ellipsis).
    expect(embed).not.toMatch(/liveOk \? "var\(--vs-live-ok\)" : "var\(--vs-status-waiting\)", whiteSpace: "nowrap"/);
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
