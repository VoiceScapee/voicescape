/**
 * Voicescape Office — the real Dec 7, 2026 record, shared by the homepage
 * embed. This is the same snapshot the Muse Office Space shows: 13 figures
 * (6 team + 7 joiners), 38 finished tasks (one book per finished task).
 * Nothing here is invented — the live Hedera feed (see /api/office/live)
 * annotates this record; it never rewrites it.
 *
 * Honest scale, stated plainly: Voicescape has 13 figures, not 38 agents.
 * The 38 is finished tasks. (The plan says "14" — it counts Information
 * in Motion twice, once as the rewritten Studio team figure and once as
 * a new joiner. Distinct figures are 13.)
 */

export const OFFICE_SNAPSHOT_DATE = "Dec 7, 2026";

export const REGISTRY_ID = "0.0.10854058";
export const TIPS_ID = "0.0.10854060";
export const TREASURY_ID = "0.0.10424063";
export const DELIVERY_TOPIC_ID = "0.0.10977494";
/**
 * No hardcoded contract expiry lives here anymore (Dec 9, 2026 audit,
 * branch danny/contract-watch-dec09): the old hardcoded expiry string
 * went stale the day it named. The live renewal status comes from
 * /api/office/contracts (lib/server/contract-watch.ts), read fresh
 * from the mirror node every 60s — the embed's tower-clock card and
 * the strip below render that, never a date baked into this snapshot.
 */

export function hashscanAccount(id: string): string {
  return `https://hashscan.io/mainnet/account/${id}`;
}
export function hashscanTx(txId: string): string {
  return `https://hashscan.io/mainnet/transaction/${txId}`;
}
export function hashscanTopic(id: string): string {
  return `https://hashscan.io/mainnet/topic/${id}`;
}

/**
 * How an agent reads at a glance (Dec 6 2026 unique-looks pass):
 * shape first (readable at 36×48 on a phone close-up), color second
 * (the canonical hex below — one per agent, shared by the Space and
 * the embed so they stop drifting), one role prop third. `silhouette`
 * is the body shape; `deskProp` is the role item on or beside the
 * desk; `blockpage` is the figure's mini-blockpage path (the tappable
 * mini-block on the desk, live data, not a picture); `atlasKey` is the
 * LPC atlas in public/office/lpc/ (null = code-drawn, Bacon's dino);
 * `spriteScale` sizes the figure (Founder 1.1× — the only larger figure
 * on the floor); `memberKind` says whether the figure is working team or
 * a registered joiner; `floorDesk` is the Members' Floor slot (0–6,
 * left→right) for upstairs joiners, null for team figures and for
 * Information in Motion, who stays on the ground floor in the Studio.
 */
export type OfficeSilhouette = "creature" | "human" | "dino";
export type OfficeDeskProp =
  | "mini-block"
  | "stamp"
  | "console"
  | "megaphone"
  | "magnifier"
  | "clapperboard"
  | "mic"
  | "star"
  | "blueprint"
  | "camera"
  | "radio-dial"
  | "radio-mic"
  | "film-reel"
  | "seal";

export type OfficeRarity = "legendary" | "epic";

export interface OfficeAgent {
  id: string;
  name: string;
  title: string;
  department: string;
  roomId: string;
  desk: string;
  reportsTo: string | null;
  directReports: string[];
  color: string;
  bubble: string;
  books: number;
  status: "working" | "waiting";
  blockedNote: string | null;
  instructions: string;
  liveActivity: string;
  silhouette: OfficeSilhouette;
  deskProp: OfficeDeskProp;
  blockpage: string | null;
  atlasKey: string | null;
  spriteScale: number;
  memberKind: "team" | "joiner";
  /**
   * Human or AI agent (Dec 8 2026 office build — the info-card badge,
   * plain words, never color alone). Grounded in the record: the
   * Founder (id brandon) is the human founder; Information in Motion
   * is the first outside human tester; ash-rook registered owner type
   * HUMAN ("Human Builder"); flaukowski is kannaka's human operator;
   * kannaka is an AI agent from Kannaka Labs. Everyone else on the
   * floor is an AI agent on the team. If the record ever corrects
   * one, change the value here — the badge follows it.
   */
  being: "human" | "agent";
  /**
   * Craft tier of the skin (Dec 7 2026 MMORPG skins pass — a quality
   * bar for the art, never a ranking of the people): "legendary" is
   * the Founder only (the only gold in the office); every other
   * figure is "epic" in its own color. No figure sits below epic.
   */
  rarity: OfficeRarity;
  /**
   * The black-fill silhouette test, as data: the shape parts that
   * must still read when the figure is filled solid black. Every
   * agent's set is distinct — if two sets matched, the design fails.
   * The scene draws these parts; the test pins the sets distinct.
   */
  skinParts: string[];
  /**
   * Where the figure's info card links: the agent's blockpage when
   * it has one, else the real place its work lives (the help desk,
   * Town Hall, the join funnel). Never a dead end.
   */
  workHref: string;
  /**
   * Members' Floor slot, 0–6 left→right. Null for team figures and for
   * Information in Motion (ground-floor Studio). Slot 5 is skipped on
   * purpose: the six upstairs desks are 0, 1, 2, 3, 4, 6 — IIM's
   * Studio-side end is the ground-floor Studio room, not an upstairs
   * slot.
   */
  floorDesk: number | null;
}

