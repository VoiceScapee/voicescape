/**
 * Voicescape Office — Phaser 3.90 scene (Canvas only, NO WebGL).
 *
 * A smooth office floor (round 2, Dec 6 2026: pixelArt off — the
 * pixel-like look is gone), 1280x1560 world, two floors: the ground
 * floor (8 rooms, 7 figures at their desks — 6 team + Information in
 * Motion in the Studio) and the Members' Floor upstairs in the Town
 * Hall (6 joiner desks, Dec 7 2026 roster expansion) — a wall board,
 * a 38-book shelf, a December tree and a screening screen. In season the floor wears Christmas dressing
 * (garlands, wreaths, lush trees, warm string lights) — date-gated via
 * isSeasonActive(), so it reverts with the season.
 * Phones open close-up on the Founder + Buddy pair (both name plates
 * and speech bubbles fully inside the frame — Dec 7 2026 phone fix);
 * desktop opens the whole floor. The phone tour frames each stop's
 * labels (bubble + plate + figure) instead of panning to a bare point,
 * so no label is ever cut at the viewport edge; the whole-building and
 * Members'-Floor overview stops are replaced on phones by per-group
 * stops, since the overview renders all 13 figures too small to read.
 * A per-frame label clamp nudges any partly-visible bubble, plate,
 * badge or room label fully inside the viewport (wander and stand-up
 * move figures after the camera has framed them).
 *
 * INTERACTIVE (Dec 7 2026, the Founder's call — supersedes the Dec 5
 * watch-only rule): the visitor can zoom (wheel / pinch / buttons),
 * drag to pan, tap a figure for its info card, tap a room to visit
 * the matching part of the app, and tap the front door, the wall
 * board and the tower clock — every tap lands somewhere real, via
 * the host's onSelect callback. The auto-play camera still drifts
 * until the visitor takes over; Reset view hands it back.
 *
 * The assembly line (Dec 8 2026 office build, scope §5 Steps 3–4):
 * the wall board's stages map onto four stations (Idea → Build →
 * Verify → Ship) and the bookshelf is the finished-goods shelf — a
 * book lands on it ONLY on a real event (new settled tip, new intro,
 * new blockpage), never on a timer. On load the shelf replays the
 * most recent real landing once, then settles.
 *
 * The building (Dec 7 2026 MMORPG skins + building pass): brick
 * accent walls, cream plaster, wood floors, warm lamps and dusk-blue
 * arched windows instead of the 8 pastel washes; a real wood
 * staircase with a brass rail; the arched front door; the tower
 * clock (real time) above the Meeting Room board, repeated small in
 * the CEO Cabin. The 13 figures wear upgraded skins — the Founder
 * Legendary gold (the only gold, calm steady glow), the other 12
 * Epic in their own colors with a signature prop and a distinct
 * silhouette (the black-fill test: every figure reads as a black
 * shape — see setSilhouetteMode). Glows are steady, never pulsing;
 * the only moving prop is the webseries reel, turning slowly.
 *
 * The React host feeds real mirror-node events in through announce().
 *
 * Everything drawn here is Phaser-generated rectangles + text (no copied
 * art, no fan art, original Voicescape characters only) — plus the LPC
 * atlas sprites (Liberated Pixel Cup, OGA-BY 3.0 elected, see
 * public/office/lpc/CREDITS.csv) for the six human/creature agents;
 * Bacon keeps his code-drawn dino. Character walking is animation; the
 * DATA is live.
 */
import * as Phaser from "phaser";
import {
  OFFICE_AGENTS,
  OFFICE_BOOKS,
  OFFICE_BOOKS_TOTAL,
  OFFICE_INTRO_HANDLES,
  OFFICE_INTRO_LINKED,
  OFFICE_ROOMS,
  OFFICE_STATIONS,
  plateTextColorFor,
  type OfficeAgent,
} from "./office-data";
import { isSeasonActive } from "@/lib/season";

/**
 * What a tap in the office selects. The scene reports the tap; the
 * React host resolves it to a card + a real link (figure → its
 * blockpage or work; room → the matching app area from
 * OFFICE_ROOM_LINKS; object → the front door / board / clock /
 * staircase / bookshelf). Null = tapped empty floor — the host closes the card.
 */
export type OfficeSelection =
  | { kind: "agent"; agentId: string }
  | { kind: "room"; roomId: string }
  | { kind: "object"; objectId: "front-door" | "wall-board" | "tower-clock" | "staircase" | "bookshelf" };

interface AgentSprite {
  agent: OfficeAgent;
  container: Phaser.GameObjects.Container;
  /** The character figure (LPC sprite, or code-drawn parts) — scaled
   * by agent.spriteScale, never the plate or bubble. */
  figure: Phaser.GameObjects.Container;
  /** The LPC sprite inside the figure (null for Bacon, code-drawn). */
  sprite: Phaser.GameObjects.Sprite | null;
  bubble: Phaser.GameObjects.Text;
  /** Name plate below the desk (registered for the label clamp). */
  plate: Phaser.GameObjects.Text;
  /** Red "?" blocked badge (null unless agent.blockedNote is set) —
   * registered for the label clamp so it never clips either. */
  badge: Phaser.GameObjects.Text | null;
  home: { x: number; y: number };
  walking: boolean;
}

/**
 * One tour stop. Desktop stops are bare points (the old behaviour —
 * pan to the point, zoom to closeZoom or fitZoom × 1.7). Phone stops
 * carry a `focus` (agent ids whose bubble + plate + figure the camera
 * frames) or a `box` (an explicit world rect, for the wall board,
 * bookshelf and Lounge tree + roster wall, which have no agent).
 * `focus` also decides which figures' labels are shown on that stop
 * (setStopFocus): an empty list hides every figure's labels — the
 * box is the subject there. `x`/`y` stay as the fallback centre if
 * the focus cannot resolve.
 */
interface TourStop {
  x: number;
  y: number;
  ms: number;
  focus?: string[];
  box?: { x: number; y: number; w: number; h: number };
}

/** Desktop tour — unchanged from before the Dec 7 2026 phone fix. */
const DESKTOP_STOPS: TourStop[] = [
  { x: 830, y: 170, ms: 7000 }, // Brandon — CEO Cabin
  { x: 320, y: 170, ms: 6000 }, // Danny — Dev Area
  { x: 1090, y: 170, ms: 6000 }, // Buddy — CEO Cabin
  { x: 960, y: 440, ms: 6000 }, // Marketing & Growth
  { x: 320, y: 950, ms: 6000 }, // Bacon — Engagement Room
  { x: 320, y: 440, ms: 6000 }, // QA Lab
  { x: 960, y: 710, ms: 6000 }, // Information in Motion — Studio
  { x: 1200, y: 990, ms: 6000 }, // Lounge Christmas tree (moved Dec 7 — clear of the roster wall)
  { x: 150, y: 620, ms: 6000 }, // Wall board, Meeting Room
  { x: 640, y: 1540, ms: 6000 }, // Bookshelf wall — 38 books
  { x: 640, y: 1330, ms: 6000 }, // Members' Floor overview
  { x: 740, y: 1330, ms: 6000 }, // Kannaka Labs pair
  { x: 1010, y: 1330, ms: 6000 }, // Studio Floor — webseries
  { x: 640, y: 780, ms: 7000 }, // Whole building
];

/**
 * Phone tour (Dec 7 2026 phone fix). Same rooms, same order, but every
 * stop frames its labels — the camera centres on the union of the
 * focused figures' bubbles + plates (+ figure), at the widest zoom
 * that still fits them. The two overview stops are gone: the whole
 * building renders 13 figures too small to read on a phone, and the
 * Members' Floor overview is replaced by one stop per joiner. A
 * group stop cannot work downstairs: the joiners stand 180px apart
 * while their bubbles run ~200px wide and their plates up to ~190px,
 * so neighbours' labels overlap the focused figure's text (Dec 7
 * screenshots: "First agent page, bui", "Checking..." piled on
 * "First human Buddy bui"). One figure per stop, with the other
 * figures' labels hidden for that stop (setStopFocus), is the only
 * framing in which every bubble and plate reads clean. The box stops
 * carry a focus too, for label visibility only (the box still drives
 * the framing): the Lounge keeps Information in Motion's labels —
 * his studio sits right above the wall — while the board and
 * bookshelf stops show no figure labels at all, so the Members'
 * Floor bubbles that the tall portrait view catches below the frame
 * cannot pile onto each other ("Building Kannaka's memory" over "On
 * air from Kannaka Labs", Dec 7). The Lounge stop frames the tree
 * in its new spot plus the full roster wall (x 665–1271, header top
 * y 824).
 */
const PORTRAIT_STOPS: TourStop[] = [
  { x: 960, y: 170, ms: 7000, focus: ["brandon", "buddy"] }, // CEO Cabin pair
  { x: 320, y: 170, ms: 6000, focus: ["danny"] }, // Dev Area
  { x: 960, y: 440, ms: 6000, focus: ["marketing"] }, // Marketing & Growth
  { x: 320, y: 950, ms: 6000, focus: ["bacon"] }, // Engagement Room
  { x: 320, y: 440, ms: 6000, focus: ["qa"] }, // QA Lab
  { x: 960, y: 710, ms: 6000, focus: ["informinmotion"] }, // Studio
  { x: 968, y: 940, ms: 6000, box: { x: 665, y: 824, w: 606, h: 231 }, focus: ["informinmotion"] }, // Lounge tree + roster wall
  { x: 150, y: 620, ms: 6000, box: { x: 45, y: 565, w: 210, h: 110 }, focus: [] }, // Wall board
  { x: 640, y: 1535, ms: 6000, box: { x: 440, y: 1510, w: 400, h: 50 }, focus: [] }, // Bookshelf wall
  { x: 110, y: 1330, ms: 6000, focus: ["echo"] }, // Showcase & Review
  { x: 290, y: 1330, ms: 6000, focus: ["ash-rook"] }, // Showcase & Review
  { x: 470, y: 1330, ms: 6000, focus: ["clearance-run-agent"] }, // Showcase & Review
  { x: 650, y: 1330, ms: 6000, focus: ["flaukowski"] }, // Kannaka Labs
  { x: 830, y: 1330, ms: 6000, focus: ["kannaka"] }, // Kannaka Labs
  { x: 1010, y: 1330, ms: 6000, focus: ["voicescape-webseries"] }, // Studio Floor
];

const WORLD_W = 1280;
const WORLD_H = 1560;
// The Members' Floor sits below the ground floor in the plan view
// (y 1080–1560) — it IS the upstairs floor of the Town Hall building;
// the plan view stacks floors vertically. Ground-floor coordinates are
// untouched, so the 7 team figures, rooms and props do not move.
const MEMBERS_FLOOR_Y = 1080;
const MEMBERS_FLOOR_H = 480;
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
  // Members' Floor: full-width band, drawn specially in drawRooms
  // (1280×480, not a 640×270 room).
  members: { x: 0, y: MEMBERS_FLOOR_Y },
};

/**
 * The building's materials (Dec 7 2026 skins + building pass) —
 * 2–3 warm materials instead of the 8 pastel washes: cream plaster
 * for the walls, warm red-brown brick for the accent band at the top
 * of every room, wood plank floors, dark wood beams. Diagram-safe:
 * brick and wood read as zones at 0.70× overview zoom, pastel
 * confetti does not. The Members' Floor is the same building, lower
 * ceiling, warmer lamplight — a slightly deeper plaster.
 */
const PLASTER = 0xf3e9d2;
const PLASTER_UPSTAIRS = 0xecdcc0;
const BRICK = 0xa65a44;
const BRICK_MORTAR = 0x7e3f30;
const WOOD = 0x8d6e63;
const WOOD_DARK = 0x5d4037;
const WOOD_FLOOR = 0x9c7b54;
const DUSK_BLUE = 0x2e4a6b;
const BRASS = 0xd4af37;
const LAMP_GLOW = 0xffd97a;
/** Brick accent band height at the top of every room. */
const BRICK_BAND_H = 46;
/** Wood plank floor strip height at the bottom of every room. */
const FLOOR_STRIP_H = 26;
/** Room labels sit below the brick band, on plaster (was top-left
 * inside the band, where the brick pattern ate them). */
const ROOM_LABEL_Y = BRICK_BAND_H + 12;

const AGENT_HOME: Record<string, { x: number; y: number }> = {
  danny: { x: 320, y: 170 },
  brandon: { x: 830, y: 170 },
  buddy: { x: 1090, y: 170 },
  qa: { x: 320, y: 440 },
  marketing: { x: 960, y: 440 },
  bacon: { x: 320, y: 950 },
  informinmotion: { x: 960, y: 710 },
  // Members' Floor (y ~1330) — three zones by what their owners do:
  // Showcase & Review (echo, ash-rook, clearance-run-agent),
  // Kannaka Labs (flaukowski + kannaka, the operator pair, adjacent),
  // Studio Floor (voicescape-webseries; Information in Motion's desk
  // is the ground-floor Studio below, at the Studio-side end).
  echo: { x: 110, y: 1330 },
  "ash-rook": { x: 290, y: 1330 },
  "clearance-run-agent": { x: 470, y: 1330 },
  flaukowski: { x: 650, y: 1330 },
  kannaka: { x: 830, y: 1330 },
  "voicescape-webseries": { x: 1010, y: 1330 },
};

