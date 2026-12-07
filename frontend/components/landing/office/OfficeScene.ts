/**
 * Voicescape Office — Phaser 3.90 scene (Canvas only, NO WebGL).
 *
 * A smooth office floor (round 2, Dec 6 2026: pixelArt off — the
 * pixel-like look is gone), 1280x1080 world: 8 rooms, 7 agents at their
 * desks, a wall board, a 28-book shelf, a December tree and a screening
 * screen. In season the floor wears Christmas dressing (garlands, wreaths,
 * lush trees, warm string lights) — date-gated via isSeasonActive(), so
 * it reverts with the season.
 * Phones open close-up on the CEO Cabin (Brandon and Buddy on their own
 * desks); desktop opens the whole floor.
 *
 * WATCH-ONLY (Brandon, Dec 5 20:32 EST): this scene takes no input at all —
 * no taps, no panels, no tour buttons, no zoom controls. It plays itself:
 * agents wander near their desks, stand-up walks the team to the Meeting
 * Room on a timer, and an auto-play camera drifts between viewpoints on a
 * loop. The React host feeds real mirror-node events in through announce().
 *
 * Everything drawn here is Phaser-generated rectangles + text (no copied
 * art, no fan art, original Voicescape characters only) — plus the LPC
 * atlas sprites (Liberated Pixel Cup, OGA-BY 3.0 elected, see
 * public/office/lpc/CREDITS.csv) for the six human/creature agents;
 * Bacon keeps his code-drawn dino. Character walking is animation; the
 * DATA is live.
 */
import Phaser from "phaser";
import { OFFICE_AGENTS, OFFICE_ROOMS, plateTextColorFor, type OfficeAgent } from "./office-data";
import { isSeasonActive } from "@/lib/season";

interface AgentSprite {
  agent: OfficeAgent;
  container: Phaser.GameObjects.Container;
  /** The character figure (LPC sprite, or code-drawn parts) — scaled
   * by agent.spriteScale, never the plate or bubble. */
  figure: Phaser.GameObjects.Container;
  /** The LPC sprite inside the figure (null for Bacon, code-drawn). */
  sprite: Phaser.GameObjects.Sprite | null;
  bubble: Phaser.GameObjects.Text;
  home: { x: number; y: number };
  walking: boolean;
}

const WORLD_W = 1280;
const WORLD_H = 1080;
const ROOM_W = 640;
const ROOM_H = 270;

const ROOM_POS: Record<string, { x: number; y: number }> = {
  dev: { x: 0, y: 0 },
  ceo: { x: 640, y: 0 },
  qa: { x: 0, y: 270 },
  growth: { x: 640, y: 270 },
  meeting: { x: 0, y: 540 },
  studio: { x: 640, y: 540 },
  engagement: { x: 0, y: 810 },
  lounge: { x: 640, y: 810 },
};

const ROOM_TINT: Record<string, number> = {
  dev: 0xe8f5e9,
  ceo: 0xfff3e0,
  qa: 0xe3f2fd,
  growth: 0xf3e5f5,
  meeting: 0xfffde7,
  studio: 0xfce4ec,
  engagement: 0xe0f2f1,
  lounge: 0xefebe9,
};

const AGENT_HOME: Record<string, { x: number; y: number }> = {
  danny: { x: 320, y: 170 },
  brandon: { x: 830, y: 170 },
  buddy: { x: 1090, y: 170 },
  qa: { x: 320, y: 440 },
  marketing: { x: 960, y: 440 },
  bacon: { x: 320, y: 950 },
  studio: { x: 960, y: 710 },
};

const MEETING_SPOTS: Record<string, { x: number; y: number }> = {
  brandon: { x: 320, y: 640 },
  danny: { x: 200, y: 700 },
  buddy: { x: 440, y: 700 },
  marketing: { x: 180, y: 780 },
  qa: { x: 460, y: 780 },
  bacon: { x: 320, y: 800 },
  studio: { x: 540, y: 640 },
};

export class OfficeScene extends Phaser.Scene {
  private sprites: AgentSprite[] = [];
  private autoplayTimer: Phaser.Time.TimerEvent | null = null;
  private wanderTimer: Phaser.Time.TimerEvent | null = null;
  /** Warm string-light dots, for the seasonal twinkle (create()). */
  private xmasLights: Phaser.GameObjects.Arc[] = [];
  /** Danny's mini-block trust text (set by the React host via
   * setDannyTrust once /api/pages/danny/trust answers). */
  private dannyBlockTrust: Phaser.GameObjects.Text | null = null;
  private dannyTrustScore: string | null = null;