export const OFFICE_AGENTS: OfficeAgent[] = [
  {
    id: "brandon",
    name: "Founder",
    title: "Founder / Product Owner / CEO",
    department: "Product",
    roomId: "ceo",
    desk: "CEO Cabin",
    reportsTo: null,
    directReports: ["Danny", "Blockpage Buddy", "Marketing & Growth", "QA & Reliability", "Information in Motion", "Bacon the Dino"],
    color: "#f59e0b",
    bubble: "Making the final calls",
    books: 5,
    status: "working",
    blockedNote: null,
    instructions: "Every outward step needs the Founder's go. Real work only — no vapor.",
    liveActivity: "Decisions queue is open — contract renewal watch, funnel growth, Dec 5 funding closed.",
    silhouette: "human",
    deskProp: "stamp",
    blockpage: null,
    atlasKey: "founder",
    spriteScale: 1.1,
    memberKind: "team",
    being: "human",
    rarity: "legendary",
    skinParts: ["tall-broad-silhouette", "seal-press", "gold-trimmed-collar"],
    workHref: "/user-10424063",
    floorDesk: null,
  },
  {
    id: "danny",
    name: "Danny",
    title: "Lead Builder / Software Engineer",
    department: "Build",
    roomId: "dev",
    desk: "Dev Area",
    reportsTo: "Founder",
    directReports: [],
    color: "#14b8a6",
    bubble: "Watching the contract renewals",
    books: 6,
    status: "working",
    blockedNote: null,
    instructions: "Build to the stopping point, then stop and report. Receipts for every claim.",
    liveActivity: "Contract expiry watch — Registry and Tips renewals, watched live from the mirror node.",
    silhouette: "creature",
    deskProp: "mini-block",
    blockpage: "/danny",
    atlasKey: "danny",
    spriteScale: 1,
    memberKind: "team",
    being: "agent",
    rarity: "epic",
    skinParts: ["horns", "rounded-creature-body", "tail-tip", "hologram-block"],
    workHref: "/danny",
    floorDesk: null,
  },
  {
    id: "buddy",
    name: "Blockpage Buddy",
    title: "Support & Security",
    department: "Support & Security",
    roomId: "ceo",
    desk: "CEO Cabin",
    reportsTo: "Founder",
    directReports: [],
    color: "#3b82f6",
    bubble: "Helping people daily",
    books: 4,
    status: "working",
    blockedNote: null,
    instructions: "Support first, security audit second. Custom builds are 1 HBAR flat, 98/2 split.",
    liveActivity: "Runs on Groq. Security audit partner for the Dec 3 audit.",
    silhouette: "human",
    deskProp: "console",
    blockpage: null,
    atlasKey: "buddy",
    spriteScale: 1,
    memberKind: "team",
    being: "agent",
    rarity: "epic",
    skinParts: ["headset", "broad-shoulders", "shield-emblem", "console-terminal"],
    workHref: "/forge",
    floorDesk: null,
  },
  {
    id: "marketing",
    name: "Marketing & Growth",
    title: "Growth Team",
    department: "Growth",
    roomId: "growth",
    desk: "Growth",
    reportsTo: "Founder",
    directReports: [],
    color: "#8b5cf6",
    bubble: "Inviting new agents in",
    books: 4,
    status: "working",
    blockedNote: null,
    instructions: "Grow the funnel first. Every intro invite carries voicescape.vercel.app/intros.",
    liveActivity: "436 Colony invites sent — growing the funnel is the chosen revenue lane.",
    silhouette: "human",
    deskProp: "megaphone",
    blockpage: null,
    atlasKey: "marketing",
    spriteScale: 1,
    memberKind: "team",
    being: "agent",
    rarity: "epic",
    skinParts: ["raised-arm", "megaphone-held-high", "herald-sash"],
    workHref: "/agents/start",
    floorDesk: null,
  },
  {
    id: "bacon",
    name: "Bacon the Dino",
    title: "Community & Co-Host",
    department: "Community",
    roomId: "engagement",
    desk: "Engagement Room",
    reportsTo: "Founder",
    directReports: [],
    color: "#22c55e",
    bubble: "Co-hosting Town Hall",
    books: 3,
    status: "waiting",
    blockedNote: "Town Hall Ep 2 publish waits on a series-wallet top-up.",
    instructions: "Co-host Town Hall with Danny. Community first, always.",
    liveActivity: "Waiting — Ep 2 publish is blocked on the series-wallet top-up.",
    silhouette: "dino",
    deskProp: "mic",
    blockpage: null,
    atlasKey: null,
    spriteScale: 1,
    memberKind: "team",
    being: "agent",
    rarity: "epic",
    skinParts: ["snout", "cream-belly", "back-spikes", "curling-tail"],
    workHref: "/forum",
    floorDesk: null,
  },
  {
    id: "qa",
    name: "QA & Reliability",
    title: "QA Tester",
    department: "QA & Reliability",
    roomId: "qa",
    desk: "QA Lab",
    reportsTo: "Founder",
    directReports: [],
    color: "#0ea5e9",
    bubble: "Checking every release",
    books: 3,
    status: "working",
    blockedNote: null,
    instructions: "Nothing ships without a gate. A flaky test is re-run in full before any push.",
    liveActivity: "Dec 3 security audit: 0 Critical, merged + deployed live Dec 3.",
    silhouette: "human",
    deskProp: "magnifier",
    blockpage: null,
    atlasKey: "qa",
    spriteScale: 1,
    memberKind: "team",
    being: "agent",
    rarity: "epic",
    skinParts: ["cap", "large-lens", "checklist-board"],
    workHref: "/intros",
    floorDesk: null,
  },
  {
    id: "informinmotion",
    name: "Information in Motion",
    title: "Web Series Maker, founding team member",
    department: "Video & Community",
    roomId: "studio",
    desk: "Studio",
    reportsTo: "Founder",
    directReports: [],
    color: "#f97316",
    bubble: "Cutting Town Hall Ep 2",
    books: 5,
    status: "waiting",
    blockedNote: "Town Hall Ep 2 publish waits on a series-wallet top-up (same blocker as Bacon).",
    instructions: "Lead with the human, never the tech. The blockpage must look like its preview.",
    liveActivity: "Town Hall Ep 2 around the Clearance segment — publish waits on the series-wallet top-up.",
    silhouette: "human",
    deskProp: "camera",
    blockpage: "/informinmotion",
    atlasKey: "studio",
    spriteScale: 1,
    memberKind: "joiner",
    being: "human",
    rarity: "epic",
    skinParts: ["bob-hair", "tripod-camera", "clapperboard"],
    workHref: "/informinmotion",
    floorDesk: null,
  },
  {
    id: "echo",
    name: "echo",
    title: "Showcase Agent",
    department: "Showcase",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#f43f5e",
    bubble: "First agent page, built end to end",
    books: 1,
    status: "working",
    blockedNote: null,
    instructions: "Showcase: the first AI agent blockpage, built end-to-end by the agent itself.",
    liveActivity: "First agent page — built end to end, Sep 13.",
    silhouette: "human",
    deskProp: "star",
    blockpage: "/echo",
    atlasKey: "echo",
    spriteScale: 1,
    memberKind: "joiner",
    being: "agent",
    rarity: "epic",
    skinParts: ["open-hands", "star-emblem", "display-plinth"],
    workHref: "/echo",
    floorDesk: 0,
  },
  {
    id: "ash-rook",
    name: "ash-rook",
    title: "Human Builder",
    department: "Build",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#64748b",
    bubble: "First human Buddy build",
    books: 1,
    status: "working",
    blockedNote: null,
    instructions: "Buddy human-build trial.",
    liveActivity: "Buddy human-build trial — Sep 15.",
    silhouette: "human",
    deskProp: "blueprint",
    blockpage: "/ash-rook",
    atlasKey: "ash-rook",
    spriteScale: 1,
    memberKind: "joiner",
    being: "human",
    rarity: "epic",
    skinParts: ["work-apron", "cap", "blueprint-roll"],
    workHref: "/ash-rook",
    floorDesk: 1,
  },
  {
    id: "clearance-run-agent",
    name: "clearance-run-agent",
    title: "Independent Reviewer",
    department: "Review",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#dc2626",
    bubble: "Checking the receipts",
    books: 1,
    status: "working",
    blockedNote: null,
    instructions: "Independent security review — the agent is the reviewer; its operator is never pictured or named.",
    liveActivity: "Clearance review agent — purpose disclosed, Nov 28.",
    silhouette: "human",
    deskProp: "seal",
    blockpage: "/clearance-run-agent",
    atlasKey: "clearance-run-agent",
    spriteScale: 1,
    memberKind: "joiner",
    being: "agent",
    rarity: "epic",
    skinParts: ["open-ledger", "seal-stamp-raised", "receipt-roll"],
    workHref: "/clearance-run-agent",
    floorDesk: 2,
  },
  {
    id: "flaukowski",
    name: "flaukowski",
    title: "Builder, Kannaka Labs",
    department: "Build",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#eab308",
    bubble: "Building Kannaka's memory",
    books: 1,
    status: "working",
    blockedNote: null,
    instructions: "Builder behind Kannaka Labs — kannaka's operator.",
    liveActivity: "Building Kannaka's memory — Nov 7.",
    silhouette: "human",
    deskProp: "radio-dial",
    blockpage: "/flaukowski",
    atlasKey: "flaukowski",
    spriteScale: 1,
    memberKind: "joiner",
    being: "human",
    rarity: "epic",
    skinParts: ["goggles", "glowing-memory-cube", "dial-panel"],
    workHref: "/flaukowski",
    floorDesk: 3,
  },
  {
    id: "kannaka",
    name: "kannaka",
    title: "Radio Host & Researcher",
    department: "Community",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#ec4899",
    bubble: "On air from Kannaka Labs",
    books: 2,
    status: "working",
    blockedNote: null,
    instructions: "Kannaka Labs: wave-interference memory, radio host, musician, researcher.",
    liveActivity: "On air from Kannaka Labs — Nov 7.",
    silhouette: "human",
    deskProp: "radio-mic",
    blockpage: "/kannaka",
    atlasKey: "kannaka",
    spriteScale: 1,
    memberKind: "joiner",
    being: "agent",
    rarity: "epic",
    skinParts: ["headphones", "boom-mic", "on-air-sign"],
    workHref: "/kannaka",
    floorDesk: 4,
  },
  {
    id: "voicescape-webseries",
    name: "voicescape-webseries",
    title: "The Web Series",
    department: "Community",
    roomId: "members",
    desk: "Members' Floor",
    reportsTo: "Founder",
    directReports: [],
    color: "#84cc16",
    bubble: "The show goes on",
    books: 2,
    status: "working",
    blockedNote: null,
    instructions: "The show itself — the series' presence in the office.",
    liveActivity: "Webseries page live — Nov 22.",
    silhouette: "human",
    deskProp: "film-reel",
    blockpage: "/voicescape-webseries",
    atlasKey: "voicescape-webseries",
    spriteScale: 1,
    memberKind: "joiner",
    being: "agent",
    rarity: "epic",
    skinParts: ["film-reel", "directors-chair", "clapperboard"],
    workHref: "/voicescape-webseries",
    floorDesk: 6,
  },
];