const MEETING_SPOTS: Record<string, { x: number; y: number }> = {
  brandon: { x: 320, y: 640 },
  danny: { x: 200, y: 700 },
  buddy: { x: 440, y: 700 },
  marketing: { x: 180, y: 780 },
  qa: { x: 460, y: 780 },
  bacon: { x: 320, y: 800 },
  informinmotion: { x: 540, y: 640 },
};

export class OfficeScene extends Phaser.Scene {
  private sprites: AgentSprite[] = [];
  private autoplayTimer: Phaser.Time.TimerEvent | null = null;
  private wanderTimer: Phaser.Time.TimerEvent | null = null;
  /** Warm string-light dots, for the seasonal twinkle (create()). */
  private xmasLights: Phaser.GameObjects.Arc[] = [];
  /** Mini-block trust texts, one per blockpage agent (set by the React
   * host via setMiniBlockTrust once the roster feed answers). Danny's
   * entry is also kept in dannyBlockTrust for the existing host call. */
  private miniBlockTrusts = new Map<string, Phaser.GameObjects.Text>();
  private miniBlockScores = new Map<string, string | null>();
  private dannyBlockTrust: Phaser.GameObjects.Text | null = null;
  private dannyTrustScore: string | null = null;
  /** The roster wall (Lounge) — rebuilt when the roster feed lands. */
  private rosterWall: Phaser.GameObjects.Container | null = null;
  private rosterWallCount: Phaser.GameObjects.Text | null = null;
  /** Bookshelf (Dec 8 2026 office build, scope §4): the finished-goods
   * shelf, drawn as one container so a real event can land a book on
   * it (landBook) without reshuffling the record's books. The caption
   * lives outside the container (scene-level) so redraws never orphan
   * the overviewHidden reference. `landedBooks` records this session's
   * real-event landings for the bookshelf card. */
  private bookshelf: Phaser.GameObjects.Container | null = null;
  private shelfCaption: Phaser.GameObjects.Text | null = null;
  private shelfBookCount = 0;
  private landedBooks: { title: string; owner: string }[] = [];
  /** Roster handles seen by the feed (setRoster): a book lands only
   * when a handle appears that was not in the last-seen set — the
   * first feed answer is the baseline, never a landing. */
  private lastRosterHandles: Set<string> | null = null;
  /** Blockers whose red "?" already cleared (clearBlocker): the tour's
   * setStopFocus must not re-show a cleared badge on the next stop. */
  private clearedBlockers = new Set<string>();
  /**
   * Overview (diagram) mode — Dec 7 2026 eye-strain P0. When the
   * camera shows (nearly) the whole plan, every word in it renders
   * sub-legible (13px room labels ≈ 9px at 0.70× zoom) while ~10% of
   * pixels keep moving, so the scene becomes a diagram instead: the
   * small text hides, 3 large floor labels show, and ambient motion
   * freezes. Driven by the camera zoom, not by who asked for the
   * view — the embed's desktop open, the tour's whole-building stop
   * and the Space's "Whole building" button all land here the same
   * way. P1/P2 (facade, chrome, rename, one-floor, desaturate) are
   * NOT in this change.
   */
  private overviewMode = false;
  /** The current tour stop's focus list — restored when overview ends. */
  private currentFocus: string[] | undefined = undefined;
  /** Big structural labels, visible only in diagram mode. */
  private diagramLabels: Phaser.GameObjects.Text[] = [];
  /** Small texts hidden in diagram mode (room labels, prop captions,
   * mini-block texts). The roster wall hides as a whole container. */
  private overviewHidden: Phaser.GameObjects.Text[] = [];
  /** Seasonal twinkle tweens, paused while the overview is calm. */
  private xmasTwinkleTweens: Phaser.Tweens.Tween[] = [];
  /**
   * Labels that must never be cut by the viewport edge (Dec 7 2026
   * phone fix): every figure's bubble + plate + blocked badge, and
   * every room label. `homeX/homeY` are the label's position in its
   * own parent's space (local for container children, world for
   * scene-level texts); clampLabels() nudges them back from home only
   * while they are partly visible and would otherwise clip. Prop
   * captions (board text, sofa label, bookshelf text, zone captions)
   * are NOT registered — they are anchored to their prop, and sliding
   * them off it would read worse than the edge they sit on.
   */
  private clampables: { obj: Phaser.GameObjects.Text; homeX: number; homeY: number }[] = [];

  /**
   * Host callback for taps (Dec 7 2026 interactive office): the scene
   * reports what was tapped; the React host renders the info card +
   * link. Null = tapped empty floor (host closes the card). Set by
   * the host after the scene is created; null until then.
   */
  public onSelect: ((sel: OfficeSelection | null) => void) | null = null;

  /** Calm ambient tweens (figure idle bob, reel turn), paused while
   * the overview is calm or the visitor prefers reduced motion. */
  private calmTweens: Phaser.Tweens.Tween[] = [];
  /** Steady auras, hidden in silhouette mode (they are glow, not shape). */
  private auras: Phaser.GameObjects.Shape[] = [];
  /** True once the visitor pans/zooms — the auto-play tour stops so
   * it never fights their hands. Reset view hands it back. */
  private tourPaused = false;

  /**
   * Spectator follow / "through their eyes" (Jan 2027 branch,
   * AgentCity steal-list): when set, the camera rides with this
   * figure as they wander/walk — the visitor watches the office
   * from over their shoulder instead of from the tour. The host
   * renders the eyes vignette + name HUD; the scene owns the ring
   * under the followed figure and the camera lerp. A drag/pinch/
   * wheel takeover exits follow (hands win); onFollowChange keeps
   * the host's button state honest when that happens.
   */
  private followId: string | null = null;
  private followRing: Phaser.GameObjects.Ellipse | null = null;
  public onFollowChange: ((agentId: string | null) => void) | null = null;

  /** Drag/pinch state for the interactive camera (Phaser's own
   * pointer events — no new dependency). */
  private dragStart: { x: number; y: number } | null = null;
  private dragMoved = false;
  private pinchPrev: { d: number; mx: number; my: number } | null = null;

  /** The webseries reel, turning slowly (the only moving prop among
   * the joiners — it turns, never flashes). Set in drawDeskProp. */
  private reelSpin: Phaser.GameObjects.Container | null = null;

  /** Black-fill silhouette mode (verification hook): figures filled
   * solid black, texts hidden, auras hidden. Original fills are
   * recorded on entry so the mode restores cleanly. */
  private silhouetteOn = false;
  private silhouetteSaved: { obj: Phaser.GameObjects.Shape; fill: number; alpha: number }[] = [];
  private silhouetteSprites: Phaser.GameObjects.Sprite[] = [];
  private silhouetteHidden: { obj: Phaser.GameObjects.Text; wasVisible: boolean }[] = [];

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
    // Roster-wall portraits: baked DiceBear pixel-art SVGs (CC0), one
    // per intro-only handle. A handle with no baked file gets a monogram
    // tile at draw time — never a broken image.
    for (const handle of OFFICE_INTRO_HANDLES) {
      this.load.svg(`portrait-${handle}`, `/office/portraits/${handle}.svg`, { width: 28, height: 28 });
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
      // Missing atlas (not yet built — the 6 new joiner atlases 404
      // until the LPC build lands): skip anim creation entirely.
      // generateFrameNames on a missing texture returns [] and
      // anims.create would register an empty animation; sprite.play()
      // on an empty animation throws inside create() and leaves the
      // scene stuck in CREATING (no camera, no tour, no roster wall).
      // The figure falls back to the code-drawn body in drawAgents.
      if (!this.textures.exists(agent.atlasKey)) continue;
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
    // Interactive (Dec 7 2026): input stays on — drag pans, pinch /
    // wheel zooms, taps select (see setupInput). The auto-play tour
    // still drifts until the visitor takes over.
    this.setupInput();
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
    this.drawRosterWall(this.staticRosterItems());
    this.drawDiagramLabels();
    this.setupCamera();
    // Replay the most recent REAL landing once on load, then settle
    // (scope §4): the shelf opened one book short, and the latest
    // real book lands 1.5s in. No loop — later landings need a real
    // event (announce / setRoster).
    const latestBook = OFFICE_BOOKS[OFFICE_BOOKS.length - 1];
    if (latestBook) {
      this.time.delayedCall(1500, () => this.landBook(latestBook.title, latestBook.owner));
    }
    this.startWander();
    this.startAutoPlay();
    this.time.delayedCall(18000, () => this.standUp());
    this.time.addEvent({ delay: 75000, loop: true, callback: () => this.standUp() });
  }

  // ---------- drawing ----------

  /**
   * Dusk-blue arched windows, one per ground-floor room (world
   * centre). Top corner, away from the bubbles — the window is the
   * building's dusk glass, the warm lamps are the contrast.
   */
  private static readonly WINDOW_AT: Record<string, { x: number; y: number }> = {
    dev: { x: 600, y: 23 },
    ceo: { x: 1240, y: 23 },
    qa: { x: 600, y: 293 },
    growth: { x: 1240, y: 293 },
    meeting: { x: 600, y: 563 },
    studio: { x: 1240, y: 563 },
    engagement: { x: 600, y: 833 },
    lounge: { x: 655, y: 833 },
  };

  /** Warm wall lamps, opposite corner from the window. */
  private static readonly LAMP_AT: Record<string, { x: number; y: number }> = {
    dev: { x: 40, y: 23 },
    ceo: { x: 680, y: 23 },
    qa: { x: 40, y: 293 },
    growth: { x: 680, y: 293 },
    meeting: { x: 40, y: 563 },
    studio: { x: 680, y: 563 },
    engagement: { x: 40, y: 833 },
    lounge: { x: 1240, y: 833 },
  };