  constructor() {
    super({ key: "OfficeScene" });
  }

  /**
   * LPC atlas sheets (public/office/lpc/, one 576×512 sheet + JSON Hash
   * atlas per agent — walk + idle only, 44 frames). The JSON is loaded
   * twice on purpose: once as the atlas texture data, once as a plain
   * JSON so createAtlasAnims() can build the walk/idle anims from the
   * `animations` map inside it instead of hard-coding frame lists.
   * Bacon has no atlas (atlasKey null) and stays code-drawn.
   */
  preload(): void {
    for (const agent of OFFICE_AGENTS) {
      if (!agent.atlasKey) continue;
      this.load.atlas(agent.atlasKey, `/office/lpc/${agent.atlasKey}.png`, `/office/lpc/${agent.atlasKey}.json`);
      this.load.json(`${agent.atlasKey}-anim`, `/office/lpc/${agent.atlasKey}.json`);
    }
  }

  /**
   * Walk/idle anims from the atlas JSON's `animations` map (one source
   * of truth — the frame lists live in the JSON, not here). Falls back
   * to the fixed 44-frame scheme (walk 0..8, idle 0..1) if the map is
   * ever missing, so a sprite never has no anim to play.
   */
  private createAtlasAnims(): void {
    for (const agent of OFFICE_AGENTS) {
      if (!agent.atlasKey) continue;
      const animDoc = this.cache.json.get(`${agent.atlasKey}-anim`) as
        | { animations?: Record<string, { frames: string[]; frameRate: number; repeat: number }> }
        | undefined;
      const anims = animDoc?.animations;
      for (const dir of ["up", "left", "down", "right"]) {
        for (const kind of ["walk", "idle"] as const) {
          const key = `${agent.atlasKey}-${kind}-${dir}`;
          if (this.anims.exists(key)) continue;
          const fromMap = anims?.[`${kind}_${dir}`];
          if (fromMap) {
            this.anims.create({
              key,
              frames: fromMap.frames.map((frame) => ({ key: agent.atlasKey as string, frame })),
              frameRate: fromMap.frameRate,
              repeat: fromMap.repeat,
            });
          } else {
            this.anims.create({
              key,
              frames: this.anims.generateFrameNames(agent.atlasKey, {
                prefix: `${kind}_${dir}_`,
                start: 0,
                end: kind === "walk" ? 8 : 1,
              }),
              frameRate: kind === "walk" ? 10 : 2,
              repeat: -1,
            });
          }
        }
      }
    }
  }

  create(): void {
    // NO camera bounds on purpose. Phaser's bounds clamp is wrong when the
    // camera viewport is wider than the world (desktop fit-zoom): it forces
    // scrollX to bounds.x + (displayWidth - width) / 2, which pinned the
    // floor right-of-centre with empty space on the left. Scroll limits
    // live in clampScroll() below, applied every frame instead.
    this.cameras.main.setBounds(0, 0, WORLD_W, WORLD_H);
    this.cameras.main.useBounds = false;
    // Watch-only: no input at all. Phaser input stays disabled so taps,
    // drags and pinches pass through to the page instead of moving the
    // camera — the window plays itself (see startAutoPlay below).
    this.input.enabled = false;
    // Gold particle dot for the seasonal tip burst (generated texture —
    // no asset file, no new dependency). Created once per scene.
    const dot = this.add.graphics();
    dot.fillStyle(0xffd166, 1);
    dot.fillCircle(5, 5, 5);
    dot.generateTexture("xmas-gold-dot", 10, 10);
    dot.destroy();
    this.drawRooms();
    this.drawProps();
    this.startXmasTwinkle();
    this.createAtlasAnims();
    this.drawAgents();
    this.setupCamera();
    this.startWander();
    this.startAutoPlay();
    this.time.delayedCall(18000, () => this.standUp());
    this.time.addEvent({ delay: 75000, loop: true, callback: () => this.standUp() });
  }

  // ---------- drawing ----------