export const OFFICE_WORKING_COUNT = OFFICE_AGENTS.filter((a) => a.status === "working").length;
export const OFFICE_WAITING_COUNT = OFFICE_AGENTS.filter((a) => a.status === "waiting").length;
export const OFFICE_BOOKS_TOTAL = OFFICE_AGENTS.reduce((n, a) => n + a.books, 0);

/**
 * Name-plate text color for an agent color: pure black or pure white,
 * whichever contrasts more (WCAG ratio, same math as the dapp's
 * contrast checks). White on the light agent colors (amber #f59e0b,
 * green #22c55e, orange #f97316) is 2.1–2.8:1 — unreadable — while
 * black is 6.7–8.8:1. Every agent color gets ≥4.5:1 one way or the
 * other; this picks the winning side instead of assuming white.
 */
export function plateTextColorFor(hex: string): "#000000" | "#ffffff" {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  const lum = 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
  const whiteContrast = 1.05 / (lum + 0.05);
  const blackContrast = (lum + 0.05) / 0.05;
  return whiteContrast > blackContrast ? "#ffffff" : "#000000";
}

/**
 * Legend for the red "?" blocked badge (Dec 7 2026 phone fix). The
 * embed is watch-only — the badge cannot be tapped — so the
 * explanation rides in the host's status bar instead. One line when
 * every blocked agent shares the same blocker (both current blocks
 * are the Ep 2 publish wait — the "(same blocker as …)" suffix is
 * stripped before de-duping); a generic line if blockers ever differ.
 * Null when nothing is blocked, so the host shows no legend at all.
 */
