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

  it("is interactive now (Dec 7 2026 — supersedes the Dec 5 watch-only rule) and keeps the live-tip gold burst", () => {
    expect(embed).toContain("pixelArt: false");
    expect(scene).not.toContain("this.input.enabled = false");
    expect(scene).toContain("setupInput(");
    expect(scene).toContain("dispatchTap(");
    expect(scene).toContain("onSelect");
    expect(scene).toContain("announce(");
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
    // Interactive holds: zoom buttons, a tap card, and a reset.
    expect(embed).toContain("zoomIn(");
    expect(embed).toContain("zoomOut(");
    expect(embed).toContain("Reset view");
    expect(embed).toContain("OfficeCard");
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
    // Bound the slice to the PORTRAIT_STOPS literal: the P0 diagram
    // docs below it mention "Whole building" (the view the diagram
    // replaces), which is not a portrait stop.
    const portraitStart = scene.indexOf("const PORTRAIT_STOPS");
    const portrait = scene.slice(portraitStart, scene.indexOf("\n];", portraitStart));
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
    // The tour remembers the stop's focus in currentFocus (Dec 7
    // 2026 eye-strain P0) so leaving diagram mode can restore it —
    // the setStopFocus call takes currentFocus now, not the literal.
    expect(scene).toContain("this.currentFocus = portrait ? s.focus : undefined;");
    expect(scene).toContain("this.setStopFocus(this.currentFocus);");
    // Desktop stops carry no focus list, so everything stays visible
    // there, exactly as before.
    expect(scene).toContain("const show = !this.overviewMode && (!focus || focus.includes(s.agent.id));");
    expect(scene).toContain("label.setVisible(false);");
    // The clamp skips hidden labels.
    expect(scene).toContain("if (!c.obj.active || !c.obj.visible) continue;");
    // The opening view shows stop-01's labels, so nothing pops out
    // of view when the tour starts. The focus is remembered in
    // currentFocus (Dec 7 2026 eye-strain P0) so leaving diagram mode
    // can restore it — the setStopFocus call takes currentFocus now,
    // not the literal list.
    expect(scene).toMatch(/private setupCamera\(\): void \{[\s\S]*?this\.currentFocus = \["brandon", "buddy"\]/);
    expect(scene).toMatch(/private setupCamera\(\): void \{[\s\S]*?this\.setStopFocus\(this\.currentFocus\)/);
    // A real on-chain announcement is always shown, even when the
    // tour is on another figure's stop — except in diagram mode,
    // where no small text shows at all (see the overview describe
    // block: announce() guards the force-show on !overviewMode).
    // (Dec 8 2026: announce() took an optional book param, so the
    // regex no longer closes the paren after `text: string`.)
    expect(scene).toMatch(/announce\(text: string[\s\S]*?danny\.bubble\.setVisible\(true\)/);
    expect(scene).toMatch(/announce\(text: string[\s\S]*?danny\.plate\.setVisible\(true\)/);
  });

  it("moves the lounge tree off the roster wall and the wreath off the portraits", () => {
    expect(scene).toContain("this.drawTree(1200, 1055, 0.8)");
    expect(scene).not.toContain("this.drawTree(1170, 1000, 1.15)");
    expect(scene).toContain("this.drawWreath(700, 1035)");
    expect(scene).not.toContain("this.drawWreath(700, 852)");
    // The meeting-room tree does not move.
    expect(scene).toContain("this.drawTree(585, 745, 0.8)");
  });

  it("the red ? is explained in the figure card's proof layer — never on the public status bar (Dec 8 2026)", () => {
    // Boardy (Dec 7): the public blocker line reads as stuck, so it
    // comes off the status bar. The badge's blocker + structured
    // metadata live in the tapped figure's card (the proof layer),
    // and the mirror node clears the badge when the threshold is met.
    expect(embed).not.toContain("blockedLegend");
    expect(embed).not.toContain("blockedLegendText");
    expect(embed).not.toContain("blockerMetaFor");
    expect(embed).toContain("clearBlocker");
    expect(embed).toContain("clearedAgents");
    expect(scene).toContain("clearBlocker(");
    expect(scene).toContain("clearedBlockers");
    // The badge's blocker is the figure card's first line; the scene
    // takes input now, so the old watch-only guard is gone.
    expect(scene).not.toContain("this.input.enabled = false");
    expect(scene).toContain('c.setData("officeSel", { kind: "agent", agentId: agent.id })');
    // The title-bar live label wraps on phones instead of running
    // off the edge: it was cut at "06:2x P" on 375px (Dec 7
    // screenshots) because it was whiteSpace nowrap. Only the short
    // office title keeps nowrap (with ellipsis).
    expect(embed).not.toMatch(/liveOk \? "var\(--vs-live-ok\)" : "var\(--vs-status-waiting\)", whiteSpace: "nowrap"/);
  });
});

describe("office overview diagram mode (Dec 7 2026 — eye-strain P0)", () => {
  it("detects the whole-plan view from the camera's world view, not from who asked for it", () => {
    expect(scene).toContain("isOverviewZoom()");
    expect(scene).toContain("updateOverviewMode()");
    expect(scene).toContain("view.width >= WORLD_W * 0.9");
    expect(scene).toContain("view.height >= WORLD_H * 0.9");
    // The desktop tour stops are unchanged — the whole-building stop
    // still exists and still parks there for 7s.
    expect(scene).toContain("{ x: 640, y: 780, ms: 7000 }");
  });

  it("turns the overview into a diagram: small text hides, 3 large floor labels show", () => {
    expect(scene).toContain("GROUND FLOOR");
    expect(scene).toContain("MEMBERS' FLOOR");
    expect(scene).toContain("↑ UPSTAIRS");
    expect(scene).toContain("diagramLabels");
    expect(scene).toContain("overviewHidden");
    expect(scene).toContain("applyOverviewMode(");
    // The roster wall hides as a whole container, not portrait by portrait.
    expect(scene).toContain("this.rosterWall.setVisible(!on)");
    // A roster rebuild during diagram mode stays hidden.
    expect(scene).toContain("if (this.overviewMode) wall.setVisible(false);");
    // Leaving the overview restores the current stop's focus.
    expect(scene).toContain("currentFocus");
    expect(scene).toContain("this.setStopFocus(on ? [] : this.currentFocus)");
  });

  it("keeps the tour's focus hidden while the overview holds, even for a focused stop", () => {
    expect(scene).toContain("const show = !this.overviewMode && (!focus || focus.includes(s.agent.id));");
  });

  it("a real-tip announcement does not force Danny's labels back on in diagram mode", () => {
    // announce() walks Danny to the board and used to setVisible(true)
    // on his bubble + plate unconditionally — in diagram mode that
    // leaks 7px text into the overview and nothing re-hides it until
    // the next camera move, because updateOverviewMode only fires on
    // a zoom change.
    expect(scene).toContain("if (!this.overviewMode) {");
    expect(scene).not.toContain("      danny.bubble.setVisible(true);\n      danny.plate.setVisible(true);");
  });

  it("freezes ambient motion at overview: idle anims stop, wander pauses, twinkle pauses", () => {
    expect(scene).toContain("setCalm(");
    expect(scene).toContain("s.sprite.stop()");
    expect(scene).toContain("this.wanderTimer.paused = calm");
    expect(scene).toContain("xmasTwinkleTweens");
    // A walk finishing while calm holds does not restart the idle loop.
    expect(scene).toContain("!this.overviewMode && !this.prefersReducedMotion()");
    // Stand-up waits for a close-up instead of walking the team across the diagram.
    expect(scene).toContain("this.time.delayedCall(15000, () => this.standUp())");
  });

  it("honors prefers-reduced-motion: no idle play, no wander, no stand-up walks", () => {
    expect(scene).toContain("prefersReducedMotion()");
    expect(scene).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
    expect(scene).toContain("if (idleAnim && idleAnim.frames.length > 0 && !this.prefersReducedMotion()) sprite.play(idleKey);");
    expect(scene).toMatch(/private startWander\(\): void \{\s*\/\/ Reduced motion[\s\S]*?if \(this\.prefersReducedMotion\(\)\) return;/);
    expect(scene).toMatch(/if \(!this\.prefersReducedMotion\(\)\) \{\s*for \(const s of this\.sprites\) \{\s*const spot = MEETING_SPOTS/);
  });
});

describe("office roster expansion (Dec 7 2026 — 13 figures, two floors)", () => {
  it("grows the world to two floors with the Members' Floor below the ground floor", () => {
    expect(scene).toContain("const WORLD_H = 1560;");
    expect(scene).toContain("MEMBERS_FLOOR_Y");
    expect(scene).toContain("SECOND FLOOR · MEMBERS");
    // The seam sign stays (skins-vs-eye-fix rebase resolution,
    // Dec 8 2026): a real staircase joins the floors too (wood
    // steps + a brass rail, left edge) — the sign is the small
    // upstairs marker at the top of the band, hidden in diagram
    // mode like the other small text.
    expect(scene).toContain("UPSTAIRS IN THE TOWN HALL");
    expect(scene).toContain("The staircase");
    expect(scene).toContain("staircase");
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
    // Dec 9 2026 honest-live fix: the headcount is the Dec 7 record,
    // so the intro says so instead of "work here now".
    expect(embed).toContain("Thirteen of us at the Dec 7, 2026 milestone");
    expect(embed).toContain("counted Dec 7, 2026");
    expect(embed).not.toContain("Thirteen of us work here now");
  });
});

describe("office building — brick, plaster, wood, not pastel washes (Dec 7 2026)", () => {
  it("replaces the 8 pastel room washes with 2–3 warm materials", () => {
    expect(scene).not.toContain("ROOM_TINT");
    expect(scene).toContain("PLASTER");
    expect(scene).toContain("BRICK");
    expect(scene).toContain("WOOD_FLOOR");
    expect(scene).toContain("DUSK_BLUE");
    expect(scene).toContain("BRASS");
    // Dusk-blue arched windows + warm lamps, one per ground-floor room.
    expect(scene).toContain("WINDOW_AT");
    expect(scene).toContain("LAMP_AT");
    // No pastel zone tints survive on the Members' Floor either.
    expect(scene).not.toContain("0xe3f2fd, 0.35");
    expect(scene).not.toContain("0xf3e5f5, 0.35");
  });

  it("builds a real staircase, a front door, and a tower clock", () => {
    expect(scene).toContain("drawClock(");
    expect(scene).toContain("getHours()");
    expect(scene).toContain("front-door");
    expect(scene).toContain("The front door");
    expect(scene).toContain("RESERVED");
    expect(scene).toContain("NEXT AGENT'S DESK");
    // The roster wall is wooden frames now, not a confetti strip.
    expect(scene).toContain("Wooden frame");
    // Kannaka Labs desks are cabled together.
    expect(scene).toContain("Cables between the Kannaka Labs desks");
  });
});

describe("office MMORPG skins — Legendary Founder, Epic everyone else (Dec 7 2026)", () => {
  it("draws a distinct code-drawn silhouette per joiner + a real dino for Bacon", () => {
    expect(scene).toContain("drawCodeFigure(");
    expect(scene).toContain("a tail curling behind the desk");
    expect(scene).toContain("Open hands, palms up, presenting");
    expect(scene).toContain("A ledger held open in front");
    expect(scene).toContain("the boom arm overhead");
    expect(scene).toContain("film-reel");
    // The old flat rectangle body/head/hair fallback is gone.
    expect(scene).not.toContain("const body = this.add.rectangle(0, 8, 46, 44");
  });

  it("gives the Founder the only gold (ring + halo) and every other figure its own-color aura", () => {
    expect(scene).toContain("rarity === \"legendary\"");
    expect(scene).toContain("auras");
    expect(scene).toContain("0xd4af37");
    // Glows are steady — no pulse, no strobe, no alpha tween on an aura.
    // (Auras are plain ellipses/circles; the only tweens are the calm
    // bob, the reel turn, and the seasonal twinkle — all paused in
    // diagram mode and under reduced motion.)
    expect(scene).not.toContain("targets: aura");
    expect(scene).toContain("calmTweens");
  });

  it("enlarges the signature props and turns the webseries reel slowly", () => {
    expect(scene).toContain("reelSpin");
    expect(scene).toContain("angle: 360");
    expect(scene).toContain("duration: 14000");
    expect(scene).toContain("glowing memory core");
    expect(scene).toContain("gold wax seal");
  });

  it("ships the black-fill silhouette test as a live mode", () => {
    expect(scene).toContain("setSilhouetteMode(");
    expect(scene).toContain("setTintFill(0x000000)");
    expect(scene).toContain("setFillStyle(0x000000, 1)");
    expect(scene).toContain("noSilhouette");
    expect(scene).toContain("clearTint()");
  });
});

describe("office overview diagram mode — P0 rules on the new materials (Dec 7 2026)", () => {
  it("hides small text and freezes motion at overview zoom, with 3 large labels", () => {
    expect(scene).toContain("overviewMode");
    expect(scene).toContain("overviewHidden");
    expect(scene).toContain("diagramLabels");
    expect(scene).toContain("drawDiagramLabels()");
    expect(scene).toContain("isOverviewZoom()");
    expect(scene).toContain("applyOverviewMode(");
    expect(scene).toContain("setCalm(");
    expect(scene).toContain("GROUND FLOOR");
    expect(scene).toContain("MEMBERS' FLOOR");
    expect(scene).toContain("↑ UPSTAIRS");
    expect(scene).toContain("updateOverviewMode()");
  });

  it("honors prefers-reduced-motion everywhere motion starts", () => {
    expect(scene).toContain("prefersReducedMotion()");
    expect(scene).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
  });
});

describe("office interactivity — zoom, pan, tap to somewhere real (Dec 7 2026)", () => {
  it("takes drag / pinch / wheel input on Phaser's own pointer events (no new dependency)", () => {
    expect(scene).toContain("setupInput()");
    expect(scene).toContain("addPointer(1)");
    expect(scene).toContain("pinchState()");
    expect(scene).toContain("hitTestPointer");
    expect(scene).toContain("zoomIn()");
    expect(scene).toContain("zoomOut()");
    expect(scene).toContain("resetView()");
    expect(scene).toContain("userTakeover()");
  });

  it("tags every tappable thing with a selection — figures, rooms, door, board, clock, stair", () => {
    expect(scene).toContain("OfficeSelection");
    expect(scene).toContain('kind: "agent"');
    expect(scene).toContain('kind: "room"');
    expect(scene).toContain('"front-door"');
    expect(scene).toContain('"wall-board"');
    expect(scene).toContain('"tower-clock"');
    expect(scene).toContain('"staircase"');
    // A tap on empty floor clears the card.
    expect(scene).toContain("this.onSelect?.(null)");
  });

  it("the host resolves every selection to a card with a real link", () => {
    expect(embed).toContain("OfficeCard");
    expect(embed).toContain("OFFICE_ROOM_LINKS");
    // The tower-clock card no longer reads a renewal feed — the clock
    // is a link to HashScan, nothing more (Dec 9 2026, Brandon: hide
    // the contract watch completely).
    expect(embed).not.toContain("/api/office/contracts");
    expect(embed).toContain("hashscanAccount(REGISTRY_ID)");
    expect(embed).toContain("Drag to explore");
  });

  it("a tap selects by kind priority — figure, then object, then room (run-6 fix)", () => {
    // hitTestPointer returns the room zone first (it sits under the
    // figures in the input list), so first-hit-wins opened the room
    // card for every figure tap. Priority is explicit now.
    expect(scene).toContain("hitTestPointer returns");
    expect(scene).toContain('sel.kind === "agent" ? 0 : sel.kind === "object" ? 1 : 2');
    expect(scene).toContain("tagged.sort((a, b) => rank(a) - rank(b))");
    expect(scene).toContain("this.onSelect?.(tagged[0])");
  });

  it("a tap stops the auto-play tour, so it never yanks the camera while the card is read", () => {
    expect(scene).toContain("this.userTakeover();\n    if (tagged.length === 0)");
  });
});

describe("office build — wall-board hit-area, unsourced figure, book landings (Dec 8 2026)", () => {
  it("the wall-board hit-area is LOCAL coords (run-7 root cause, fixed)", () => {
    // World coords (45, 565) passed as a local hit-area put the live
    // hit zone on the Members' Floor instead of the visible board.
    expect(scene).toContain("new Phaser.Geom.Rectangle(0, 0, 210, 110)");
    expect(scene).not.toContain("new Phaser.Geom.Rectangle(45, 565, 210, 110)");
  });

  it("the unsourced 4,130 figure is gone from the scene and the embed", () => {
    expect(scene).not.toContain("4,130");
    expect(embed).not.toContain("4,130");
    expect(scene).toContain("DONE · Dec 3 audit — 0 Critical");
    expect(embed).toContain("Done: Dec 3 security audit — 0 Critical.");
  });

  it("a book lands only on a real event — never on a timer", () => {
    expect(scene).toContain("public landBook(");
    expect(scene).toContain("setRoster(");
    expect(scene).toContain("landBook(latestBook.title, latestBook.owner)");
    // The replay is a single delayed call for the most recent REAL
    // book; there is no looping landing anywhere. The old
    // /landBook\([\s\S]*?loop: true/ check was over-broad: the
    // pre-existing stand-up timer (addEvent loop) and a tween loop
    // both contain "loop: true" after a landBook call site without
    // ever calling it. Pin the call sites instead: exactly three
    // `this.landBook(` calls — the one-shot load replay, the roster
    // diff, and announce() — and no repeating timer feeding one.
    // (Dec 9 2026: noteDeploy is gone — no deploy book lands anymore.)
    expect(scene.match(/this\.landBook\(/g)).toHaveLength(3);
    expect(scene).not.toContain("public noteDeploy(");
    expect(scene).not.toContain("Deploy live");
    expect(scene).not.toMatch(/setInterval\([\s\S]{0,300}?landBook/);
    expect(scene).not.toMatch(/addEvent\(\{[^}]*landBook/);
    expect(scene).toContain('"bookshelf"');
  });

  it("no sub-10px text survives in-world (eye-strain re-measure)", () => {
    expect(scene).not.toContain('"8px"');
    expect(scene).not.toContain('"9px"');
  });

  it("visitor copy never says 'office engine' — it says watch the agents work, and never calls the snapshot counts live", () => {
    expect(embed).not.toContain("office engine");
    expect(embed).toContain("Watch the agents work");
    // Dec 9 2026 honest-live fix: the headcount and station counts are
    // the Dec 7 record, so the heading and intro must not call them
    // live — only the mirror-node numbers wear "live".
    expect(embed).not.toContain("Watch the agents work, live on Hedera");
    expect(embed).not.toContain("The numbers below are read live from Hedera mainnet, not a demo");
    expect(embed).toContain("headcount is a dated record, not live");
    expect(embed).not.toContain("Checking the Hedera mirror node");
    expect(embed).toContain("Opening the office — getting the latest numbers");
  });

  it("the glance strip, room pills, fullscreen, keyboard and aria-live region exist", () => {
    expect(embed).toContain("OFFICE_STATIONS");
    expect(embed).toContain("focusStation");
    expect(embed).toContain("focusRoom");
    expect(embed).toContain("toggleFullscreen");
    expect(embed).toContain("onStageKeyDown");
    expect(embed).toContain('aria-live="polite"');
    expect(embed).toContain("latestBook");
    expect(embed).toContain("Send ");
    expect(embed).toContain("98% of a tip goes to the creator");
  });

  it("targets are ≥44px and the section scrolls clear of the fixed floats", () => {
    expect(embed).toContain("minHeight: 44");
    expect(embed).toContain("paddingBottom: 120");
  });
});