  private drawRooms(): void {
    // One static Graphics for the whole building's materials — brick
    // bands, wood floors, beams, windows, lamps — so the plan stays
    // one object per material pass, not hundreds of rectangles.
    const g = this.add.graphics();
    for (const room of OFFICE_ROOMS) {
      const p = ROOM_POS[room.id];
      // The Members' Floor is a full-width 1280×480 band, not a
      // 640×270 room — it draws itself.
      if (room.id === "members") {
        this.drawMembersFloor(p, g);
        continue;
      }
      // Cream plaster wall + wood stroke.
      this.add.rectangle(p.x + ROOM_W / 2, p.y + ROOM_H / 2, ROOM_W - 4, ROOM_H - 4, PLASTER).setStrokeStyle(2, WOOD);
      // Brick accent band across the top of the room.
      g.fillStyle(BRICK, 1);
      g.fillRect(p.x + 2, p.y + 2, ROOM_W - 4, BRICK_BAND_H);
      // Mortar: horizontal courses + staggered verticals.
      g.fillStyle(BRICK_MORTAR, 1);
      for (let k = 1; k <= 3; k++) g.fillRect(p.x + 2, p.y + 2 + (k * BRICK_BAND_H) / 4, ROOM_W - 4, 1);
      for (let r = 0; r < 4; r++) {
        const y0 = p.y + 2 + (r * BRICK_BAND_H) / 4;
        const off = (r % 2) * 20;
        for (let x = p.x + 2 + off; x < p.x + ROOM_W - 2; x += 40) g.fillRect(x, y0, 1, BRICK_BAND_H / 4);
      }
      // Dark wood beam at the brick/plaster seam.
      g.fillStyle(WOOD_DARK, 0.85);
      g.fillRect(p.x + 2, p.y + BRICK_BAND_H, ROOM_W - 4, 4);
      // Wood plank floor along the bottom of the room.
      g.fillStyle(WOOD_FLOOR, 1);
      g.fillRect(p.x + 2, p.y + ROOM_H - FLOOR_STRIP_H - 2, ROOM_W - 4, FLOOR_STRIP_H);
      g.fillStyle(WOOD_DARK, 0.6);
      g.fillRect(p.x + 2, p.y + ROOM_H - FLOOR_STRIP_H / 2 - 2, ROOM_W - 4, 1);
      for (let x = p.x + 92; x < p.x + ROOM_W - 2; x += 90) {
        g.fillRect(x, p.y + ROOM_H - FLOOR_STRIP_H - 2, 1, FLOOR_STRIP_H);
      }
      // Arched dusk-blue window with a brass cross mullion.
      const win = OfficeScene.WINDOW_AT[room.id];
      if (win) {
        g.fillStyle(DUSK_BLUE, 1);
        g.fillCircle(win.x, win.y - 8, 17);
        g.fillRect(win.x - 17, win.y - 8, 34, 26);
        g.lineStyle(2, BRASS, 1);
        g.strokeCircle(win.x, win.y - 8, 17);
        g.strokeRect(win.x - 17, win.y - 8, 34, 26);
        g.lineBetween(win.x, win.y - 25, win.x, win.y + 18);
        g.lineBetween(win.x - 17, win.y - 8, win.x + 17, win.y - 8);
      }
      // Warm wall lamp: brass fixture + steady glow spilling down
      // the plaster (steady — never pulsing).
      const lamp = OfficeScene.LAMP_AT[room.id];
      if (lamp) {
        g.fillStyle(LAMP_GLOW, 0.1);
        g.fillEllipse(lamp.x, lamp.y + 32, 90, 56);
        g.fillStyle(BRASS, 1);
        g.fillRect(lamp.x - 5, lamp.y - 3, 10, 6);
      }
      // Room label, below the brick band, on plaster. The Meeting
      // Room label is right-aligned: top-left would print over the
      // wall board (x 45–255, y 565–675).
      const labelRight = room.id === "meeting";
      const roomLabel = this.add
        .text(labelRight ? p.x + ROOM_W - 12 : p.x + 12, p.y + ROOM_LABEL_Y, room.label, {
          fontFamily: "monospace",
          fontSize: "13px",
          color: "#4e342e",
        })
        .setOrigin(labelRight ? 1 : 0, 0.5);
      this.clampables.push({
        obj: roomLabel,
        homeX: labelRight ? p.x + ROOM_W - 12 : p.x + 12,
        homeY: p.y + ROOM_LABEL_Y,
      });
      // Sub-legible at overview zoom — hidden in diagram mode.
      this.overviewHidden.push(roomLabel);
      // The room itself is tappable — the zone sits under the figures
      // (drawn later), so a figure tap wins over its room.
      const zone = this.add.zone(p.x + ROOM_W / 2, p.y + ROOM_H / 2, ROOM_W, ROOM_H).setInteractive();
      zone.setData("officeSel", { kind: "room", roomId: room.id });
    }
    // Wood beam across the seam between the floors.
    g.fillStyle(WOOD_DARK, 1);
    g.fillRect(0, MEMBERS_FLOOR_Y - 3, WORLD_W, 6);
    // Bookshelf wall along the bottom — one book per finished task
    // (OFFICE_BOOKS_TOTAL: team + joiners), spaced to fit the width.
    // Drawn by drawBookshelf(): the shelf opens one book short of the
    // record, and the most recent real book lands once on load
    // (create()), then only on real events (landBook). The shelf
    // itself is tappable — the bookshelf card shows the latest
    // finished book, date + owner, receipt only where a txId exists
    // (no book carries one).
    this.drawBookshelf(Math.max(0, OFFICE_BOOKS_TOTAL - 1));
    const shelfZone = this.add.zone(WORLD_W / 2, WORLD_H - 14, WORLD_W, 64).setInteractive();
    shelfZone.setData("officeSel", { kind: "object", objectId: "bookshelf" });
  }

  /**
   * Draw (or redraw) the bookshelf with `count` books. One container
   * so a landing never reshuffles the record's spines; the newest
   * landed book gets the gold spine. The caption is scene-level
   * (not in the container) so redraws never orphan the overviewHidden
   * reference. The shelf itself never hides in diagram mode — only
   * the caption does, like the record's books before it.
   */
  private drawBookshelf(count: number): void {
    if (this.bookshelf) this.bookshelf.destroy();
    const shelf = this.add.container(0, 0);
    this.bookshelf = shelf;
    shelf.add(this.add.rectangle(WORLD_W / 2, WORLD_H - 14, WORLD_W, 28, 0x6d4c41));
    const bookColors = [0xef5350, 0x42a5f5, 0x66bb6a, 0xffca28, 0xab47bc, 0x26a69a, 0xff7043];
    const bookGap = (WORLD_W - 40) / Math.max(1, count);
    for (let i = 0; i < count; i++) {
      const color =
        i === count - 1 && this.landedBooks.length > 0 ? 0xd4af37 : (bookColors[i % bookColors.length] ?? 0xef5350);
      shelf.add(this.add.rectangle(20 + i * bookGap + bookGap / 2, WORLD_H - 16, 14, 22, color));
    }
    this.shelfBookCount = count;
    if (!this.shelfCaption) {
      this.shelfCaption = this.add
        .text(WORLD_W / 2, WORLD_H - 34, "", {
          fontFamily: "monospace",
          fontSize: "13px",
          color: "#5d4037",
        })
        .setOrigin(0.5, 0.5);
      this.overviewHidden.push(this.shelfCaption);
    }
    this.shelfCaption.setText(`BOOKSHELF WALL · ${count} BOOKS`);
    this.shelfCaption.setVisible(!this.overviewMode);
  }

  /**
   * A book lands on the shelf — ONLY on a real event (Dec 8 2026
   * office build, scope §4): a new settled tip, a new intro, a new
   * blockpage. No timer loop, ever. The shelf redraws with one more
   * book (gold spine) and the caption count follows; the landing is
   * recorded for the bookshelf card (title + owner — the book's
   * receipt link appears only where a txId exists, and no book
   * carries one).
   */
  public landBook(title: string, owner: string): void {
    this.landedBooks.push({ title, owner });
    this.drawBookshelf(this.shelfBookCount + 1);
  }

  /** The latest finished book, for the bookshelf card. */
  public latestBook(): { title: string; owner: string } {
    const landed = this.landedBooks[this.landedBooks.length - 1];
    if (landed) return landed;
    const last = OFFICE_BOOKS[OFFICE_BOOKS.length - 1];
    return last ?? { title: "Finished work", owner: "The team" };
  }