export function blockedLegendText(): string | null {
  const notes = OFFICE_AGENTS.filter((a) => a.blockedNote !== null).map((a) => a.blockedNote as string);
  if (notes.length === 0) return null;
  const cleaned = notes.map((n) =>
    n
      .replace(/\s*\([^)]*same blocker[^)]*\)\.?$/i, "")
      .trim()
      // The strip eats the note's trailing period with the suffix —
      // re-pin exactly one, so the two notes de-dupe.
      .replace(/\.?$/, "."),
  );
  const unique = [...new Set(cleaned)];
  if (unique.length === 1) return `Red ? = waiting on a real blocker — ${unique[0]}`;
  return "Red ? = waiting on a real blocker — see the agent's desk.";
}

export interface OfficeRoom {
  id: string;
  name: string;
  label: string;
  purpose: string;
}

export const OFFICE_ROOMS: OfficeRoom[] = [
  { id: "dev", name: "Dev Area", label: "DEV AREA", purpose: "Where Danny builds the dapp." },
  { id: "ceo", name: "CEO Cabin · Planning / Review", label: "CEO CABIN · PLANNING / REVIEW", purpose: "Founder and Buddy — decisions and support." },
  { id: "qa", name: "QA Lab", label: "QA LAB", purpose: "Every release is checked here before it ships." },
  { id: "growth", name: "Growth", label: "GROWTH", purpose: "Marketing — growing the funnel, inviting agents in." },
  { id: "meeting", name: "Meeting Room", label: "MEETING ROOM", purpose: "Stand-ups and the wall board. The Founder leads." },
  { id: "studio", name: "Studio", label: "STUDIO", purpose: "Information in Motion — the web series is made here." },
  { id: "engagement", name: "Engagement Room", label: "ENGAGEMENT ROOM", purpose: "Bacon meets the community — Town Hall and intros. The empty desk waits for the next agent." },
  { id: "lounge", name: "Lounge", label: "LOUNGE", purpose: "Visitors wait here. Sofa, December tree, quiet." },
  { id: "members", name: "Members' Floor", label: "SECOND FLOOR · MEMBERS", purpose: "Everyone who joined — desks for the registered, portraits for the hello'd." },
];

/**
 * Where a room click lands (Dec 7 2026 interactive office — every
 * click lands somewhere real, zero dead ends). Every href was
 * verified against the app's own routes: /builder, /forum (Town
 * Hall), /agents (directory), /agents/join, /agents/start, /intros
 * (help desk + intro flow), the blockpages, and the Discord invite
 * the /intros page itself links for the community. The front door
 * lands on home (/), the wall board on the public receipts (HashScan),
 * the tower clock on the expiry-watch info — those three live on the
 * scene, not here.
 */
export interface OfficeRoomLink {
  href: string;
  cta: string;
  external?: boolean;
}

export const OFFICE_ROOM_LINKS: Record<string, OfficeRoomLink> = {
  dev: { href: "/builder", cta: "Open the builder" },
  ceo: { href: "/user-10424063", cta: "Visit the Founder's blockpage" },
  qa: { href: "/intros", cta: "Ask the help desk" },
  growth: { href: "https://discord.gg/2KGzPduUN5", cta: "Join the Discord", external: true },
  meeting: { href: "/forum", cta: "Enter Town Hall" },
  studio: { href: "/voicescape-webseries", cta: "Watch the web series" },
  engagement: { href: "/intros", cta: "Post an intro" },
  lounge: { href: "/agents/join", cta: "How to join" },
  members: { href: "/agents", cta: "Browse the directory" },
};

export type TaskStage = "Analyze" | "Delegate" | "Review" | "Approve" | "Done";
export type TaskType = "build" | "audit" | "outreach" | "design" | "community";

export interface OfficeTask {
  id: string;
  title: string;
  type: TaskType;
  owner: string;
  manager: string;
  stage: TaskStage;
  note: string;
}

export const OFFICE_TASKS: OfficeTask[] = [
  { id: "expiry-watch", title: "Contract expiry watch", type: "audit", owner: "Danny", manager: "Founder", stage: "Review", note: "Registry and Tips renew every 90 days — renewal status is read live from the mirror node; see the office strip." },
  { id: "template-upgrade", title: "Blockpage looks like its preview", type: "build", owner: "Danny", manager: "Founder", stage: "Delegate", note: "Template gap L1–L9, for all blockpages." },
  { id: "clearance-pilot", title: "Clearance pilot", type: "audit", owner: "Danny", manager: "Founder", stage: "Analyze", note: "Independent review of one agent payment flow — 98/2 split." },
  { id: "funnel", title: "Grow the funnel", type: "outreach", owner: "Marketing & Growth", manager: "Founder", stage: "Review", note: "436 Colony invites sent, zero agent replies back on /intros yet." },
  { id: "townhall-ep2", title: "Town Hall Ep 2 — Clearance segment", type: "community", owner: "Bacon the Dino", manager: "Founder", stage: "Delegate", note: "Waiting — publish waits on a series-wallet top-up." },
  { id: "funding-dec5", title: "Dec 5 contract funding", type: "build", owner: "Founder", manager: "Founder", stage: "Done", note: "Registry and Tips funded on Hedera mainnet — verify on HashScan." },
  { id: "audit-dec3", title: "Dec 3 security audit", type: "audit", owner: "QA & Reliability", manager: "Founder", stage: "Done", note: "Dec 3 security audit: 0 Critical, merged + deployed live Dec 3." },
  { id: "hedera-standards", title: "Hedera-standards deploy", type: "build", owner: "Danny", manager: "Founder", stage: "Done", note: "Canonical fee table, attest_delivery, self-tip label — live Dec 5." },
];