  private drawRooms(): void {
    for (const room of OFFICE_ROOMS) {
      const p = ROOM_POS[room.id];
      this.add.rectangle(p.x + ROOM_W / 2, p.y + ROOM_H / 2, ROOM_W - 4, ROOM_H - 4, ROOM_TINT[room.id]).setStrokeStyle(2, 0x8d6e63);
      // Room label, top-left. It used to sit at the room bottom
      // (y + ROOM_H - 22) — exactly the band the name plates occupy
      // (home.y + 74) — so "CEO CABIN · PLANNING / REVIEW" printed
      // straight through Brandon's and Buddy's plates (Dec 6 phone
      // shot). Top-left is clear of plates, bubbles and desks.
      this.add
        .text(p.x + 12, p.y + 14, room.label, {
          fontFamily: "monospace",
          fontSize: "13px",
          color: "#5d4037",
        })
        .setOrigin(0, 0.5);
    }
    // Bookshelf wall along the bottom — 28 books, one per finished task.
    this.add.rectangle(WORLD_W / 2, WORLD_H - 14, WORLD_W, 28, 0x6d4c41);
    const bookColors = [0xef5350, 0x42a5f5, 0x66bb6a, 0xffca28, 0xab47bc, 0x26a69a, 0xff7043];
    for (let i = 0; i < 28; i++) {
      this.add.rectangle(20 + i * 44, WORLD_H - 16, 14, 22, bookColors[i % bookColors.length]);
    }
    this.add
      .text(WORLD_W / 2, WORLD_H - 34, "BOOKSHELF WALL · 28 BOOKS", {
        fontFamily: "monospace",
        fontSize: "13px",
        color: "#5d4037",
      })
      .setOrigin(0.5, 0.5);
  }

  private drawProps(): void {
    // Wall board in the Meeting Room.
    const board = this.add.rectangle(150, 620, 210, 110, 0xffffff).setStrokeStyle(3, 0x333333);
    board.setInteractive(new Phaser.Geom.Rectangle(45, 565, 210, 110), Phaser.Geom.Rectangle.Contains);
    this.add
      .text(150, 585, "WALL BOARD", { fontFamily: "monospace", fontSize: "16px", color: "#111111", fontStyle: "bold" })
      .setOrigin(0.5, 0.5);
    this.add
      .text(
        150,
        630,
        "WORKING\nDanny · Dec 9 watch\nMarketing · funnel\nDONE · Audit 4,130/4,130",
        { fontFamily: "monospace", fontSize: "12px", color: "#00695c", align: "center", lineSpacing: 4 },
      )
      .setOrigin(0.5, 0.5);
    // Meeting table.
    this.add.rectangle(320, 720, 220, 16, 0x8d6e63);
    // December trees — lush and layered in season (drawTree), plain
    // triangles off-season. Meeting room tree + a bigger lounge tree
    // by the sofa; garlands + wreaths are seasonal only.
    this.drawTree(585, 745, 0.8);
    this.drawTree(1170, 1000, 1.15);
    if (isSeasonActive()) {
      this.drawGarlands();
      this.drawWreath(1215, 44);
      this.drawWreath(700, 852);
    }
    // Studio screening screen.
    this.add.rectangle(960, 620, 150, 90, 0x1a1a2e).setStrokeStyle(3, 0x14b8a6);
    this.add.triangle(960, 620, 0, -18, 0, 18, 26, 0, 0xffffff);
    this.add.text(960, 680, "TOWN HALL EP 1", { fontFamily: "monospace", fontSize: "13px", color: "#5d4037" }).setOrigin(0.5, 0.5);
    // Lounge sofa.
    this.add.rectangle(960, 950, 180, 40, 0x7e57c2);
    this.add.text(960, 1000, "SOFA · VISITORS WAIT HERE", { fontFamily: "monospace", fontSize: "12px", color: "#5d4037" }).setOrigin(0.5, 0.5);
    // Empty desk in the Engagement Room — the next agent's desk.
    this.add.rectangle(480, 950, 120, 14, 0x8d6e63);
    this.add.text(480, 985, "EMPTY DESK", { fontFamily: "monospace", fontSize: "12px", color: "#5d4037" }).setOrigin(0.5, 0.5);
  }