  /**
   * The Members' Floor (y 1080–1560): the upstairs floor of the Town
   * Hall building, drawn as a full-width band in the plan view. Three
   * zones by what their owners do — Showcase & Review (echo, ash-rook,
   * clearance-run-agent), Kannaka Labs (flaukowski + kannaka), Studio
   * Floor (voicescape-webseries; Information in Motion's desk is the
   * ground-floor Studio below, at the Studio-side end). Same
   * materials as downstairs (brick band, plaster, wood), warmer
   * plaster, lower ceiling — no pastel zone tints. The staircase at
   * the left edge is a real wood flight with a brass rail, climbing
   * from the Engagement Room to a landing on this floor — alongside
   * the small upstairs seam sign at the top of the band (hidden in
   * diagram mode, like the other small text).
   */
  private drawMembersFloor(p: { x: number; y: number }, g: Phaser.GameObjects.Graphics): void {
    this.add.rectangle(WORLD_W / 2, p.y + MEMBERS_FLOOR_H / 2, WORLD_W - 4, MEMBERS_FLOOR_H - 4, PLASTER_UPSTAIRS).setStrokeStyle(2, WOOD);
    // Brick band + mortar, same as downstairs.
    g.fillStyle(BRICK, 1);
    g.fillRect(p.x + 2, p.y + 2, WORLD_W - 4, BRICK_BAND_H);
    g.fillStyle(BRICK_MORTAR, 1);
    for (let k = 1; k <= 3; k++) g.fillRect(p.x + 2, p.y + 2 + (k * BRICK_BAND_H) / 4, WORLD_W - 4, 1);
    for (let r = 0; r < 4; r++) {
      const y0 = p.y + 2 + (r * BRICK_BAND_H) / 4;
      const off = (r % 2) * 20;
      for (let x = p.x + 2 + off; x < p.x + WORLD_W - 2; x += 40) g.fillRect(x, y0, 1, BRICK_BAND_H / 4);
    }
    g.fillStyle(WOOD_DARK, 0.85);
    g.fillRect(p.x + 2, p.y + BRICK_BAND_H, WORLD_W - 4, 4);
    // One arched window (right end — the left end is the staircase)
    // and one warm lamp.
    g.fillStyle(DUSK_BLUE, 1);
    g.fillCircle(1240, 1095, 17);
    g.fillRect(1223, 1095, 34, 26);
    g.lineStyle(2, BRASS, 1);
    g.strokeCircle(1240, 1095, 17);
    g.strokeRect(1223, 1095, 34, 26);
    g.lineBetween(1240, 1078, 1240, 1121);
    g.lineBetween(1223, 1095, 1257, 1095);
    g.fillStyle(LAMP_GLOW, 0.1);
    g.fillEllipse(1100, 1135, 90, 56);
    g.fillStyle(BRASS, 1);
    g.fillRect(1095, 1100, 10, 6);
    // Floor label, centred — top-left is the staircase now.
    const floorLabel = this.add
      .text(WORLD_W / 2, p.y + ROOM_LABEL_Y, "SECOND FLOOR · MEMBERS", {
        fontFamily: "monospace",
        fontSize: "13px",
        color: "#4e342e",
      })
      .setOrigin(0.5, 0.5);
    this.clampables.push({ obj: floorLabel, homeX: WORLD_W / 2, homeY: p.y + ROOM_LABEL_Y });
    this.overviewHidden.push(floorLabel);
    // The seam sign: this floor is upstairs in the building.
    const seamSign = this.add
      .text(WORLD_W / 2, p.y + 14, "↑ UPSTAIRS IN THE TOWN HALL", {
        fontFamily: "monospace",
        fontSize: "13px",
        color: "#5d4037",
      })
      .setOrigin(0.5, 0.5);
    this.clampables.push({ obj: seamSign, homeX: WORLD_W / 2, homeY: p.y + 14 });
    this.overviewHidden.push(seamSign);
    // Zone captions, low on the floor — below the name plates
    // (y ~1404), clear of the bubbles above (tops ~1200).
    const zoneStyle = { fontFamily: "monospace", fontSize: "12px", color: "#5d4037" };
    this.overviewHidden.push(this.add.text(290, p.y + 380, "SHOWCASE & REVIEW", zoneStyle).setOrigin(0.5, 0.5));
    this.overviewHidden.push(this.add.text(740, p.y + 380, "KANNAKA LABS", zoneStyle).setOrigin(0.5, 0.5));
    this.overviewHidden.push(this.add.text(1100, p.y + 380, "STUDIO FLOOR", zoneStyle).setOrigin(0.5, 0.5));
    // Staircase at the right edge, stepping down from the seam.
    for (let i = 0; i < 6; i++) {
      this.add.rectangle(1215 + i * 9, p.y + 30 + i * 8, 9, 6, 0x8d6e63);
    }
    // Cables between the Kannaka Labs desks (flaukowski + kannaka
    // work together — the cables say so): two sagging runs below
    // the desks.
    g.fillStyle(WOOD_DARK, 0.9);
    for (let run = 0; run < 2; run++) {
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        const x = 668 + t * 148;
        const y = 1394 + run * 7 + 16 * 4 * t * (1 - t);
        g.fillCircle(x, y, 1.5);
      }
    }
    // The staircase: a real wood flight with a brass rail, left edge,
    // climbing from the Engagement Room (ground floor) to a landing
    // on this floor. Eight steps, alternating wood tones.
    for (let i = 0; i < 8; i++) {
      this.add.rectangle(60, 1002 + i * 14 + 6, 70, 13, i % 2 === 0 ? WOOD : 0x7b5e52);
    }
    // Brass rail alongside the flight + posts.
    this.add.rectangle(102, 1060, 3, 112, BRASS);
    for (const py of [1010, 1060, 1110]) this.add.rectangle(102, py, 3, 12, BRASS);
    // Landing on this floor.
    this.add.rectangle(60, 1128, 70, 18, WOOD).setStrokeStyle(2, WOOD_DARK);
    // The floor itself is tappable (same as every ground-floor room).
    const zone = this.add.zone(WORLD_W / 2, p.y + MEMBERS_FLOOR_H / 2, WORLD_W, MEMBERS_FLOOR_H).setInteractive();
    zone.setData("officeSel", { kind: "room", roomId: "members" });
    // The stair zone goes on last, above the floor zone, so a tap on
    // the flight or the landing selects the staircase, not the floor.
    const stairZone = this.add.zone(62, 1075, 90, 150).setInteractive();
    stairZone.setData("officeSel", { kind: "object", objectId: "staircase" });
  }

  private drawProps(): void {
    // Wall board in the Meeting Room — public receipts only (the
    // Dec 3 audit headline, the contract watch, the funnel). Tappable:
    // the board opens the receipts card.
    const board = this.add.rectangle(150, 620, 210, 110, 0xffffff).setStrokeStyle(3, 0x333333);
    board.setInteractive(new Phaser.Geom.Rectangle(0, 0, 210, 110), Phaser.Geom.Rectangle.Contains);
    board.setData("officeSel", { kind: "object", objectId: "wall-board" });
    const boardTitle = this.add
      .text(150, 585, "WALL BOARD", { fontFamily: "monospace", fontSize: "16px", color: "#111111", fontStyle: "bold" })
      .setOrigin(0.5, 0.5);
    this.overviewHidden.push(boardTitle);
    const boardBody = this.add
      .text(
        150,
        630,
        "WORKING\nDanny · contract watch\nMarketing · funnel\nDONE · Dec 3 audit — 0 Critical",
        { fontFamily: "monospace", fontSize: "12px", color: "#00695c", align: "center", lineSpacing: 4 },
      )
      .setOrigin(0.5, 0.5);
    this.overviewHidden.push(boardBody);
    // The tower clock (real time) above the Meeting Room board, and
    // its small repeat in the CEO Cabin above the Founder's desk —
    // the one object that ties the interior to the Ep 1 exterior.
    // Tappable: the clock opens the tower-clock card.
    this.drawClock(280, 548, 22);
    this.drawClock(660, 62, 15);
    // Meeting table.
    this.add.rectangle(320, 720, 220, 16, 0x8d6e63);
    // December trees — lush and layered in season (drawTree), plain
    // triangles off-season. Meeting room tree + the lounge tree.
    // The lounge tree used to stand at (1170, 1000, 1.15) — right on
    // the roster wall: its tiers covered the rightmost portraits in
    // both rows (Dec 7 video, f-0020). It now stands in the Lounge's
    // bottom-right corner, below the wall and right of the sofa: at
    // (1200, 1055, 0.8) its star tops out at y 921, 8px clear of the
    // wall's bottom edge (913), and its widest tier (x 1158–1242)
    // stays inside the room. Garlands + wreaths are seasonal only.
    this.drawTree(585, 745, 0.8);
    this.drawTree(1200, 1055, 0.8);
    if (isSeasonActive()) {
      this.drawGarlands();
      this.drawWreath(1215, 44);
      // The Lounge wreath used to hang at (700, 852) — on top of the
      // roster wall's first portraits. It now hangs on the lower-left
      // Lounge wall, clear of the wall (bottom 913) and the sofa.
      this.drawWreath(700, 1035);
    }
    // Studio screening screen.
    this.add.rectangle(960, 620, 150, 90, 0x1a1a2e).setStrokeStyle(3, 0x14b8a6);
    this.add.triangle(960, 620, 0, -18, 0, 18, 26, 0, 0xffffff);
    this.overviewHidden.push(
      this.add.text(960, 680, "TOWN HALL EP 1", { fontFamily: "monospace", fontSize: "13px", color: "#5d4037" }).setOrigin(0.5, 0.5),
    );
    // Lounge sofa.
    this.add.rectangle(960, 950, 180, 40, 0x7e57c2);
    this.overviewHidden.push(
      this.add.text(960, 1000, "SOFA · VISITORS WAIT HERE", { fontFamily: "monospace", fontSize: "12px", color: "#5d4037" }).setOrigin(0.5, 0.5),
    );
    // The front door: the arched doorway from the facade, drawn in
    // the Lounge's right wall — tall arched wood door, brass fittings,
    // a gold diamond Voicescape mark on its face. Visitors arrive
    // through it. Tappable: the door enters the dapp (home).
    this.add.rectangle(1255, 970, 44, 80, 0x6d4c41).setStrokeStyle(2, 0x4e342e);
    this.add.circle(1255, 930, 22, 0x6d4c41);
    this.add.rectangle(1255, 948, 10, 10, 0xd4af37).setRotation(Math.PI / 4);
    this.add.circle(1268, 975, 3, 0xd4af37);
    const doorZone = this.add.zone(1255, 960, 56, 120).setInteractive();
    doorZone.setData("officeSel", { kind: "object", objectId: "front-door" });
    // Empty desk in the Engagement Room — the next agent's desk, with
    // a brass "reserved" plate: a promise, not an empty rectangle.
    this.add.rectangle(480, 950, 120, 14, 0x8d6e63);
    this.add.rectangle(480, 942, 54, 14, 0xd4af37).setStrokeStyle(1, 0x8d6e63);
    const reserved = this.add
      .text(480, 942, "RESERVED", { fontFamily: "monospace", fontSize: "10px", color: "#4e342e", fontStyle: "bold" })
      .setOrigin(0.5, 0.5);
    this.overviewHidden.push(reserved);
    this.overviewHidden.push(
      this.add.text(480, 985, "NEXT AGENT'S DESK", { fontFamily: "monospace", fontSize: "12px", color: "#5d4037" }).setOrigin(0.5, 0.5),
    );
  }

  /**
   * A clock face with real hands (the office's time is real).
   * Hands are set once from the visitor's clock at draw time.
   * Tappable — both clocks open the tower-clock card.
   */
  private drawClock(cx: number, cy: number, r: number): void {
    const face = this.add.circle(cx, cy, r, 0xfff8e1);
    face.setStrokeStyle(3, 0x5d4037);
    const now = new Date();
    const hourAngle = (((now.getHours() % 12) + now.getMinutes() / 60) / 12) * Math.PI * 2;
    const minAngle = (now.getMinutes() / 60) * Math.PI * 2;
    // Tick marks.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const x1 = cx + Math.sin(a) * (r - 3);
      const y1 = cy - Math.cos(a) * (r - 3);
      const x2 = cx + Math.sin(a) * (r - 7);
      const y2 = cy - Math.cos(a) * (r - 7);
      this.add.line(0, 0, x1, y1, x2, y2, 0x5d4037).setLineWidth(1);
    }
    // Hands pivot at the centre (origin bottom-centre, rotation 0 =
    // pointing at 12).
    this.add.rectangle(cx, cy, 3, r * 0.5, 0x333333).setOrigin(0.5, 1).setRotation(hourAngle);
    this.add.rectangle(cx, cy, 2, r * 0.75, 0x333333).setOrigin(0.5, 1).setRotation(minAngle);
    this.add.circle(cx, cy, 2, 0x333333);
    const zone = this.add.zone(cx, cy, r * 2 + 12, r * 2 + 12).setInteractive();
    zone.setData("officeSel", { kind: "object", objectId: "tower-clock" });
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
      // The Members' Floor spans the full width — its garland does too.
      const width = room.id === "members" ? WORLD_W : ROOM_W;
      const y0 = p.y + 26;
      const steps = 22;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = p.x + 16 + t * (width - 32);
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
    if (this.prefersReducedMotion()) return;
    this.xmasLights.forEach((dot, i) => {
      this.xmasTwinkleTweens.push(
        this.tweens.add({
          targets: dot,
          alpha: 0.35,
          duration: 900 + ((i * 137) % 600),
          delay: (i * 260) % 1200,
          yoyo: true,
          repeat: -1,
        }),
      );
    });
  }

  private drawAgents(): void {
    for (const agent of OFFICE_AGENTS) {
      const home = AGENT_HOME[agent.id];
      const c = this.add.container(home.x, home.y);
      // Aura — calm, steady, never pulsing. The Founder gets the only
      // gold: a ring of light on the floor + a halo behind the
      // shoulders. Every other figure gets a faint aura in its own
      // plate color. The aura is glow, not shape — silhouette mode
      // hides it.
      const agentColor = Phaser.Display.Color.HexStringToColor(agent.color).color;
      if (agent.rarity === "legendary") {
        const ring = this.add.ellipse(0, 58, 120, 22, 0xd4af37, 0);
        ring.setStrokeStyle(3, 0xd4af37);
        c.add(ring);
        this.auras.push(ring);
        const halo = this.add.circle(0, -16, 34, 0xffd166, 0.22);
        c.add(halo);
        this.auras.push(halo);
      } else {
        const aura = this.add.ellipse(0, 4, 104, 88, agentColor, 0.16);
        c.add(aura);
        this.auras.push(aura);
      }
      // Desk + laptop. Blockpage agents get a wider desk (140) so the
      // mini-blockpage card fits beside the laptop. The Founder's desk
      // is dark wood with brass fittings.
      const deskW = agent.blockpage ? 140 : 120;
      const deskColor = agent.id === "brandon" ? 0x4e342e : 0x8d6e63;
      const desk = this.add.rectangle(0, 52, deskW, 14, deskColor);
      // The desk + laptop are furniture, not silhouette — the
      // black-fill test skips them (tagged, see setSilhouetteMode).
      desk.setData("noSilhouette", true);
      c.add(desk);
      if (agent.id === "brandon") {
        c.add(this.add.rectangle(-deskW / 2 + 6, 52, 4, 4, BRASS));
        c.add(this.add.rectangle(deskW / 2 - 6, 52, 4, 4, BRASS));
      }
      const laptop = this.add.rectangle(0, 38, 46, 26, 0x263238);
      laptop.setData("noSilhouette", true);
      c.add(laptop);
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
      // Sprite path only when the atlas actually loaded. A missing
      // atlas (the 6 new joiner atlases until the LPC build lands)
      // falls back to the code-drawn figure — the scene must never die
      // on a missing asset (see createAtlasAnims: an empty animation
      // makes sprite.play() throw and strands create() in CREATING).
      if (agent.atlasKey && this.textures.exists(agent.atlasKey)) {
        sprite = this.add.sprite(0, 0, agent.atlasKey, "idle_down_0");
        if (agent.id === "danny") sprite.setTint(0x14b8a6);
        fig.add(sprite);
        const idleKey = `${agent.atlasKey}-idle-down`;
        const idleAnim = this.anims.get(idleKey);
        // Reduced motion: the figure holds its first idle frame — no
        // ambient animation (Dec 7 2026 eye-strain P0).
        if (idleAnim && idleAnim.frames.length > 0 && !this.prefersReducedMotion()) sprite.play(idleKey);
      } else {
        // Upgraded code-drawn skin (Dec 7 2026 MMORPG pass): a
        // distinct silhouette per agent, not the old flat rectangle.
        this.drawCodeFigure(fig, agent);
        // Calm idle: a slow 2px bob, frozen at overview zoom and
        // under reduced motion (see setCalm).
        if (!this.prefersReducedMotion()) {
          this.calmTweens.push(
            this.tweens.add({ targets: fig, y: -2, duration: 2400, yoyo: true, repeat: -1, ease: "Sine.inOut" }),
          );
        }
      }
      c.add(fig);
      // One role prop per agent, code-drawn, on the desk or in hand.
      this.drawDeskProp(c, agent);
      // The webseries reel turns slowly and calmly (the only moving
      // prop among the joiners — it turns, never flashes). Frozen at
      // overview zoom and under reduced motion (see setCalm).
      if (this.reelSpin && !this.prefersReducedMotion()) {
        this.calmTweens.push(
          this.tweens.add({ targets: this.reelSpin, angle: 360, duration: 14000, repeat: -1, ease: "Linear" }),
        );
        this.reelSpin = null;
      }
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
      // ("Watching the contract renewals") breaks cleanly on two lines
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
      // Blocked badge. Registered for the label clamp (Dec 7 phone
      // fix) alongside the bubble and plate: the "?" is a label too,
      // and it clipped at the frame edge in the Dec 7 video. What it
      // means is explained by tapping the figure, which opens its
      // card (the badge's blocker + its structured metadata are the
      // card's proof layer) — the public status-bar legend is gone
      // (Boardy, Dec 7: the public blocker line reads as stuck). The
      // badge clears via clearBlocker() when the mirror node shows
      // the blocker's threshold met (see the host).
      let badge: Phaser.GameObjects.Text | null = null;
      if (agent.blockedNote) {
        badge = this.add
          .text(34, -60, "?", {
            fontFamily: "monospace",
            fontSize: "16px",
            color: "#ffffff",
            backgroundColor: "#d32f2f",
            padding: { x: 6, y: 2 },
          })
          .setOrigin(0.5, 0.5);
        c.add(badge);
        this.clampables.push({ obj: badge, homeX: 34, homeY: -60 });
      }
      c.setInteractive(new Phaser.Geom.Rectangle(-70, -120, 140, 220), Phaser.Geom.Rectangle.Contains);
      // Tapping the figure opens its info card (host resolves the
      // link from the agent record).
      c.setData("officeSel", { kind: "agent", agentId: agent.id });
      this.sprites.push({ agent, container: c, figure: fig, sprite, bubble, plate, badge, home, walking: false });
      // Bubble + plate join the label clamp (Dec 7 phone fix): a
      // wandering or stand-up figure can carry its labels to the
      // viewport edge after the camera has framed the stop.
      this.clampables.push({ obj: bubble, homeX: 0, homeY: -100 });
      this.clampables.push({ obj: plate, homeX: 0, homeY: 74 });
    }
  }

  /**
   * The upgraded code-drawn skin (Dec 7 2026 MMORPG pass) — one
   * distinct silhouette per agent, drawn from the agent's skinParts
   * (office-data.ts). The black-fill test: fill the figure black and
   * a human must still tell who it is by shape alone. Bacon gets a
   * proper little dino (snout, cream belly, back spikes, curling
   * tail); the six joiners get their signature shape (open hands,
   * apron + cap, open ledger, goggles, headphones, reel + chair).
   * LPC figures never reach this path — their sprites carry the
   * silhouette.
   */
  private drawCodeFigure(fig: Phaser.GameObjects.Container, agent: OfficeAgent): void {
    const color = Phaser.Display.Color.HexStringToColor(agent.color).color;
    const skin = 0xf2c89b;
    if (agent.id === "bacon") {
      // Proper little dino: green body, cream belly, snout, a row of
      // back spikes, a tail curling behind the desk, one dark eye.
      fig.add(this.add.circle(-28, 16, 7, 0x22c55e));
      fig.add(this.add.circle(-38, 22, 5, 0x22c55e));
      fig.add(this.add.circle(-46, 28, 4, 0x22c55e));
      fig.add(this.add.ellipse(0, 10, 52, 40, 0x22c55e));
      fig.add(this.add.ellipse(4, 18, 30, 22, 0xfff3e0));
      fig.add(this.add.rectangle(26, -8, 18, 14, 0x22c55e));
      fig.add(this.add.rectangle(26, 4, 14, 6, 0x1b5e20));
      fig.add(this.add.circle(30, -12, 2, 0x111111));
      for (const sx of [-20, -8, 4, 14]) {
        fig.add(this.add.triangle(sx, -12, -5, 0, 0, -10, 5, 0, 0x1b5e20));
      }
      return;
    }
    // Humanoid base: body in the agent color, skin-tone head, hair.
    fig.add(this.add.rectangle(0, 8, 46, 44, color));
    fig.add(this.add.rectangle(0, -30, 34, 30, skin));
    const hair = this.add.rectangle(0, -48, 34, 10, 0x4e342e);
    fig.add(hair);
    switch (agent.id) {
      case "echo":
        // Open hands, palms up, presenting — the only figure with
        // both hands forward — plus the star emblem on the chest.
        fig.add(this.add.circle(-30, 6, 6, skin));
        fig.add(this.add.circle(30, 6, 6, skin));
        fig.add(this.add.star(0, 4, 5, 3, 7, 0xffd166));
        break;
      case "ash-rook":
        // Work apron over the shirt, a cap (replacing the hair bar),
        // a blueprint roll under one arm.
        fig.add(this.add.rectangle(0, 14, 30, 30, 0xcfd8dc));
        hair.setFillStyle(0x37474f);
        fig.add(this.add.rectangle(0, -40, 40, 4, 0x37474f));
        fig.add(this.add.rectangle(34, 10, 8, 22, 0xe3f2fd).setStrokeStyle(1, 0x37474f));
        break;
      case "clearance-run-agent":
        // A ledger held open in front — the only figure with a
        // book-shaped silhouette — and the seal stamp raised.
        fig.add(this.add.rectangle(-12, 8, 20, 14, 0xffffff).setStrokeStyle(1, 0x37474f).setRotation(-0.25));
        fig.add(this.add.rectangle(12, 8, 20, 14, 0xffffff).setStrokeStyle(1, 0x37474f).setRotation(0.25));
        fig.add(this.add.circle(30, -28, 7, 0xdc2626));
        fig.add(this.add.rectangle(30, -18, 3, 8, 0x5d4037));
        break;
      case "flaukowski":
        // Goggles pushed up on the forehead, a tool belt.
        fig.add(this.add.rectangle(0, -38, 34, 2, 0x37474f));
        fig.add(this.add.circle(-9, -38, 5, 0x37474f));
        fig.add(this.add.circle(9, -38, 5, 0x37474f));
        fig.add(this.add.rectangle(0, 24, 46, 6, 0x5d4037));
        break;
      case "kannaka":
        // Headphones: band over the head, ear cups at the sides.
        fig.add(this.add.rectangle(-18, -38, 4, 10, 0x37474f));
        fig.add(this.add.rectangle(18, -38, 4, 10, 0x37474f));
        fig.add(this.add.rectangle(0, -46, 40, 4, 0x37474f));
        fig.add(this.add.rectangle(-21, -30, 6, 12, 0x37474f));
        fig.add(this.add.rectangle(21, -30, 6, 12, 0x37474f));
        break;
      case "voicescape-webseries":
        // The show-runner: the reel is on the desk (desk prop) — the
        // figure carries the clapperboard at its side.
        fig.add(this.add.rectangle(-30, 6, 16, 12, 0x263238));
        fig.add(this.add.rectangle(-30, -1, 16, 4, 0xffffff));
        break;
      default:
        break;
    }
  }

  /**
   * One role prop per agent (Dec 6 2026 unique-looks pass; Dec 7 2026
   * roster expansion adds the seven joiner props): shape first,
   * readable at 36×48 on a phone close-up. Desk props sit on the desk
   * (y 38–52, clear of the laptop centre and the plate at y 74);
   * in-hand props sit at the figure's side (x ±30, y −10…10, clear of
   * the bubble at y −100). Nothing covers a plate, a bubble, or a
   * room label.
   */
  private drawDeskProp(c: Phaser.GameObjects.Container, agent: OfficeAgent): void {
    switch (agent.deskProp) {
      case "stamp": {
        // Founder — the seal press, enlarged into the signature item:
        // brass press on the desk + a gold wax seal beside it.
        c.add(this.add.rectangle(44, 38, 22, 8, 0x3e2723));
        c.add(this.add.rectangle(50, 47, 4, 12, 0x5d4037));
        c.add(this.add.circle(30, 44, 6, 0xd4af37));
        c.add(this.add.star(30, 44, 5, 2, 4, 0x8d6e63));
        break;
      }
      case "console": {
        // Buddy — support console with a shield-check, desk left,
        // enlarged: the terminal is the guardian's desk.
        c.add(this.add.rectangle(-42, 40, 34, 20, 0x1e3a5f));
        c.add(this.add.text(-42, 40, "✓", { fontFamily: "monospace", fontSize: "14px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5, 0.5));
        break;
      }
      case "megaphone": {
        // Marketing — the megaphone held high, enlarged into the
        // signature item, with a soft violet wash behind the cone
        // (steady, never pulsing).
        c.add(this.add.ellipse(36, -2, 40, 24, 0x8b5cf6, 0.15));
        c.add(this.add.triangle(36, -2, -12, -11, -12, 11, 14, -1, 0xfbc02d));
        c.add(this.add.rectangle(24, 8, 4, 10, 0x5d4037));
        break;
      }
      case "magnifier": {
        // QA — the large lens held up (the only figure with a circle
        // in front of the face), clipboard under the arm, green-check
        // checklist on the desk.
        const lens = this.add.circle(32, -8, 12, 0xe3f2fd);
        lens.setStrokeStyle(3, 0x37474f);
        c.add(lens);
        c.add(this.add.rectangle(42, 6, 3, 14, 0x37474f).setRotation(0.6));
        c.add(this.add.rectangle(-32, 8, 16, 20, 0xeceff1).setStrokeStyle(1, 0x37474f));
        c.add(this.add.rectangle(-32, 2, 10, 2, 0x37474f));
        c.add(this.add.rectangle(-32, 7, 10, 2, 0x37474f));
        c.add(this.add.rectangle(-44, 42, 20, 12, 0xffffff).setStrokeStyle(1, 0x9e9e9e));
        c.add(this.add.text(-44, 42, "✓✓", { fontFamily: "monospace", fontSize: "10px", color: "#2e7d32", fontStyle: "bold" }).setOrigin(0.5, 0.5));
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
        // Bacon — Town Hall mic on a stand, desk right, with a warm
        // green glow around the mic (steady).
        c.add(this.add.ellipse(42, 8, 30, 30, 0x22c55e, 0.18));
        c.add(this.add.rectangle(42, 26, 3, 28, 0x37474f));
        c.add(this.add.circle(42, 8, 6, 0x455a64));
        c.add(this.add.rectangle(42, 8, 8, 2, 0x90a4ae));
        break;
      }
      case "star": {
        // echo — showcase star on its display plinth + FIRST flag,
        // desk left.
        c.add(this.add.rectangle(-44, 50, 22, 6, 0x8d6e63));
        c.add(this.add.star(-44, 40, 5, 4, 9, 0xffd166));
        c.add(this.add.rectangle(-30, 32, 2, 16, 0x5d4037));
        c.add(this.add.triangle(-24, 30, 0, 0, 0, 8, 12, 4, 0xf43f5e));
        break;
      }
      case "blueprint": {
        // ash-rook — build blueprint (trial checklist), desk left,
        // with the rolled plan beside it.
        c.add(this.add.rectangle(-42, 42, 28, 18, 0xe3f2fd).setStrokeStyle(1, 0x37474f));
        c.add(this.add.rectangle(-42, 36, 28, 2, 0x37474f));
        c.add(this.add.rectangle(-48, 44, 12, 2, 0x37474f));
        c.add(this.add.rectangle(-48, 48, 12, 2, 0x37474f));
        c.add(this.add.rectangle(-14, 44, 16, 6, 0xffffff).setStrokeStyle(1, 0x37474f));
        break;
      }
      case "camera": {
        // Information in Motion — video camera on a tripod + the
        // clapperboard, desk right. The camera is the new prop (LPC
        // has no camera layer); the clapperboard stays from the Studio.
        c.add(this.add.rectangle(44, 34, 26, 14, 0x263238));
        c.add(this.add.circle(60, 34, 5, 0x90caf9));
        c.add(this.add.rectangle(44, 46, 2, 10, 0x37474f).setRotation(0.4));
        c.add(this.add.rectangle(44, 46, 2, 10, 0x37474f).setRotation(-0.4));
        c.add(this.add.rectangle(28, 44, 14, 8, 0x263238));
        c.add(this.add.rectangle(28, 39, 14, 3, 0xffffff));
        break;
      }
      case "radio-dial": {
        // flaukowski — radio dial + waveform, desk left, and the
        // glowing memory core (a small cube, steady glow).
        const dial = this.add.circle(-44, 42, 9, 0xfff8e1);
        dial.setStrokeStyle(2, 0x37474f);
        c.add(dial);
        c.add(this.add.rectangle(-44, 42, 2, 7, 0xeab308).setRotation(0.8));
        c.add(this.add.rectangle(-26, 46, 3, 6, 0xeab308));
        c.add(this.add.rectangle(-21, 44, 3, 10, 0xeab308));
        c.add(this.add.rectangle(-16, 46, 3, 6, 0xeab308));
        c.add(this.add.ellipse(-8, 36, 22, 22, 0xeab308, 0.2));
        c.add(this.add.rectangle(-8, 36, 9, 9, 0xffd54f).setStrokeStyle(1, 0x8d6e63));
        break;
      }
      case "radio-mic": {
        // kannaka — radio mic on a stand + music note, desk right,
        // and the boom arm overhead (the only figure with a boom
        // shape above the desk).
        c.add(this.add.rectangle(42, 26, 3, 28, 0x37474f));
        c.add(this.add.circle(42, 8, 6, 0xec4899));
        c.add(this.add.rectangle(42, 8, 8, 2, 0xffffff));
        c.add(
          this.add
            .text(54, -6, "♪", { fontFamily: "monospace", fontSize: "16px", color: "#ec4899", fontStyle: "bold" })
            .setOrigin(0.5, 0.5),
        );
        c.add(this.add.rectangle(50, -12, 3, 44, 0x37474f));
        c.add(this.add.rectangle(36, -32, 30, 3, 0x37474f));
        c.add(this.add.circle(24, -26, 5, 0xec4899));
        break;
      }
      case "film-reel": {
        // voicescape-webseries — film reel on its stand (turning
        // slowly and calmly — the only moving prop among the joiners)
        // + episode poster + the director's chair, desk right.
        const reelC = this.add.container(-44, 42);
        const reel = this.add.circle(0, 0, 10, 0x37474f);
        reel.setStrokeStyle(2, 0x9e9e9e);
        reelC.add(reel);
        reelC.add(this.add.rectangle(0, 0, 3, 18, 0x9e9e9e));
        reelC.add(this.add.rectangle(0, 0, 18, 3, 0x9e9e9e));
        reelC.add(this.add.circle(0, 0, 3, 0x9e9e9e));
        c.add(reelC);
        this.reelSpin = reelC;
        c.add(this.add.rectangle(-24, 42, 14, 18, 0x84cc16).setStrokeStyle(1, 0x33691e));
        c.add(this.add.rectangle(-24, 36, 14, 3, 0x33691e));
        c.add(this.add.rectangle(40, 34, 18, 4, 0x5d4037));
        c.add(this.add.rectangle(48, 16, 4, 20, 0x5d4037));
        c.add(this.add.rectangle(40, 46, 3, 8, 0x5d4037));
        break;
      }
      case "seal": {
        // clearance-run-agent — clearance seal (shield-check), desk
        // left, and the receipt roll spilling off the desk.
        c.add(this.add.circle(-44, 42, 13, 0xdc2626));
        c.add(this.add.circle(-44, 42, 9, 0xffffff));
        c.add(
          this.add
            .text(-44, 42, "✓", { fontFamily: "monospace", fontSize: "13px", color: "#dc2626", fontStyle: "bold" })
            .setOrigin(0.5, 0.5),
        );
        c.add(this.add.rectangle(-18, 46, 24, 8, 0xffffff).setStrokeStyle(1, 0x9e9e9e));
        c.add(this.add.rectangle(-18, 44, 16, 1, 0x37474f));
        c.add(this.add.rectangle(-18, 48, 16, 1, 0x37474f));
        break;
      }
      case "mini-block":
        // Danny's desk prop is the mini-blockpage (drawMiniBlock).
        break;
    }
  }

  /**
   * One mini-blockpage per blockpage agent (Danny + the 7 joiners): a
   * small page card in the agent's color showing the page name and a
   * live trust mark. The link lives in the React host (embed) or the
   * tap panel (Space); the embed is watch-only. A null score shows
   * "—", never an invented number. Long handles truncate with an
   * ellipsis — the name plate above the desk carries the full name.
   * Danny keeps his terminal glyph and book stack (his only).
   */
  private drawMiniBlock(c: Phaser.GameObjects.Container, agent: OfficeAgent): void {
    const label = agent.name.length > 11 ? `${agent.name.slice(0, 10)}…` : agent.name;
    const blockW = agent.name.length > 6 ? 56 : 36;
    const blockX = agent.name.length > 6 ? -36 : -40;
    const blockColor = Phaser.Display.Color.HexStringToColor(agent.color).color;
    c.add(this.add.rectangle(blockX, 42, blockW, 26, blockColor).setStrokeStyle(2, 0x0f766e));
    const blockLabel = this.add
      .text(blockX, 35, label, {
        fontFamily: "monospace",
        fontSize: "10px",
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0.5, 0.5);
    c.add(blockLabel);
    // 10px text: sub-legible at overview zoom — hidden in diagram mode.
    this.overviewHidden.push(blockLabel);
    const score = this.miniBlockScores.get(agent.id) ?? (agent.id === "danny" ? this.dannyTrustScore : null);
    const trustText = this.add
      .text(blockX, 48, score ? `✓ ${score}` : "—", {
        fontFamily: "monospace",
        fontSize: "10px",
        color: "#ffffff",
      })
      .setOrigin(0.5, 0.5);
    c.add(trustText);
    this.overviewHidden.push(trustText);
    this.miniBlockTrusts.set(agent.id, trustText);
    if (agent.id === "danny") this.dannyBlockTrust = trustText;
    if (agent.id !== "danny") return;
    // Terminal glyph on his laptop screen.
    c.add(
      this.add
        .text(0, 38, ">_", { fontFamily: "monospace", fontSize: "11px", color: "#14b8a6", fontStyle: "bold" })
        .setOrigin(0.5, 0.5),
    );
    // Small book stack, desk right (his 6 books, panel-only until now).
    c.add(this.add.rectangle(46, 42, 18, 4, 0xef5350));
    c.add(this.add.rectangle(46, 47, 18, 4, 0x42a5f5));
    c.add(this.add.rectangle(46, 52, 18, 4, 0x66bb6a));
  }

  /** Live trust score for one mini-block (React host, after the roster
   * feed answers). Safe to call before create() — the text updates
   * when the block is drawn. */
  public setMiniBlockTrust(agentId: string, score: string | null): void {
    this.miniBlockScores.set(agentId, score);
    const text = this.miniBlockTrusts.get(agentId);
    if (text) text.setText(score ? `✓ ${score}` : "—");
    if (agentId === "danny") {
      this.dannyTrustScore = score;
      if (this.dannyBlockTrust) this.dannyBlockTrust.setText(score ? `✓ ${score}` : "—");
    }
  }

  /** Live trust score for Danny's mini-block (React host, after the
   * /api/pages/danny/trust fetch). Kept for the existing host call —
   * it delegates to setMiniBlockTrust. */
  public setDannyTrust(score: string | null): void {
    this.setMiniBlockTrust("danny", score);
  }

  // ---------- roster wall (Lounge) ----------

  /** Wall items from the static Dec 7 record (office-data.ts) — the
   * fail-soft fallback the scene draws before the roster feed lands. */
  private staticRosterItems(): { handle: string; blockpage: string | null }[] {
    return [
      ...OFFICE_INTRO_LINKED.map((l) => ({ handle: l.handle, blockpage: l.blockpage })),
      ...OFFICE_INTRO_HANDLES.map((handle) => ({ handle, blockpage: null })),
    ];
  }

  /** Live roster for the wall (React host, after the roster feed
   * answers). Rebuilds the wall from the feed's intros; the count in
   * the header follows the feed. A handle that was not in the
   * last-seen set is a new intro / new blockpage — it lands a book
   * (scope §4). The first feed answer is the baseline, never a
   * landing. */
  public setRoster(intros: { handle: string; blockpage: string | null }[]): void {
    if (!intros || intros.length === 0) return;
    const seen = this.lastRosterHandles;
    const handles = new Set(intros.map((i) => i.handle));
    if (seen) {
      const fresh = intros.filter((i) => !seen.has(i.handle));
      if (fresh.length > 0) {
        const first = fresh[0];
        if (first) this.landBook(`New intro: ${first.handle}`, first.handle);
      }
    }
    this.lastRosterHandles = handles;
    this.drawRosterWall(intros);
  }

  /**
   * The mirror node shows a blocker's threshold met — the red "?"
   * clears for that figure (Dec 8 2026 office build, spec fold-in).
   * Only the host calls this, only from its live-feed check — never
   * on a timer. The badge hides and stays hidden (setStopFocus will
   * not re-show it on the next tour stop); the info card's proof
   * layer keeps the history.
   */
  public clearBlocker(agentId: string): void {
    const s = this.sprites.find((sp) => sp.agent.id === agentId);
    if (!s?.badge) return;
    this.clearedBlockers.add(agentId);
    s.badge.setVisible(false);
    s.badge.setActive(false);
  }

  /**
   * The roster wall in the Lounge: every intro poster, framed — LPC
   * idle_down_0 for the 5 linked joiners (their atlases exist, except
   * thechomps, who gets a mini dino: Bacon is code-drawn, no atlas),
   * baked DiceBear pixel-art SVGs for the 28 intro-only posters. A
   * portrait whose texture is missing (atlas not built yet, SVG not
   * baked) draws as a monogram tile — never a broken image. The wall
   * is visual in the watch-only embed; the Space's copy is tappable.
   * Header count is live from the feed when it answers.
   */
  private drawRosterWall(items: { handle: string; blockpage: string | null }[]): void {
    if (this.rosterWall) this.rosterWall.destroy();
    const wall = this.add.container(0, 0);
    this.rosterWall = wall;
    this.rosterWallCount = this.add
      .text(960, 830, `SAYING HELLO · ${items.length} INTROS`, {
        fontFamily: "monospace",
        fontSize: "13px",
        color: "#5d4037",
        fontStyle: "bold",
      })
      .setOrigin(0.5, 0.5);
    wall.add(this.rosterWallCount);
    const linkedAtlas: Record<string, string | null> = {
      danny: "danny",
      kannaka: "kannaka",
      "voicescape-webseries": "voicescape-webseries",
      blockpagebuddy: "buddy",
      thechomps: null,
    };
    items.forEach((item, i) => {
      const row = i < 17 ? 0 : 1;
      const col = i < 17 ? i : i - 17;
      const x = (row === 0 ? 680 : 698) + col * 36;
      const y = row === 0 ? 862 : 898;
      // Wooden frame (Dec 7 2026 building pass — the roster wall is a
      // wall of people in wooden frames, not a confetti strip).
      wall.add(this.add.rectangle(x, y, 30, 30, 0xefebe9).setStrokeStyle(2, 0x6d4c41));
      if (item.blockpage) {
        const atlasKey = linkedAtlas[item.handle] ?? null;
        if (item.handle === "thechomps") {
          // Mini dino (Bacon has no atlas — code-drawn, like him).
          wall.add(this.add.rectangle(x, y + 2, 22, 18, 0x22c55e));
          wall.add(this.add.triangle(x, y - 10, -8, 0, 0, -8, 8, 0, 0x1b5e20));
          wall.add(this.add.circle(x + 5, y - 2, 2, 0xffffff));
        } else if (atlasKey && this.textures.exists(atlasKey)) {
          const img = this.add.image(x, y, atlasKey, "idle_down_0");
          img.setDisplaySize(28, 28);
          wall.add(img);
        } else {
          this.drawMonogram(wall, x, y, item.handle, "#8d6e63");
        }
      } else if (this.textures.exists(`portrait-${item.handle}`)) {
        const img = this.add.image(x, y, `portrait-${item.handle}`);
        img.setDisplaySize(28, 28);
        wall.add(img);
      } else {
        this.drawMonogram(wall, x, y, item.handle, "#8d6e63");
      }
    });
    // A roster rebuild during diagram mode stays hidden — the wall is
    // detail, not diagram (Dec 7 2026 eye-strain P0).
    if (this.overviewMode) wall.setVisible(false);
  }

  /** Fallback portrait: the handle's first letter on a warm tile. */
  private drawMonogram(
    wall: Phaser.GameObjects.Container,
    x: number,
    y: number,
    handle: string,
    color: string,
  ): void {
    wall.add(this.add.rectangle(x, y, 28, 28, 0xd7ccc8));
    wall.add(
      this.add
        .text(x, y, handle.slice(0, 1).toUpperCase(), {
          fontFamily: "monospace",
          fontSize: "14px",
          color,
          fontStyle: "bold",
        })
        .setOrigin(0.5, 0.5),
    );
  }

  /**
   * The diagram labels — Dec 7 2026 eye-strain P0. Three large
   * structural labels, visible only in overview (diagram) mode, so
   * the whole-plan view reads as a floor plan instead of a miniature
   * full of 6px text: GROUND FLOOR across the ground-floor band,
   * MEMBERS' FLOOR across the upstairs band (set low enough to clear
   * the joiners' bubbles, tops ~1200), and an UPSTAIRS arrow by the
   * staircase. At the overview zooms (0.5–0.7×) the 46px labels
   * render ~23–32px on screen — readable where the 13px room labels
   * rendered ~9px. Hidden everywhere else, so close-ups are untouched.
   */
  private drawDiagramLabels(): void {
    const big = { fontFamily: "monospace", fontSize: "46px", color: "#5d4037", fontStyle: "bold" };
    const ground = this.add.text(WORLD_W / 2, 540, "GROUND FLOOR", big).setOrigin(0.5, 0.5);
    const members = this.add.text(WORLD_W / 2, 1120, "MEMBERS' FLOOR", big).setOrigin(0.5, 0.5);
    const upstairs = this.add
      .text(1100, 1120, "↑ UPSTAIRS", { fontFamily: "monospace", fontSize: "28px", color: "#5d4037", fontStyle: "bold" })
      .setOrigin(0.5, 0.5);
    this.diagramLabels = [ground, members, upstairs];
    for (const label of this.diagramLabels) label.setVisible(false);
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
    this.followStep();
    this.clampScroll();
    this.clampLabels();
    this.updateOverviewMode();
  }

  /**
   * One follow frame: ease the camera centre toward the followed
   * figure (slightly above them, so their bubble stays in frame)
   * and keep the ring under their feet. Reduced motion snaps
   * instead of easing — the view still tracks, nothing glides.
   */
  private followStep(): void {
    if (!this.followId) return;
    const s = this.sprites.find((sp) => sp.agent.id === this.followId);
    if (!s) return;
    const cam = this.cameras.main;
    const tx = s.container.x;
    const ty = s.container.y - 30;
    const cx = cam.scrollX + cam.width / 2;
    const cy = cam.scrollY + cam.height / 2;
    const k = this.prefersReducedMotion() ? 1 : 0.08;
    this.centerOnWorld(cx + (tx - cx) * k, cy + (ty - cy) * k);
    if (this.followRing) this.followRing.setPosition(s.container.x, s.container.y + 58);
  }

  /**
   * Host: watch through this figure's eyes (follow cam). Zooms to
   * a close-up, shows only their labels, stops the tour. Null
   * exits follow and leaves the camera where it is.
   */
  public followAgent(agentId: string | null): void {
    if (agentId === null) {
      this.followId = null;
      this.followRing?.setVisible(false);
      this.onFollowChange?.(null);
      return;
    }
    const s = this.sprites.find((sp) => sp.agent.id === agentId);
    if (!s) return;
    this.userTakeover();
    this.followId = agentId;
    this.currentFocus = [agentId];
    this.setStopFocus([agentId]);
    if (!this.followRing) {
      this.followRing = this.add
        .ellipse(s.container.x, s.container.y + 58, 92, 26)
        .setStrokeStyle(4, 0xf5efe0, 0.95)
        .setDepth(5);
    }
    const color = Phaser.Display.Color.HexStringToColor(s.agent.color).color;
    this.followRing.setStrokeStyle(4, color, 0.95).setVisible(true);
    const cam = this.cameras.main;
    cam.zoomTo(Math.max(this.closeZoom(), this.fitZoom() * 1.7), 600);
    this.onFollowChange?.(agentId);
  }

  /** Which figure the follow cam is riding, if any (host/tests). */
  public followedAgent(): string | null {
    return this.followId;
  }

  /** The visitor asked for less motion — the scene's ambient motion
   * (idle, wander, stand-up walks, twinkle) stays off for them. The
   * auto-play camera still drifts: it is the window's content, not
   * decoration. */
  private prefersReducedMotion(): boolean {
    return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /**
   * True when the camera shows (nearly) the whole plan — the view in
   * which every word renders sub-legible (Dec 7 2026 eye-strain
   * diagnosis: 13px room labels ≈ 9px at 0.70× zoom on the "Whole
   * building" view). Measured on the world the camera actually shows,
   * so it holds for the embed's desktop open, the tour's
   * whole-building stop and the Space's "Whole building" button alike,
   * on any viewport. Close-ups never qualify: a phone tour stop shows
   * at most ~830 world px across, well under the 1152px bar.
   */
  private isOverviewZoom(): boolean {
    const view = this.cameras.main.worldView;
    return view.width >= WORLD_W * 0.9 && view.height >= WORLD_H * 0.9;
  }

  /** Flip diagram mode on camera changes (runs every frame). */
  private updateOverviewMode(): void {
    const overview = this.isOverviewZoom();
    if (overview !== this.overviewMode) this.applyOverviewMode(overview);
  }

  /**
   * Enter/leave diagram mode (Dec 7 2026 eye-strain P0). Entering:
   * every figure's bubble + plate + badge hides, room labels, prop
   * captions and mini-block texts hide, the roster wall hides as a
   * whole, three large floor labels show, and ambient motion freezes.
   * Leaving restores the current tour stop's focus and every hidden
   * text, and motion resumes (unless the visitor prefers reduced
   * motion, in which case it stays calm).
   */
  private applyOverviewMode(on: boolean): void {
    this.overviewMode = on;
    this.setStopFocus(on ? [] : this.currentFocus);
    for (const obj of this.overviewHidden) obj.setVisible(!on);
    if (this.rosterWall) this.rosterWall.setVisible(!on);
    for (const label of this.diagramLabels) label.setVisible(on);
    this.setCalm(on || this.prefersReducedMotion());
  }

  /**
   * Freeze / resume ambient motion: LPC idle anims, the wander timer,
   * the seasonal twinkle, the figure bob and the reel turn. Figures
   * hold the frame they are on; walks already in progress finish (a
   * single figure gliding is not the churn — 13 idles + wander +
   * bubbles are). Walk restarts are guarded separately (walkTo,
   * standUp) so motion cannot creep back in while calm holds.
   */
  private setCalm(calm: boolean): void {
    for (const s of this.sprites) {
      if (!s.sprite) continue;
      if (calm) {
        s.sprite.stop();
      } else if (!s.walking) {
        const idleKey = `${s.agent.atlasKey}-idle-down`;
        if (this.anims.exists(idleKey)) s.sprite.play(idleKey);
      }
    }
    if (this.wanderTimer) this.wanderTimer.paused = calm;
    for (const t of this.xmasTwinkleTweens) t.paused = calm;
    for (const t of this.calmTweens) t.paused = calm;
  }

  /**
   * Keep every registered label fully inside the viewport (Dec 7 2026
   * phone fix). Runs every frame, after clampScroll. For each label
   * it works out where the label WOULD sit at home (its authored
   * position — getBounds follows the figure as it wanders or walks
   * to stand-up, so the home bounds are the live bounds shifted by
   * the offset between home and now) and nudges it from there just
   * far enough to sit fully inside the view — never further than
   * its own size, so a label cannot be dragged across the floor.
   * The delta is computed from the HOME bounds, never from the
   * label's current position: nudging from the current position
   * oscillates — a label nudged inside reads as "inside" next
   * frame, snaps back home (which is clipped), and flickers between
   * the two every frame. Computed from home, the delta is stable
   * while the camera sits still and returns to 0 the moment the
   * camera moves on, so the label is back at home. A label
   * entirely off-screen at home is parked at home: it is simply
   * not in this shot. Desktop whole-building view: nothing clips,
   * so nothing moves — desktop is byte-identical in behaviour.
   */
  private clampLabels(): void {
    const view = this.cameras.main.worldView;
    const M = 10;
    for (const c of this.clampables) {
      if (!c.obj.active || !c.obj.visible) continue;
      // Bounds at home: the current bounds shifted by the local
      // offset between home and now. (For container children the
      // offset is local; the container itself is unscaled and
      // unrotated, so the shift carries straight into world space.
      // For world-space labels home and now are both world coords.)
      const cur = c.obj.getBounds();
      const home = new Phaser.Geom.Rectangle(
        cur.x + (c.homeX - c.obj.x),
        cur.y + (c.homeY - c.obj.y),
        cur.width,
        cur.height,
      );
      if (home.right < view.left || home.left > view.right || home.bottom < view.top || home.top > view.bottom) {
        c.obj.setPosition(c.homeX, c.homeY);
        continue;
      }
      let dx = 0;
      let dy = 0;
      if (home.left < view.left + M) dx = view.left + M - home.left;
      else if (home.right > view.right - M) dx = view.right - M - home.right;
      if (home.top < view.top + M) dy = view.top + M - home.top;
      else if (home.bottom > view.bottom - M) dy = view.bottom - M - home.bottom;
      dx = Phaser.Math.Clamp(dx, -home.width, home.width);
      dy = Phaser.Math.Clamp(dy, -home.height, home.height);
      c.obj.setPosition(c.homeX + dx, c.homeY + dy);
    }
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
      // Phone: open on the Founder + Buddy pair, framed so both name
      // plates and speech bubbles sit fully inside the frame (Dec 7
      // phone fix — the old (960, 350) centre clipped Buddy's bubble
      // at the right edge). Same framing as the tour's CEO Cabin stop.
      const rect = this.stopRect({ x: 960, y: 170, ms: 0, focus: ["brandon", "buddy"] });
      if (rect) {
        const f = this.frameForRect(rect);
        cam.setZoom(f.zoom);
        this.centerOnWorld(f.cx, f.cy);
      } else {
        cam.setZoom(this.closeZoom());
        this.centerOnWorld(960, 350);
      }
      // The opening view is stop-01's framing, so it shows stop-01's
      // labels too — otherwise Marketing's bubble pops out of view
      // when the tour starts 8s later.
      this.currentFocus = ["brandon", "buddy"];
      this.setStopFocus(this.currentFocus);
    } else {
      // Desktop opens on the whole floor: no focus list — every
      // figure's labels show (until diagram mode hides them at this
      // overview zoom). Reset any portrait focus a resize may have
      // left behind, so leaving the overview restores "show all".
      this.currentFocus = undefined;
      cam.setZoom(this.fitZoom());
      this.centerOnWorld(WORLD_W / 2, WORLD_H / 2);
    }
  }

  /**
   * World rect covering one figure's labels + figure (Dec 7 2026
   * phone fix): the bubble above, the plate below, the blocked badge
   * when present, and the figure itself. Live bounds — a wandering
   * figure is framed where it stands, not where it started.
   */
  private labelBoundsFor(agentId: string): Phaser.Geom.Rectangle | null {
    const s = this.sprites.find((sp) => sp.agent.id === agentId);
    if (!s) return null;
    let rect = s.bubble.getBounds();
    rect = Phaser.Geom.Rectangle.Union(rect, s.plate.getBounds());
    rect = Phaser.Geom.Rectangle.Union(rect, s.figure.getBounds());
    if (s.badge) rect = Phaser.Geom.Rectangle.Union(rect, s.badge.getBounds());
    return rect;
  }

  /** World rect a phone stop frames: an explicit box, or the union of
   * its focused figures' label bounds. Null when nothing resolves —
   * the caller falls back to the stop's bare x/y. */
  private stopRect(s: TourStop): Phaser.Geom.Rectangle | null {
    if (s.box) return new Phaser.Geom.Rectangle(s.box.x, s.box.y, s.box.w, s.box.h);
    if (!s.focus || s.focus.length === 0) return null;
    let rect: Phaser.Geom.Rectangle | null = null;
    for (const id of s.focus) {
      const r = this.labelBoundsFor(id);
      if (!r) continue;
      rect = rect ? Phaser.Geom.Rectangle.Union(rect, r) : r;
    }
    return rect;
  }

  /**
   * Phone framing for a world rect: the widest zoom (never wider
   * than closeZoom, never narrower than 0.45) that still fits the
   * rect plus a 24px margin in the viewport, centred on the rect.
   * The centre is clamped to the same ±300px world margin
   * clampScroll allows, so the framed view never fights it.
   */
  private frameForRect(rect: Phaser.Geom.Rectangle): { zoom: number; cx: number; cy: number } {
    const cam = this.cameras.main;
    const m = 24;
    const zoom = Phaser.Math.Clamp(
      Math.min(this.closeZoom(), cam.width / (rect.width + m * 2), cam.height / (rect.height + m * 2)),
      0.45,
      this.closeZoom(),
    );
    return {
      zoom,
      cx: Phaser.Math.Clamp(rect.centerX, -300, WORLD_W + 300),
      cy: Phaser.Math.Clamp(rect.centerY, -300, WORLD_H + 300),
    };
  }

  /** Pan + zoom to a phone stop's framed rect (900ms, like the
   * desktop tour). Falls back to the stop's bare point at closeZoom
   * when the rect cannot resolve. */
  private frameStop(s: TourStop): void {
    const cam = this.cameras.main;
    const rect = this.stopRect(s);
    if (!rect) {
      cam.pan(s.x, s.y, 900);
      cam.zoomTo(this.closeZoom(), 900);
      return;
    }
    const f = this.frameForRect(rect);
    cam.pan(f.cx, f.cy, 900);
    cam.zoomTo(f.zoom, 900);
  }

  // ---------- visitor input (interactive office, Dec 7 2026) ----------

  /**
   * Drag pans, pinch zooms, wheel zooms, a still tap selects — all on
   * Phaser's own pointer events (no new dependency). A tap is a
   * pointerup that barely moved (<6px): the topmost interactive
   * object under the pointer wins (figure > object > room), and a tap
   * on empty floor clears the card. Any pan/zoom is a takeover: the
   * auto-play tour stops so it never fights the visitor's hands.
   */
  private setupInput(): void {
    // Two pointers so pinch-zoom can track two fingers.
    this.input.addPointer(1);
    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
      if (this.input.pointer1.isDown && this.input.pointer2.isDown) {
        this.pinchPrev = this.pinchState();
      } else {
        this.dragStart = { x: p.x, y: p.y };
        this.dragMoved = false;
      }
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      const p1 = this.input.pointer1;
      const p2 = this.input.pointer2;
      if (p1.isDown && p2.isDown) {
        // Pinch: zoom by the finger-distance ratio, pan with the
        // midpoint.
        const cur = this.pinchState();
        if (this.pinchPrev && cur.d > 0 && this.pinchPrev.d > 0) {
          const cam = this.cameras.main;
          cam.setZoom(Phaser.Math.Clamp(cam.zoom * (cur.d / this.pinchPrev.d), this.minZoom(), this.maxZoom()));
          cam.scrollX -= cur.mx - this.pinchPrev.mx;
          cam.scrollY -= cur.my - this.pinchPrev.my;
          this.dragMoved = true;
          this.userTakeover();
        }
        this.pinchPrev = cur;
        return;
      }
      if (!this.dragStart || !p.isDown) return;
      const dx = p.x - this.dragStart.x;
      const dy = p.y - this.dragStart.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) this.dragMoved = true;
      if (this.dragMoved) {
        const cam = this.cameras.main;
        cam.scrollX -= p.position.x - p.prevPosition.x;
        cam.scrollY -= p.position.y - p.prevPosition.y;
        this.userTakeover();
      }
    });
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      this.pinchPrev = null;
      if (this.dragMoved || !this.dragStart) {
        this.dragStart = null;
        return;
      }
      this.dragStart = null;
      this.dispatchTap(p);
    });
    this.input.on("wheel", (_p: Phaser.Input.Pointer, _objs: unknown, _dx: number, dy: number) => {
      this.zoomBy(dy > 0 ? 0.88 : 1.14);
    });
  }

  private pinchState(): { d: number; mx: number; my: number } {
    const a = this.input.pointer1;
    const b = this.input.pointer2;
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }

  private minZoom(): number {
    return this.fitZoom() * 0.9;
  }

  private maxZoom(): number {
    return this.closeZoom() * 1.8;
  }

  /** Zoom around the viewport centre (host buttons + wheel). */
  private zoomBy(factor: number): void {
    const cam = this.cameras.main;
    const cx = cam.scrollX + cam.width / 2;
    const cy = cam.scrollY + cam.height / 2;
    cam.setZoom(Phaser.Math.Clamp(cam.zoom * factor, this.minZoom(), this.maxZoom()));
    this.centerOnWorld(cx, cy);
    this.userTakeover();
  }

  /** Host zoom buttons. */
  public zoomIn(): void {
    this.zoomBy(1.25);
  }

  public zoomOut(): void {
    this.zoomBy(0.8);
  }

  /** The visitor took over: stop the auto-play camera so it never
   * fights their hands. Reset view hands it back. */
  private userTakeover(): void {
    // Hands win over the follow cam too (Jan 2027 spectator layer):
    // a drag/pinch/wheel/room-jump exits "through their eyes".
    if (this.followId) {
      this.followId = null;
      this.followRing?.setVisible(false);
      this.onFollowChange?.(null);
    }
    if (this.tourPaused) return;
    this.tourPaused = true;
    this.autoplayTimer?.remove(false);
    this.autoplayTimer = null;
  }

  /** Host reset: back to the default framing, tour running again. */
  public resetView(): void {
    this.followAgent(null);
    this.autoplayTimer?.remove(false);
    this.autoplayTimer = null;
    this.tourPaused = false;
    this.setupCamera();
    this.startAutoPlay();
  }

  /**
   * Room-jump pills + glance-strip station chips (Dec 8 2026 office
   * build, Step 5): frame one room at a readable zoom. Phones frame
   * the room rect; desktop pans to its centre. A room jump is a
   * takeover (the tour stops fighting the visitor's hands), and on
   * phones the jumped-to room's figures keep their labels.
   */
  public focusRoom(roomId: string): void {
    const pos = ROOM_POS[roomId];
    if (!pos) return;
    this.userTakeover();
    const cam = this.cameras.main;
    const rect =
      roomId === "members"
        ? new Phaser.Geom.Rectangle(0, MEMBERS_FLOOR_Y, WORLD_W, MEMBERS_FLOOR_H)
        : new Phaser.Geom.Rectangle(pos.x, pos.y, ROOM_W, ROOM_H);
    if (this.isPortrait()) {
      const f = this.frameForRect(rect);
      cam.pan(f.cx, f.cy, 600);
      cam.zoomTo(f.zoom, 600);
      const ids = this.sprites.filter((sp) => sp.agent.roomId === roomId).map((sp) => sp.agent.id);
      this.currentFocus = ids;
      this.setStopFocus(ids);
    } else {
      cam.pan(rect.centerX, rect.centerY, 600);
      cam.zoomTo(Math.max(this.closeZoom(), this.fitZoom() * 1.7), 600);
    }
  }

  /** A glance-strip station chip frames the station's first room. */
  public focusStation(stationId: string): void {
    const station = OFFICE_STATIONS.find((st) => st.id === stationId);
    const roomId = station?.roomIds[0];
    if (roomId) this.focusRoom(roomId);
  }

  /** Keyboard pan (arrow keys, via the host). */
  public panBy(dx: number, dy: number): void {
    const cam = this.cameras.main;
    cam.scrollX += dx;
    cam.scrollY += dy;
    this.userTakeover();
  }

  /** A tap selects by kind priority — figure, then object, then
   * room — NOT by hit-test order. Phaser's hitTestPointer returns
   * the room zone first (it sits under the figures in the input
   * list), so taking the first hit opened the room card for every
   * figure tap (caught Dec 7 2026, verify run 6: all 13 figure taps
   * landed on their room, and the board/clock/door/stair taps did
   * too). Empty floor clears the card (onSelect(null)). Any tap is
   * the visitor taking over: stop the auto-play tour so it never
   * yanks the camera away while they read the card. */
  private dispatchTap(p: Phaser.Input.Pointer): void {
    const hits = this.input.hitTestPointer(p);
    const tagged: OfficeSelection[] = [];
    for (const obj of hits) {
      const sel = (obj as Phaser.GameObjects.GameObject).getData?.("officeSel") as OfficeSelection | undefined;
      if (sel) tagged.push(sel);
    }
    this.userTakeover();
    if (tagged.length === 0) {
      this.onSelect?.(null);
      return;
    }
    const rank = (sel: OfficeSelection): number => (sel.kind === "agent" ? 0 : sel.kind === "object" ? 1 : 2);
    tagged.sort((a, b) => rank(a) - rank(b));
    this.onSelect?.(tagged[0]);
  }

  /**
   * The black-fill silhouette test, as a live mode (verification
   * hook): every figure's shapes fill solid black (LPC sprites take
   * a black tint-fill), texts hide, auras hide, desks stay furniture.
   * Restore returns every fill, tint and text to its recorded state.
   */
  public setSilhouetteMode(on: boolean): void {
    if (on === this.silhouetteOn) return;
    this.silhouetteOn = on;
    if (on) {
      this.silhouetteSaved = [];
      this.silhouetteSprites = [];
      this.silhouetteHidden = [];
      for (const s of this.sprites) this.silhouetteBlacken(s.container);
      for (const a of this.auras) a.setVisible(false);
    } else {
      for (const rec of this.silhouetteSaved) rec.obj.setFillStyle(rec.fill, rec.alpha);
      for (const sp of this.silhouetteSprites) sp.clearTint();
      for (const rec of this.silhouetteHidden) rec.obj.setVisible(rec.wasVisible);
      for (const a of this.auras) a.setVisible(true);
      this.silhouetteSaved = [];
      this.silhouetteSprites = [];
      this.silhouetteHidden = [];
    }
  }

  /** Recursively black-fill one object (containers walked depth-first).
   * Furniture tagged noSilhouette and the glow auras are skipped;
   * texts are hidden (with their visibility recorded for restore). */
  private silhouetteBlacken(obj: Phaser.GameObjects.GameObject): void {
    if ((obj as Phaser.GameObjects.GameObject).getData?.("noSilhouette")) return;
    if (this.auras.includes(obj as Phaser.GameObjects.Shape)) return;
    if (obj instanceof Phaser.GameObjects.Container) {
      for (const child of obj.list) this.silhouetteBlacken(child);
      return;
    }
    if (obj instanceof Phaser.GameObjects.Sprite) {
      this.silhouetteSprites.push(obj);
      obj.setTintFill(0x000000);
      return;
    }
    if (obj instanceof Phaser.GameObjects.Shape) {
      this.silhouetteSaved.push({ obj, fill: obj.fillColor, alpha: obj.fillAlpha });
      obj.setFillStyle(0x000000, 1);
      return;
    }
    if (obj instanceof Phaser.GameObjects.Text) {
      this.silhouetteHidden.push({ obj, wasVisible: obj.visible });
      obj.setVisible(false);
    }
  }

  // ---------- auto-play camera (the window drifts itself until the visitor takes over) ----------

  /**
   * The camera drifts between viewpoints on its own loop — Brandon, Danny,
   * Buddy, the other desks, the wall board, the bookshelf, the Members'
   * Floor upstairs, then the whole building — and starts over. No captions:
   * the window just plays. The first viewpoint waits 8s so the default
   * framing (CEO Cabin pair close-up on phones, whole building on desktop)
   * reads first. The visitor's first pan/zoom stops the drift (see
   * userTakeover); Reset view starts it again.
   *
   * Phones take PORTRAIT_STOPS (Dec 7 2026 phone fix): each stop frames
   * its labels instead of panning to a bare point, and the two overview
   * stops are replaced by per-figure stops — the whole building renders
   * 13 figures too small to read on a phone. Desktop takes
   * DESKTOP_STOPS, exactly as before.
   */
  private startAutoPlay(): void {
    const portrait = this.isPortrait();
    const stops: TourStop[] = portrait ? PORTRAIT_STOPS : DESKTOP_STOPS;
    let i = 0;
    const next = () => {
      const s = stops[i % stops.length];
      i += 1;
      // On phones a stop with a focus list shows only the focused
      // figures' labels (setStopFocus below). Desktop stops carry no
      // focus list, so everything stays visible there, exactly as
      // before. The focus is remembered so leaving diagram mode can
      // restore it (Dec 7 2026 eye-strain P0).
      this.currentFocus = portrait ? s.focus : undefined;
      this.setStopFocus(this.currentFocus);
      const cam = this.cameras.main;
      if (portrait) {
        this.frameStop(s);
      } else if (s.x === WORLD_W / 2 && s.y === WORLD_H / 2) {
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

  /**
   * Which figures' labels are shown for the current stop (Dec 7 2026
   * phone fix, portrait tour only). A stop with a focus list shows
   * only those figures' bubble + plate + badge; a stop with no focus
   * (a box stop, or any desktop stop) shows every figure's labels.
   * The figures themselves stay visible either way — only their text
   * is hidden, so the office still reads as a room full of people.
   * Hidden labels are parked back at home, so when a later stop shows
   * them again they start from their authored position and the clamp
   * positions them on the next frame. The homes here mirror drawAgents
   * (bubble (0,-100), plate (0,74), badge (34,-60)).
   */
  private setStopFocus(focus: string[] | undefined): void {
    for (const s of this.sprites) {
      // Diagram mode wins over the tour's focus: at overview zoom
      // every figure label hides, even a focused one (Dec 7 2026
      // eye-strain P0). applyOverviewMode(false) restores the current
      // stop's focus when the camera leaves the overview.
      const show = !this.overviewMode && (!focus || focus.includes(s.agent.id));
      const labels: [Phaser.GameObjects.Text | null, number, number][] = [
        [s.bubble, 0, -100],
        [s.plate, 0, 74],
        [s.badge, 34, -60],
      ];
      for (const [label, homeX, homeY] of labels) {
        if (!label) continue;
        // A cleared blocker's badge stays cleared — the tour must not
        // re-show it on the next stop (Dec 8 2026 office build).
        if (label === s.badge && this.clearedBlockers.has(s.agent.id)) {
          label.setVisible(false);
          continue;
        }
        if (show) label.setVisible(true);
        else {
          label.setVisible(false);
          label.setPosition(homeX, homeY);
        }
      }
    }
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
          // A walk finishing while calm holds must not restart the
          // idle loop (Dec 7 2026 eye-strain P0).
          if (this.anims.exists(idleKey) && !this.overviewMode && !this.prefersReducedMotion()) s.sprite.play(idleKey);
        }
        done?.();
      },
    });
  }

  private startWander(): void {
    // Reduced motion: no ambient wandering at all (Dec 7 2026
    // eye-strain P0).
    if (this.prefersReducedMotion()) return;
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
    // Calm overview: the whole team walking would reintroduce the
    // churn the diagram just removed — wait for a close-up instead
    // (Dec 7 2026 eye-strain P0).
    if (this.overviewMode) {
      this.time.delayedCall(15000, () => this.standUp());
      return;
    }
    const brandon = this.sprites.find((s) => s.agent.id === "brandon");
    // Reduced motion: the stand-up still happens in words, but nobody
    // walks — the figures stay at their desks.
    if (!this.prefersReducedMotion()) {
      for (const s of this.sprites) {
        const spot = MEETING_SPOTS[s.agent.id];
        if (spot) this.walkTo(s, spot.x, spot.y);
      }
    }
    if (brandon) {
      brandon.bubble.setText("Stand-up: next gate is Dec 9/10");
      this.time.delayedCall(8000, () => {
        brandon.bubble.setText(brandon.agent.bubble);
        if (!this.prefersReducedMotion()) {
          for (const s of this.sprites) this.walkTo(s, s.home.x, s.home.y);
        }
      });
    }
  }

  /**
   * A real on-chain event landed — Danny walks to the board and says
   * so. When `book` is passed (a new settled tip), the event also
   * lands a book on the shelf (scope §4 — real events only, never a
   * timer). The book's title describes the real event; its owner is
   * the feed it came from.
   */
  announce(text: string, book?: { title: string; owner: string }): void {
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
      // The event lands its book when Danny reaches the board.
      if (book) this.landBook(book.title, book.owner);
      // A real event is always shown: if the portrait tour is on a
      // stop that is not Danny's, his labels are hidden by
      // setStopFocus — show them for the announcement. The next tour
      // stop re-applies the focus. In diagram mode they stay hidden:
      // the overview shows no small text at all, and
      // updateOverviewMode only re-hides on a zoom change, so a
      // forced show here would leak 7px text into the diagram until
      // the next camera move (Dec 7 2026 eye-strain P0).
      if (!this.overviewMode) {
        danny.bubble.setVisible(true);
        danny.plate.setVisible(true);
      }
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