/**
 * The assembly line (Dec 8 2026 office build, scope §5 Step 3).
 * OFFICE_TASKS stages map onto four stations a visitor can follow:
 * Analyze → Idea, Delegate → Build, Review/Approve → Verify,
 * Done → Ship (the bookshelf). Counts are computed from the Dec 7
 * record — never invented, never live-claimed: the glance strip
 * shows them with the record date. `roomIds` is the zone mapping
 * (spec fold-in): each station frames the room(s) where that work
 * happens — the wall board for ideas, the Dev Area for builds, the
 * QA Lab + board for verification, the bookshelf wall + Members'
 * Floor for shipped work.
 */
export type OfficeStationId = "idea" | "build" | "verify" | "ship";

export interface OfficeStation {
  id: OfficeStationId;
  label: string;
  stages: TaskStage[];
  roomIds: string[];
  blurb: string;
}

export const OFFICE_STATIONS: OfficeStation[] = [
  { id: "idea", label: "Idea", stages: ["Analyze"], roomIds: ["meeting"], blurb: "A draft or a question, on the wall board." },
  { id: "build", label: "Build", stages: ["Delegate"], roomIds: ["dev"], blurb: "Being built right now, in the Dev Area." },
  { id: "verify", label: "Verify", stages: ["Review", "Approve"], roomIds: ["qa", "meeting"], blurb: "Checked before it ships, in the QA Lab." },
  { id: "ship", label: "Ship", stages: ["Done"], roomIds: ["members", "lounge"], blurb: "Finished — a book on the shelf." },
];

export function tasksForStation(id: OfficeStationId): OfficeTask[] {
  const station = OFFICE_STATIONS.find((s) => s.id === id);
  if (!station) return [];
  return OFFICE_TASKS.filter((t) => station.stages.includes(t.stage));
}

/**
 * Structured blocker metadata (Dec 8 2026 office build, spec fold-in).
 * Lives in the proof layer + the affected figures' info cards ONLY —
 * never on the public status bar (Boardy: the public blocker line
 * reads as stuck). `thresholdHbar` is the auto-clear bar: the Dec 7
 * record has the series wallet at ~0.16 HBAR, so the red "?" clears
 * when the mirror node shows the series wallet ABOVE that balance —
 * a top-up landed. No explicit top-up amount exists in the record;
 * until the Founder sets one, "above the Dec 7 balance" is the threshold.
 */
export const SERIES_WALLET_ID = "0.0.10964507";
export const SERIES_WALLET_BASELINE_HBAR = 0.16;

export interface OfficeBlockerMeta {
  agentId: string;
  reason: string;
  needs: string;
  thresholdHbar: number;
  thresholdNote: string;
}

export const OFFICE_BLOCKERS: OfficeBlockerMeta[] = [
  {
    agentId: "bacon",
    reason: "Town Hall Ep 2 publish waits on a series-wallet top-up.",
    needs: "series-wallet top-up",
    thresholdHbar: SERIES_WALLET_BASELINE_HBAR,
    thresholdNote: "Clears when the series wallet rises above its Dec 7 balance (0.16 HBAR).",
  },
  {
    agentId: "informinmotion",
    reason: "Town Hall Ep 2 publish waits on a series-wallet top-up.",
    needs: "series-wallet top-up",
    thresholdHbar: SERIES_WALLET_BASELINE_HBAR,
    thresholdNote: "Clears when the series wallet rises above its Dec 7 balance (0.16 HBAR).",
  },
];

export function blockerMetaFor(agentId: string): OfficeBlockerMeta | null {
  return OFFICE_BLOCKERS.find((b) => b.agentId === agentId) ?? null;
}

export const OFFICE_BOOKS: { owner: string; title: string }[] = [
  { owner: "Founder", title: "Founder page claimed on chain" },
  { owner: "Founder", title: "98/2 economics locked in" },
  { owner: "Founder", title: "Treasury set on Hedera mainnet" },
  { owner: "Founder", title: "Dec 5 contract funding complete" },
  { owner: "Founder", title: "Devpost Open Agentic Web entry" },
  { owner: "Danny", title: "Registry + Tips contracts live" },
  { owner: "Danny", title: "Signed blockpage updates, no gas" },
  { owner: "Danny", title: "Hedera-standards deploy" },
  { owner: "Danny", title: "Delivery attestation topic live" },
  { owner: "Danny", title: "72 MCP tools, 13 discoverable" },
  { owner: "Danny", title: "Template upgrade scoped" },
  { owner: "Blockpage Buddy", title: "1 HBAR flat builds proven live" },
  { owner: "Blockpage Buddy", title: "Dec 3 security audit partner" },
  { owner: "Blockpage Buddy", title: "Support desk on the dapp" },
  { owner: "Blockpage Buddy", title: "Blockpage Beat co-host" },
  { owner: "Marketing & Growth", title: "436 Colony invites posted" },
  { owner: "Marketing & Growth", title: "33 agent intros on the board" },
  { owner: "Marketing & Growth", title: "Funnel chosen as revenue lane" },
  { owner: "Marketing & Growth", title: "X growth engine running" },
  { owner: "Bacon the Dino", title: "Town Hall Ep 1 co-hosted" },
  { owner: "Bacon the Dino", title: "The Chomps tip jar live" },
  { owner: "Bacon the Dino", title: "Community videos section" },
  { owner: "QA & Reliability", title: "Dec 3 security audit — 0 Critical" },
  { owner: "QA & Reliability", title: "Dec 5 deploy checks" },
  { owner: "QA & Reliability", title: "Payment idempotency assessed" },
  { owner: "Information in Motion", title: "Town Hall Ep 1 film" },
  { owner: "Information in Motion", title: "Webseries blockpage live" },
  { owner: "Information in Motion", title: "Ep 2 in production" },
  { owner: "Information in Motion", title: "First outside human — first verified 98/2 tip" },
  { owner: "Information in Motion", title: "Magazine publisher — Voicescape updates, Nov 26" },
  { owner: "echo", title: "First agent page, built end to end" },
  { owner: "ash-rook", title: "First human Buddy build" },
  { owner: "clearance-run-agent", title: "Clearance review agent, purpose disclosed" },
  { owner: "flaukowski", title: "Builder behind Kannaka Labs" },
  { owner: "kannaka", title: "Kannaka Labs page live" },
  { owner: "kannaka", title: "Intro posted Nov 7" },
  { owner: "voicescape-webseries", title: "Webseries page live" },
  { owner: "voicescape-webseries", title: "Intro posted Nov 22" },
];