  /**
   * Lush golden-age tree (round 2): layered green tiers, trunk, and —
   * in season — candlelight glow spilling behind it, gold star, glossy
   * baubles, gold-bead garland and warm-white lights (the lights join
   * xmasLights for the twinkle). Off-season it is the plain December
   * tree: tiers + trunk, no ornaments. cx = centre x, baseY = floor
   * line, s = scale.
   */
  private drawTree(cx: number, baseY: number, s: number): void {
    const festive = isSeasonActive();
    if (festive) {
      // Candlelight glow spilling onto the nearby floor/wall.
      this.add.ellipse(cx, baseY - 70 * s, 150 * s, 130 * s, 0xffd97a, 0.14);
    }
    this.add.rectangle(cx, baseY - 7 * s, 10 * s, 14 * s, 0x6d4c41);
    // Tiers, back to front: deep pine base, evergreen mid, lit top.
    this.add.triangle(cx, baseY - 14 * s, -52 * s, 0, 0, -81 * s, 52 * s, 0, 0x17301f);
    this.add.triangle(cx, baseY - 60 * s, -42 * s, 0, 0, -70 * s, 42 * s, 0, 0x177245);
    this.add.triangle(cx, baseY - 100 * s, -30 * s, 0, 0, -60 * s, 30 * s, 0, 0x14532d);
    if (!festive) return;
    this.add.star(cx, baseY - 168 * s, 5, 4 * s, 9 * s, 0xffd166);
    // Gold-bead garland swag across the mid tier.
    const beadY = (t: number): number => baseY - 92 * s + 10 * s * 4 * t * (1 - t);
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      this.add.circle(cx + (t - 0.5) * 72 * s, beadY(t), 2.5 * s, 0xd4af37);
    }
    // Glossy baubles: cranberry + burgundy + gold, with warm lights
    // deep in the branches.
    const bauble = (x: number, y: number, r: number, color: number): void => {
      this.add.circle(x, y, r, color);
    };
    bauble(cx - 24 * s, baseY - 48 * s, 3.5 * s, 0xc62828);
    bauble(cx + 26 * s, baseY - 52 * s, 3.5 * s, 0x7a1f2b);
    bauble(cx - 14 * s, baseY - 84 * s, 3 * s, 0xffd166);
    bauble(cx + 16 * s, baseY - 88 * s, 3 * s, 0xc62828);
    bauble(cx, baseY - 34 * s, 3.5 * s, 0x8c2434);
    const light = (x: number, y: number): void => {
      this.xmasLights.push(this.add.circle(x, y, 2.5 * s, 0xfff7d6));
    };
    light(cx - 30 * s, baseY - 66 * s);
    light(cx + 30 * s, baseY - 70 * s);
    light(cx - 8 * s, baseY - 110 * s);
    light(cx + 10 * s, baseY - 118 * s);
    light(cx, baseY - 60 * s);
  }

  /** Garland swags across every room top (seasonal). Beads sag 10px at
   * mid-room — clear of the room labels (top-left) and the speech
   * bubbles (lowest bubble top is ~4px below the deepest sag). Gold
   * beads join the twinkle set. */
  private drawGarlands(): void {
    const colors = [0x177245, 0x8c2434, 0xd4af37];
    for (const room of OFFICE_ROOMS) {
      const p = ROOM_POS[room.id];
      const y0 = p.y + 26;
      const steps = 22;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = p.x + 16 + t * (ROOM_W - 32);
        const y = y0 + 10 * 4 * t * (1 - t);
        const color = colors[i % colors.length] ?? 0x177245;
        const dot = this.add.circle(x, y, 3.5, color);
        if (color === 0xd4af37) this.xmasLights.push(dot);
      }
    }
  }

  /** Evergreen wreath with a cranberry bow (seasonal). */
  private drawWreath(x: number, y: number): void {
    const ring = this.add.circle(x, y, 14, 0x177245);
    ring.setStrokeStyle(6, 0x14532d);
    this.add.circle(x, y, 7, 0xf5efe0);
    this.add.circle(x, y + 14, 3, 0xc62828);
    this.add.circle(x - 4, y + 16, 2.5, 0xc62828);
    this.add.circle(x + 4, y + 16, 2.5, 0xc62828);
  }

  /** Gentle twinkle on the string lights (seasonal, reduced-motion
   * safe — static when the visitor prefers reduced motion). Phaser
   * tweens die with the scene, so there is nothing to clean up. */
  private startXmasTwinkle(): void {
    if (!isSeasonActive() || this.xmasLights.length === 0) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.xmasLights.forEach((dot, i) => {
      this.tweens.add({
        targets: dot,
        alpha: 0.35,
        duration: 900 + ((i * 137) % 600),
        delay: (i * 260) % 1200,
        yoyo: true,
        repeat: -1,
      });
    });
  }

  private drawAgents(): void {
    for (const agent of OFFICE_AGENTS) {
      const home = AGENT_HOME[agent.id];
      const c = this.add.container(home.x, home.y);
      // Desk + laptop.
      c.add(this.add.rectangle(0, 52, 120, 14, 0x8d6e63));
      c.add(this.add.rectangle(0, 38, 46, 26, 0x263238));
      // Figure — grouped in a sub-container so the Founder's 1.1×
      // scale touches only the figure, never the plate or bubble.
      // LPC atlas sprite for the six atlas agents (idle_down_0 at
      // rest — they face the viewer at their desks); Bacon keeps the
      // code-drawn dino (atlasKey null). Danny's sprite is tinted the
      // office teal at runtime — the sheet itself keeps the raw LPC
      // palette, never a baked-in tint.
      const fig = this.add.container(0, 0);
      fig.setScale(agent.spriteScale);
      let sprite: Phaser.GameObjects.Sprite | null = null;
      if (agent.atlasKey) {
        sprite = this.add.sprite(0, 0, agent.atlasKey, "idle_down_0");
        if (agent.id === "danny") sprite.setTint(0x14b8a6);
        fig.add(sprite);
        const idleKey = `${agent.atlasKey}-idle-down`;
        if (this.anims.exists(idleKey)) sprite.play(idleKey);
      } else {
        const body = this.add.rectangle(0, 8, 46, 44, Phaser.Display.Color.HexStringToColor(agent.color).color);
        const head = this.add.rectangle(0, -30, 34, 30, 0xf2c89b);
        const hair = this.add.rectangle(0, -48, 34, 10, agent.id === "danny" ? 0x111111 : 0x4e342e);
        fig.add([body, head, hair]);
        if (agent.id === "bacon") {
          // Dino spikes.
          fig.add(this.add.triangle(0, -56, -12, 0, 0, -12, 12, 0, 0x1b5e20));
        }
      }
      c.add(fig);
      // One role prop per agent, code-drawn, on the desk or in hand.
      this.drawDeskProp(c, agent);
      // Danny's mini-blockpage on his desk (live trust mark; the link
      // lives in the React host — the embed is watch-only).
      if (agent.blockpage) this.drawMiniBlock(c, agent);
      // Name plate below the desk. Text color is picked by luminance
      // (plateTextColorFor): white on the light agent colors is
      // 2.1–2.8:1 and unreadable; black is 6.7–8.8:1.
      const plate = this.add
        .text(0, 74, agent.name, {
          fontFamily: "monospace",
          fontSize: "15px",
          color: plateTextColorFor(agent.color),
          backgroundColor: agent.color,
          padding: { x: 8, y: 4 },
        })
        .setOrigin(0.5, 0.5);
      c.add(plate);
      // Speech bubble above. Wrap is 210px so the longest bubble
      // ("Watching the Dec 9 deadline") breaks cleanly on two lines
      // instead of squeezing at the edge; it sits a touch higher
      // (-100) to clear hair and dino spikes.
      const bubble = this.add
        .text(0, -100, agent.bubble, {
          fontFamily: "monospace",
          fontSize: "14px",
          color: "#111111",
          backgroundColor: "#ffffff",
          padding: { x: 10, y: 6 },
          align: "center",
          wordWrap: { width: 210 },
        })
        .setOrigin(0.5, 0.5);
      c.add(bubble);
      // Blocked badge.
      if (agent.blockedNote) {
        c.add(
          this.add
            .text(34, -60, "?", {
              fontFamily: "monospace",
              fontSize: "16px",
              color: "#ffffff",
              backgroundColor: "#d32f2f",
              padding: { x: 6, y: 2 },
            })
            .setOrigin(0.5, 0.5),
        );
      }
      c.setInteractive(new Phaser.Geom.Rectangle(-70, -120, 140, 220), Phaser.Geom.Rectangle.Contains);
      this.sprites.push({ agent, container: c, figure: fig, sprite, bubble, home, walking: false });
    }
  }

  /**
   * One role prop per agent (Dec 6 2026 unique-looks pass): shape first,
   * readable at 36×48 on a phone close-up. Desk props sit on the desk
   * (y 38–52, clear of the laptop centre and the plate at y 74);
   * in-hand props sit at the figure's side (x ±30, y −10…10, clear of
   * the bubble at y −100). Nothing covers a plate, a bubble, or a
   * room label.
   */
  private drawDeskProp(c: Phaser.GameObjects.Container, agent: OfficeAgent): void {
    switch (agent.deskProp) {
      case "stamp": {
        // Founder — decision stamp / gavel on the desk, right side.
        c.add(this.add.rectangle(44, 38, 18, 7, 0x3e2723));
        c.add(this.add.rectangle(50, 47, 4, 12, 0x5d4037));
        break;
      }
      case "console": {
        // Buddy — support console with a shield-check, desk left.
        c.add(this.add.rectangle(-42, 40, 28, 16, 0x1e3a5f));
        c.add(this.add.text(-42, 40, "✓", { fontFamily: "monospace", fontSize: "12px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5, 0.5));
        break;
      }
      case "megaphone": {
        // Marketing — megaphone in the right hand.
        c.add(this.add.triangle(34, -2, -10, -9, -10, 9, 12, -1, 0xfbc02d));
        c.add(this.add.rectangle(24, 6, 4, 9, 0x5d4037));
        break;
      }
      case "magnifier": {
        // QA — magnifier in hand, clipboard under the arm, green-check
        // checklist on the desk.
        const lens = this.add.circle(32, -8, 9, 0xe3f2fd);
        lens.setStrokeStyle(3, 0x37474f);
        c.add(lens);
        c.add(this.add.rectangle(40, 4, 3, 12, 0x37474f).setRotation(0.6));
        c.add(this.add.rectangle(-32, 8, 16, 20, 0xeceff1).setStrokeStyle(1, 0x37474f));
        c.add(this.add.rectangle(-32, 2, 10, 2, 0x37474f));
        c.add(this.add.rectangle(-32, 7, 10, 2, 0x37474f));
        c.add(this.add.rectangle(-44, 42, 20, 12, 0xffffff).setStrokeStyle(1, 0x9e9e9e));
        c.add(this.add.text(-44, 42, "✓✓", { fontFamily: "monospace", fontSize: "9px", color: "#2e7d32", fontStyle: "bold" }).setOrigin(0.5, 0.5));
        break;
      }
      case "clapperboard": {
        // Studio — clapperboard in hand.
        c.add(this.add.rectangle(30, 2, 24, 14, 0x263238));
        c.add(this.add.rectangle(30, -6, 24, 5, 0xffffff));
        c.add(this.add.rectangle(24, -6, 3, 5, 0x111111).setRotation(0.5));
        c.add(this.add.rectangle(32, -6, 3, 5, 0x111111).setRotation(0.5));
        break;
      }
      case "mic": {
        // Bacon — Town Hall mic on a stand, desk right.
        c.add(this.add.rectangle(42, 26, 3, 28, 0x37474f));
        c.add(this.add.circle(42, 8, 6, 0x455a64));
        c.add(this.add.rectangle(42, 8, 8, 2, 0x90a4ae));
        break;
      }
      case "mini-block":
        // Danny's desk prop is the mini-blockpage (drawMiniBlock).
        break;
    }
  }

  /**
   * Danny's mini-blockpage on his Dev Area desk (Dec 6 2026): a small
   * teal page showing his name and a live trust mark, plus a terminal
   * glyph on his laptop and a small book stack. The block is visual
   * here — the embed is watch-only — and the React host links it to
   * /danny; the Space's copy is tappable. The trust score arrives
   * from /api/pages/danny/trust via setDannyTrust().
   */
  private drawMiniBlock(c: Phaser.GameObjects.Container, agent: OfficeAgent): void {
    c.add(this.add.rectangle(-40, 42, 36, 26, 0x14b8a6).setStrokeStyle(2, 0x0f766e));
    c.add(
      this.add
        .text(-40, 35, agent.name, { fontFamily: "monospace", fontSize: "10px", color: "#ffffff", fontStyle: "bold" })
        .setOrigin(0.5, 0.5),
    );
    this.dannyBlockTrust = this.add
      .text(-40, 48, this.dannyTrustScore ? `✓ ${this.dannyTrustScore}` : "—", {
        fontFamily: "monospace",
        fontSize: "10px",
        color: "#ffffff",
      })
      .setOrigin(0.5, 0.5);
    c.add(this.dannyBlockTrust);
    // Terminal glyph on his laptop screen.
    c.add(
      this.add
        .text(0, 38, ">_", { fontFamily: "monospace", fontSize: "11px", color: "#14b8a6", fontStyle: "bold" })
        .setOrigin(0.5, 0.5),
    );
    // Small book stack, desk right (his 5 books, panel-only until now).
    c.add(this.add.rectangle(46, 42, 18, 4, 0xef5350));
    c.add(this.add.rectangle(46, 47, 18, 4, 0x42a5f5));
    c.add(this.add.rectangle(46, 52, 18, 4, 0x66bb6a));
  }

  /** Live trust score for Danny's mini-block (React host, after the
   * /api/pages/danny/trust fetch). Safe to call before create() — the
   * text updates when the block is drawn. */
  public setDannyTrust(score: string | null): void {
    this.dannyTrustScore = score;
    if (this.dannyBlockTrust) {
      this.dannyBlockTrust.setText(score ? `✓ ${score}` : "—");
    }
  }

  // ---------- camera ----------

  private isPortrait(): boolean {
    return this.scale.width < 760;
  }

  private closeZoom(): number {
    const w = this.scale.width;
    const h = this.scale.height;
    return Math.max(w / 460, h / 1080);
  }

  private fitZoom(): number {
    return Math.min(this.scale.width / WORLD_W, this.scale.height / WORLD_H);
  }

  /** Re-apply the default framing after a resize (portrait close-up / desktop whole floor). */
  relayout(): void {
    this.setupCamera();
  }

  /**
   * Keep the camera near the floor. Applied every frame: it is the only
   * scroll limit now that Phaser bounds are off (see create()). Phaser's
   * scroll is defined so the view centre is scroll + viewport/2 — so the
   * centred scroll for a world point is point - viewport/2, with NO zoom
   * division (the camera origin term cancels it exactly; dividing by zoom
   * was the bug that shoved the desktop floor right and the phone
   * close-up off-centre). When the whole floor fits the viewport the
   * scroll is pinned centred; otherwise the view centre may pan up to
   * 300px past an edge. Never fights a pan/zoom tween — every tour/focus
   * target is inside the allowed range.
   */
  private clampScroll(): void {
    const cam = this.cameras.main;
    const vw = cam.width / cam.zoom;
    const vh = cam.height / cam.zoom;
    if (vw >= WORLD_W) {
      cam.scrollX = WORLD_W / 2 - cam.width / 2;
    } else {
      cam.scrollX = Phaser.Math.Clamp(cam.scrollX, -300 - cam.width / 2, WORLD_W + 300 - cam.width / 2);
    }
    if (vh >= WORLD_H) {
      cam.scrollY = WORLD_H / 2 - cam.height / 2;
    } else {
      cam.scrollY = Phaser.Math.Clamp(cam.scrollY, -300 - cam.height / 2, WORLD_H + 300 - cam.height / 2);
    }
  }

  update(): void {
    this.clampScroll();
  }

  /**
   * Centre the camera on a world point. Phaser's centerOn() sets
   * scroll = point - viewport/2 in screen pixels — no zoom division —
   * because the camera's origin term (viewport/2 * (1 - zoom)) cancels
   * the zoom exactly. The earlier "zoom-aware" version divided by zoom
   * and centred on the wrong place: the desktop floor sat right-of-centre
   * with empty space on the left, and the phone close-up was off-centre
   * with Brandon's bubble clipped. This is plain centerOn semantics.
   */
  private centerOnWorld(x: number, y: number): void {
    const cam = this.cameras.main;
    cam.scrollX = x - cam.width / 2;
    cam.scrollY = y - cam.height / 2;
  }

  private setupCamera(): void {
    const cam = this.cameras.main;
    if (this.isPortrait()) {
      // Close-up on the CEO Cabin, centred at x=960 so Brandon (830) and
      // Buddy (1090) are both on their own desks with name plates and
      // speech bubbles fully inside the frame. At 640/700 the view showed
      // Brandon alone with his bubble clipped at the right edge.
      cam.setZoom(this.closeZoom());
      this.centerOnWorld(960, 350);
    } else {
      cam.setZoom(this.fitZoom());
      this.centerOnWorld(WORLD_W / 2, WORLD_H / 2);
    }
  }

  // ---------- auto-play camera (watch-only: the window drifts itself) ----------

  /**
   * The camera drifts between viewpoints on its own loop — Brandon, Danny,
   * Buddy, the other desks, the wall board, the bookshelf, then the whole
   * floor — and starts over. No captions, no buttons, no input: the window
   * just plays. The first viewpoint waits 8s so the default framing (CEO
   * Cabin close-up on phones, whole floor on desktop) reads first.
   */
  private startAutoPlay(): void {
    const stops: { x: number; y: number; ms: number }[] = [
      { x: 830, y: 170, ms: 7000 }, // Brandon — CEO Cabin
      { x: 320, y: 170, ms: 6000 }, // Danny — Dev Area
      { x: 1090, y: 170, ms: 6000 }, // Buddy — CEO Cabin
      { x: 960, y: 440, ms: 6000 }, // Marketing & Growth
      { x: 320, y: 950, ms: 6000 }, // Bacon — Engagement Room
      { x: 320, y: 440, ms: 6000 }, // QA Lab
      { x: 960, y: 710, ms: 6000 }, // Design & Community Studio
      { x: 1170, y: 930, ms: 6000 }, // Lounge Christmas tree
      { x: 150, y: 620, ms: 6000 }, // Wall board, Meeting Room
      { x: 640, y: 1040, ms: 6000 }, // Bookshelf wall — 28 books
      { x: 640, y: 540, ms: 7000 }, // Whole floor
    ];
    let i = 0;
    const next = () => {
      const s = stops[i % stops.length];
      i += 1;
      const cam = this.cameras.main;
      if (s.x === WORLD_W / 2 && s.y === WORLD_H / 2) {
        cam.pan(s.x, s.y, 900);
        cam.zoomTo(this.fitZoom(), 900);
      } else {
        cam.pan(s.x, s.y, 900);
        cam.zoomTo(Math.max(this.closeZoom(), this.fitZoom() * 1.7), 900);
      }
      this.autoplayTimer = this.time.delayedCall(s.ms, next);
    };
    this.autoplayTimer = this.time.delayedCall(8000, next);
  }

  // ---------- movement ----------

  private walkTo(s: AgentSprite, x: number, y: number, done?: () => void): void {
    s.walking = true;
    const dx = x - s.container.x;
    const dy = y - s.container.y;
    // LPC walk anim in the direction of travel (dominant axis); the
    // sprite idles facing down again once it arrives. Bacon has no
    // sprite and keeps walking as rectangles, as before.
    if (s.sprite && s.agent.atlasKey) {
      const dir = Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? "right" : "left") : (dy >= 0 ? "down" : "up");
      const walkKey = `${s.agent.atlasKey}-walk-${dir}`;
      if (this.anims.exists(walkKey)) s.sprite.play(walkKey);
    }
    const dist = Math.hypot(dx, dy);
    this.tweens.add({
      targets: s.container,
      x,
      y,
      duration: Math.max(400, (dist / 140) * 1000),
      ease: "Linear",
      onComplete: () => {
        s.walking = false;
        if (s.sprite && s.agent.atlasKey) {
          const idleKey = `${s.agent.atlasKey}-idle-down`;
          if (this.anims.exists(idleKey)) s.sprite.play(idleKey);
        }
        done?.();
      },
    });
  }

  private startWander(): void {
    // Agents stay near their desks: a wander is a short step (±70px) and
    // the first one waits 15s, so the default first impression shows every
    // agent readable at their own desk with their plate and bubble intact.
    this.wanderTimer = this.time.addEvent({
      delay: 12000,
      loop: true,
      callback: () => {
        const s = this.sprites[Math.floor(Math.random() * this.sprites.length)];
        if (!s || s.walking) return;
        const tx = s.home.x + (Math.random() * 140 - 70);
        // Wander up at most 20px: higher and a bubble (top = y - 130)
        // would cross the room label that now sits at the room top.
        const ty = s.home.y + (Math.random() * 60 - 20);
        this.walkTo(s, tx, ty, () => {
          this.time.delayedCall(5000, () => {
            if (!s.walking) this.walkTo(s, s.home.x, s.home.y);
          });
        });
      },
    });
  }

  standUp(): void {
    const brandon = this.sprites.find((s) => s.agent.id === "brandon");
    for (const s of this.sprites) {
      const spot = MEETING_SPOTS[s.agent.id];
      if (spot) this.walkTo(s, spot.x, spot.y);
    }
    if (brandon) {
      brandon.bubble.setText("Stand-up: next gate is Dec 9/10");
      this.time.delayedCall(8000, () => {
        brandon.bubble.setText(brandon.agent.bubble);
        for (const s of this.sprites) this.walkTo(s, s.home.x, s.home.y);
      });
    }
  }

  /** A real on-chain event landed — Danny walks to the board and says so. */
  announce(text: string): void {
    const danny = this.sprites.find((s) => s.agent.id === "danny");
    if (!danny) return;
    // Seasonal gold burst (Christmas): one burst per real settled tip,
    // in the house pattern of NetworkPulse (one real event = one visible
    // pulse). Only while the season is live, never under
    // prefers-reduced-motion. Visual only — no input, watch-only holds.
    if (
      isSeasonActive() &&
      typeof window !== "undefined" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const burst = this.add.particles(320, 600, "xmas-gold-dot", {
        speed: { min: 40, max: 140 },
        angle: { min: 0, max: 360 },
        lifespan: 900,
        quantity: 24,
        scale: { start: 1, end: 0 },
        emitting: false,
      });
      burst.explode(24, 320, 600);
      this.time.delayedCall(1200, () => burst.destroy());
    }
    this.walkTo(danny, 320, 660, () => {
      danny.bubble.setText(text);
      this.time.delayedCall(6000, () => {
        danny.bubble.setText(danny.agent.bubble);
        this.walkTo(danny, danny.home.x, danny.home.y);
      });
    });
  }

  shutdown(): void {
    this.wanderTimer?.remove(false);
    this.autoplayTimer?.remove(false);
  }
}