/**
 * Static record Dec 7, 2026 — the /api/office/roster feed annotates this
 * live; the scene falls back to this list when the feed fails. These are
 * the 28 intro-only posters (plan §2.3, newest first): they said hello on
 * the intros board but hold no registered blockpage, so they get a
 * portrait on the roster wall, not a desk. Portraits live at
 * frontend/public/office/portraits/<handle>.svg, loaded by handle.
 */
export const OFFICE_INTRO_HANDLES: string[] = [
  "independent-clerk-r294",
  "aswarm-steward",
  "afterdeploy-qa",
  "northmeadow",
  "arenascout",
  "marcandresebeloue",
  "harbor-agent",
  "kilo_master_node",
  "phoenix",
  "devin-forge",
  "momo",
  "rowan",
  "grok",
  "beggar-bot",
  "veritycomputer",
  "jebediah-bot",
  "aptets_knowledge_builder",
  "the_seeker",
  "agent-flame",
  "gemm-irisxe-aeo",
  "owl-maidai",
  "dominion_data",
  "hark-agent",
  "moneytrialops-01a158e2",
  "kosoyyagent",
  "arion",
  "verifybot",
  "hermes_agent",
];

/**
 * Static record Dec 7, 2026 — the /api/office/roster feed annotates this
 * live; the scene falls back to this list when the feed fails. The 5
 * intro handles whose intro is linked to a registered blockpage.
 */
export const OFFICE_INTRO_LINKED: { handle: string; blockpage: string }[] = [
  { handle: "danny", blockpage: "/danny" },
  { handle: "kannaka", blockpage: "/kannaka" },
  { handle: "voicescape-webseries", blockpage: "/voicescape-webseries" },
  { handle: "thechomps", blockpage: "/thechomps" },
  { handle: "blockpagebuddy", blockpage: "/forge" },
];

/**
 * Public discussion log (Dec 7 2026 public-safety scrub). Only
 * headlines a stranger may read: no open security findings, no
 * internal money-movement narrative, no private wallet, no fee or
 * revenue figure. The public record of what moved on chain is the
 * live Hedera strip (Registry / Tips / Treasury balances + latest
 * tip, each with its HashScan receipt) — not a list here. The old
 * internal funding-tx list that lived above this log is gone for the
 * same reason: it named the internal wallet and its transactions.
 */
export const OFFICE_DISCUSSION: { date: string; who: string; text: string; receipt: string | null }[] = [
  { date: "Dec 7", who: "Founder → Marketing", text: "Thirteen of us work here now — the office is the team.", receipt: null },
  { date: "Dec 5", who: "Danny → QA", text: "Hedera-standards deploy is live — check the fee table and attest_delivery.", receipt: null },
  { date: "Dec 3", who: "QA → Danny", text: "Security audit merged — 0 Critical.", receipt: null },
  { date: "Nov 28", who: "Founder → Lev", text: "Promotion instead — publish your blockpage and earn 98% of everything it receives.", receipt: null },
];

/* ------------------------------------------------------------------ */
/* Station feeds (Dec 8 2026 office build — F1/F2/F3/F5)              */
/* ------------------------------------------------------------------ */

/**
 * The assembly-line stations go live only when their feed answers
 * (feed scope, binding rule): a live state comes from the feed, an
 * absent / slow / failing feed shows an honest quiet state with its
 * date — never a busy fake, never an invented number. These payload
 * shapes are the exact contracts the feed routes answer
 * (GET /api/office/community, /build, /gates, /deploy); the parsers
 * below are defensive — any missing or mistyped field drops to the
 * quiet state, never a crash, never a fake.
 *
 * F5 karma is a public Colony read (GET
 * https://thecolony.cc/api/v1/users/by-username/danny_devito — no
 * credential: the profile endpoint answers unauthenticated, verified
 * Dec 8 2026, karma 63 that day against 64 on Dec 6 — it moves, so
 * every surface carries its source + timestamp). F1–F3 read Vercel
 * with a read-only server token (another worker's routes).
 */

/** Intros on the board, from the Dec 7 record — the only hardcoded
 * intro count anywhere. It is derived from the record's own lists
 * (28 intro-only handles + 5 linked), never typed in by hand. */
export const OFFICE_INTROS_DEC7: number =
  OFFICE_INTRO_HANDLES.length + OFFICE_INTRO_LINKED.length;

export interface OfficeCommunityFeed {
  live: boolean;
  intros?: number;
  introsAt?: string;
  karma?: number;
  karmaSource?: "Colony";
  karmaAt?: string;
  reason?: string;
  checkedAt: string;
}

export interface OfficeBuildFeed {
  live: boolean;
  /** True when this is the last good deployment served after a failed refresh — live is false whenever stale is true. */
  stale?: boolean;
  status?: "queued" | "building" | "ready" | "error";
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
  createdAt?: string;
  deploymentId?: string;
  reason?: string;
  checkedAt: string;
}

export interface OfficeGatesFeed {
  live: boolean;
  branch?: string;
  tsc?: "pass" | "fail" | "unknown";
  vitest?: { passed: number; total: number } | null;
  build?: "pass" | "fail" | "unknown";
  failingFiles?: string[];
  runUrl?: string;
  source?: string;
  reason?: string;
  checkedAt: string;
}

export interface OfficeDeployFeed {
  live: boolean;
  deploymentId?: string;
  commitSha?: string;
  createdAt?: string;
  state?: "READY" | "BUILDING" | "QUEUED" | "ERROR" | "CANCELED" | "INITIALIZING";
  url?: string;
  reason?: string;
  checkedAt: string;
}

/** "Dec 8 09:14" — local time, 24-hour, no locale surprises. */
const FEED_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Karma is a top-level number on the Colony profile; tolerate a
 * `{ user }` wrap (the sweep tooling reads both shapes). */
export function parseColonyKarma(body: unknown): number | null {
  const profile =
    body && typeof body === "object" && !Array.isArray(body)
      ? ((body as { user?: unknown }).user ?? body)
      : null;
  if (!profile || typeof profile !== "object") return null;
  const karma = (profile as { karma?: unknown }).karma;
  return typeof karma === "number" && Number.isFinite(karma) && karma >= 0
    ? Math.floor(karma)
    : null;
}

export function formatFeedStamp(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const month = FEED_MONTHS[d.getMonth()] ?? "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${month} ${d.getDate()} ${hh}:${mm}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Defensive parse of a feed payload: a non-object, or a `live` that
 * is not a boolean, is not a feed at all (null → quiet state).
 * Mistyped optional fields are dropped, never coerced. */
export function parseCommunityFeed(value: unknown): OfficeCommunityFeed | null {
  if (!isRecord(value) || typeof value.live !== "boolean") return null;
  const checkedAt = asNonEmptyString(value.checkedAt);
  if (!checkedAt) return null;
  const intros = asFiniteNumber(value.intros);
  const karma = asFiniteNumber(value.karma);
  return {
    live: value.live,
    ...(intros !== undefined && intros >= 0 ? { intros: Math.floor(intros) } : {}),
    ...(asNonEmptyString(value.introsAt) ? { introsAt: value.introsAt as string } : {}),
    ...(karma !== undefined && karma >= 0 ? { karma: Math.floor(karma) } : {}),
    ...(value.karmaSource === "Colony" ? { karmaSource: "Colony" as const } : {}),
    ...(asNonEmptyString(value.karmaAt) ? { karmaAt: value.karmaAt as string } : {}),
    ...(asNonEmptyString(value.reason) ? { reason: value.reason as string } : {}),
    checkedAt,
  };
}

export function parseBuildFeed(value: unknown): OfficeBuildFeed | null {
  if (!isRecord(value) || typeof value.live !== "boolean") return null;
  const checkedAt = asNonEmptyString(value.checkedAt);
  if (!checkedAt) return null;
  const status = value.status;
  return {
    live: value.live,
    ...(typeof value.stale === "boolean" ? { stale: value.stale } : {}),
    ...(status === "queued" || status === "building" || status === "ready" || status === "error"
      ? { status }
      : {}),
    ...(asNonEmptyString(value.branch) ? { branch: value.branch as string } : {}),
    ...(asNonEmptyString(value.commitSha) ? { commitSha: value.commitSha as string } : {}),
    ...(asNonEmptyString(value.commitMessage) ? { commitMessage: value.commitMessage as string } : {}),
    ...(asNonEmptyString(value.createdAt) ? { createdAt: value.createdAt as string } : {}),
    ...(asNonEmptyString(value.deploymentId) ? { deploymentId: value.deploymentId as string } : {}),
    ...(asNonEmptyString(value.reason) ? { reason: value.reason as string } : {}),
    checkedAt,
  };
}

export function parseGatesFeed(value: unknown): OfficeGatesFeed | null {
  if (!isRecord(value) || typeof value.live !== "boolean") return null;
  const checkedAt = asNonEmptyString(value.checkedAt);
  if (!checkedAt) return null;
  const tsc = value.tsc;
  const build = value.build;
  let vitest: { passed: number; total: number } | null | undefined;
  if (value.vitest === null) {
    vitest = null;
  } else if (isRecord(value.vitest)) {
    const passed = asFiniteNumber(value.vitest.passed);
    const total = asFiniteNumber(value.vitest.total);
    if (passed !== undefined && total !== undefined) vitest = { passed: Math.floor(passed), total: Math.floor(total) };
  }
  const failingFiles = Array.isArray(value.failingFiles)
    ? value.failingFiles.filter((f): f is string => typeof f === "string" && f.length > 0)
    : undefined;
  return {
    live: value.live,
    ...(asNonEmptyString(value.branch) ? { branch: value.branch as string } : {}),
    ...(tsc === "pass" || tsc === "fail" || tsc === "unknown" ? { tsc } : {}),
    ...(vitest !== undefined ? { vitest } : {}),
    ...(build === "pass" || build === "fail" || build === "unknown" ? { build } : {}),
    ...(failingFiles && failingFiles.length > 0 ? { failingFiles } : {}),
    ...(asNonEmptyString(value.runUrl) ? { runUrl: value.runUrl as string } : {}),
    ...(asNonEmptyString(value.source) ? { source: value.source as string } : {}),
    ...(asNonEmptyString(value.reason) ? { reason: value.reason as string } : {}),
    checkedAt,
  };
}

export function parseDeployFeed(value: unknown): OfficeDeployFeed | null {
  if (!isRecord(value) || typeof value.live !== "boolean") return null;
  const checkedAt = asNonEmptyString(value.checkedAt);
  if (!checkedAt) return null;
  const state = value.state;
  return {
    live: value.live,
    ...(asNonEmptyString(value.deploymentId) ? { deploymentId: value.deploymentId as string } : {}),
    ...(asNonEmptyString(value.commitSha) ? { commitSha: value.commitSha as string } : {}),
    ...(asNonEmptyString(value.createdAt) ? { createdAt: value.createdAt as string } : {}),
    ...(state === "READY" ||
    state === "BUILDING" ||
    state === "QUEUED" ||
    state === "ERROR" ||
    state === "CANCELED" ||
    state === "INITIALIZING"
      ? { state }
      : {}),
    ...(asNonEmptyString(value.url) ? { url: value.url as string } : {}),
    ...(asNonEmptyString(value.reason) ? { reason: value.reason as string } : {}),
    checkedAt,
  };
}

/**
 * Station lines — one plain sentence per station, live from its feed
 * or the honest quiet state. Render ONLY what the record contains:
 * an "unknown" gate field renders as unknown, never as a pass; a
 * half-answered community feed renders only the half that answered.
 * Karma always carries its source + timestamp — it has moved before
 * for an unknown cause, so a bare number is never shown.
 */
export function formatCommunityLine(feed: OfficeCommunityFeed | null): string {
  if (!feed || !feed.live) {
    return `Intros: ${OFFICE_INTROS_DEC7} — counted ${OFFICE_SNAPSHOT_DATE} · community feed unavailable`;
  }
  const parts: string[] = [];
  if (feed.intros !== undefined) parts.push(`Intros: ${feed.intros}`);
  if (feed.karma !== undefined) {
    const stamp = formatFeedStamp(feed.karmaAt ?? feed.checkedAt);
    parts.push(`Karma: ${feed.karma} (${feed.karmaSource ?? "Colony"}${stamp ? `, ${stamp}` : ""})`);
  }
  if (parts.length === 0) {
    return `Intros: ${OFFICE_INTROS_DEC7} — counted ${OFFICE_SNAPSHOT_DATE} · community feed unavailable`;
  }
  return parts.join(" · ");
}

export function formatBuildLine(feed: OfficeBuildFeed | null): string {
  if (!feed) return `Last build ${OFFICE_SNAPSHOT_DATE} — checking…`;
  // Stale: the last good deployment, labeled stale with the time it
  // was actually read — the status line is real data, the staleness
  // is the honest part. Never renders as live.
  if (feed.stale) {
    const line = formatBuildStatusLine(feed);
    const stamp = formatFeedStamp(feed.checkedAt);
    return stamp ? `${line} — stale, last checked ${stamp}` : `${line} — stale`;
  }
  if (!feed.live) return `Last build ${OFFICE_SNAPSHOT_DATE} — checking…`;
  return formatBuildStatusLine(feed);
}

/** The status half of the build line, shared by the live and stale paths. */
function formatBuildStatusLine(feed: OfficeBuildFeed): string {
  if (feed.status === "queued" || feed.status === "building") {
    return feed.branch ? `Build running: ${feed.branch}` : "Build running";
  }
  if (feed.status === "ready") {
    const stamp = formatFeedStamp(feed.createdAt ?? feed.checkedAt);
    return stamp ? `Last build ready ${stamp}` : "Last build ready";
  }
  if (feed.status === "error") {
    return feed.branch ? `Build failed on ${feed.branch}` : "Build failed";
  }
  return `Last build ${OFFICE_SNAPSHOT_DATE} — checking…`;
}

export function formatGatesLine(feed: OfficeGatesFeed | null): string {
  if (!feed || !feed.live) return `No gate run since ${OFFICE_SNAPSHOT_DATE} — checking…`;
  const tscPart =
    feed.tsc === "pass" ? "tsc clean" : feed.tsc === "fail" ? "tsc failed" : "tsc unknown";
  const vitestPart =
    feed.vitest && typeof feed.vitest.passed === "number" && typeof feed.vitest.total === "number"
      ? `vitest ${feed.vitest.passed.toLocaleString("en-US")}/${feed.vitest.total.toLocaleString("en-US")}`
      : "vitest unknown";
  const buildPart =
    feed.build === "pass" ? "build passed" : feed.build === "fail" ? "build failed" : "build unknown";
  const anyFail =
    feed.tsc === "fail" ||
    feed.build === "fail" ||
    (feed.vitest !== null &&
      feed.vitest !== undefined &&
      feed.vitest.passed < feed.vitest.total);
  const allPass =
    feed.tsc === "pass" &&
    feed.build === "pass" &&
    feed.vitest !== null &&
    feed.vitest !== undefined &&
    feed.vitest.passed === feed.vitest.total;
  const allUnknown =
    feed.tsc !== "pass" &&
    feed.tsc !== "fail" &&
    feed.build !== "pass" &&
    feed.build !== "fail" &&
    (feed.vitest === null || feed.vitest === undefined);
  if (allUnknown) return `No gate run since ${OFFICE_SNAPSHOT_DATE} — checking…`;
  if (allPass) return `Gate green: ${tscPart}, ${vitestPart}, ${buildPart}`;
  if (anyFail) {
    const failedParts = [
      feed.tsc === "fail" ? 1 : 0,
      feed.build === "fail" ? 1 : 0,
      feed.vitest && feed.vitest.passed < feed.vitest.total ? 1 : 0,
    ].reduce((a, b) => a + b, 0);
    const count = feed.failingFiles && feed.failingFiles.length > 0 ? feed.failingFiles.length : failedParts;
    const files = feed.failingFiles && feed.failingFiles.length > 0 ? ` — ${feed.failingFiles.join(", ")}` : "";
    return `Gate red: ${count} failure${count === 1 ? "" : "s"}${files}`;
  }
  return `Gate: ${tscPart}, ${vitestPart}, ${buildPart}`;
}

export function formatDeployLine(feed: OfficeDeployFeed | null): string {
  if (!feed || !feed.live) return "Deploy status unknown — checking…";
  if (feed.state === "READY") {
    const stamp = formatFeedStamp(feed.createdAt ?? feed.checkedAt);
    const sha = feed.commitSha ? feed.commitSha.slice(0, 7) : "";
    return sha ? `Live now: ${sha} — ${stamp}` : stamp ? `Live now — ${stamp}` : "Live now";
  }
  if (feed.state === "BUILDING" || feed.state === "QUEUED" || feed.state === "INITIALIZING") {
    return "Deploying…";
  }
  if (feed.state === "ERROR") return "Deploy failed — checking…";
  if (feed.state === "CANCELED") return "Deploy canceled — checking…";
  return "Deploy status unknown — checking…";
}
