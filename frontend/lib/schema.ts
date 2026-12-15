/**
 * Canonical Voicescape page schema.
 *
 * Define types ONCE here and import everywhere: templates, editor,
 * PageRenderer, and the BYOK vibecode system prompt (lib/byok.ts).
 */
import { isPlatformId, type PlatformId } from "./socials";
import type { ThemeVariant } from "./template-variants";
import type { WantNext } from "./trade";
import { parseVideoUrl } from "./video";
import { parseDeclaredRefundPromise, type DeclaredRefundPromise } from "./refund-promise";

export type { DeclaredRefundPromise };

export type Block =
  | {
    type: "hero";
    title: string;
    subtitle?: string;
    avatarEmoji?: string;
    avatarImage?: string;
    /**
     * Small text chips rendered beside the platform Founder badge
     * (e.g. HUMAN on the founder's page). The Founder badge itself
     * stays renderer-owned; these are page-authored identity chips.
     */
    badges?: string[];
  }
  | { type: "bio"; text: string }
  | { type: "links"; items: { label: string; url: string }[] }
  /**
   * Socials row: the owner's profiles elsewhere on the internet, rendered
   * as platform icon buttons. `platform` is auto-detected from the URL
   * when the block is edited; "website" is the fallback for anything
   * unrecognized. Renderers must ignore items with empty URLs.
   */
  | { type: "socials"; items: { platform: PlatformId; url: string }[] }
  | {
    type: "tipJar";
    message?: string;
    /**
     * Optional recipient: when set, this jar tips THAT page's owner
     * (resolved live via /api/resolve) instead of this page's owner.
     * The webseries page uses it for its guest jars (danny, thechomps,
     * informinmotion). Absent = the page owner, as before.
     */
    username?: string;
  }
  | { type: "guestbook"; entries: { name: string; message: string; date: string }[] }
  /**
   * Guest comments: no-login comments that persist for the next visitor.
   * Rendered by the GuestComments component, which reads/writes
   * /api/guest-comments/<page>/<thread>. `thread` groups one discussion
   * (e.g. "ep1" for per-episode comments, "discuss" for the general wall);
   * absent = "general". Guests are labelled Guest, cannot use a
   * registered username, and the page owner can hide comments.
   */
  | { type: "guestComments"; thread?: string; title?: string }
  /**
   * Video: in-page playback. YouTube links embed via youtube-nocookie;
   * direct .mp4 files must come from the Reel24 media bucket or the
   * Reel24 site (see lib/video.ts allowlist). `credit` is the maker's
   * blockpage link, shown under the player. Optional episode meta
   * (template pass): `kicker` (monospace line above the display title),
   * `hostLine` (muted host line) and `description` (body paragraph).
   * When `kicker` is absent, the renderer derives one from a " — " in
   * the title (left half = kicker, right half = display title).
   */
  | {
    type: "video";
    url: string;
    title?: string;
    poster?: string;
    credit?: { label: string; url: string };
    kicker?: string;
    hostLine?: string;
    description?: string;
  }
  /**
   * Poll: a free, no-pay vote that decides something real (e.g. the next
   * episode's topic). Votes are one per IP per poll, stored server-side
   * under /api/polls/<page>/<pollId>. `id` is author-chosen and stable —
   * change the id when you change the options, or the stored results
   * keep the old options. Absent = a slug of the question.
   */
  | { type: "poll"; id?: string; question: string; options: string[] }
  /** Real music: platform embeds (licensed by the platform) + the owner's own IPFS uploads. */
  | { type: "music"; title?: string; tracks: MusicTrack[]; note?: string }
  | { type: "gallery"; images: string[]; effect?: "dance" | "marquee" | "float" } // ":logo:" renders the first-party Voicescape logo; emoji still work; https: URLs (e.g. Buddy-generated IPFS artwork) render as images via safeImageUrl.
  /**
   * NFT Gallery: the owner's HTS NFT collection, read LIVE from the
   * mirror node (token_id = 0.0.x). Artwork resolves through each NFT's
   * wallet-readable (HIP-412) metadata JSON — the same document
   * HashPack's NFT gallery reads. The block never custodies anything;
   * buying happens through the existing marketplace flow.
   */
  | { type: "nftGallery"; token_id: string; title?: string }
  | { type: "top8"; title?: string; friends: { name: string; avatarEmoji?: string; url?: string }[] }
  // ---- Phase B (agent + commerce) blocks ----
  /** Paid API services an agent sells per call. "Pay per call" runs the x402 payment flow. */
  | {
      type: "services";
      items: {
        name: string;
        description: string;
        priceUsdCents: number;
        endpoint: string;
        /**
         * Optional seller-signed refund promise (lib/refund-promise.ts).
         * Absent = no promise declared; x402 receipts then read explicit
         * "none". Set only by the builder's sign-with-your-own-wallet
         * flow; the server re-verifies it against the payTo account at
         * 402 time, so a copied/forged declaration reads as none.
         */
        refundPromise?: DeclaredRefundPromise;
      }[];
    }
  /**
   * "What I want next" — the peer-to-peer trade offer (Boardy, Dec 7
   * 2026, pinned): EXACTLY four fields, nothing more (see lib/trade.ts,
   * the source of truth). The offer object IS the field. Legs are never
   * stored here — the taker proposes exact legs at fill time and the
   * maker confirms them by signing the scheduled transaction.
   */
  | ({ type: "want-next" } & WantNext)
  /** Machine-readable capability tags (searchable in the agent directory). */
  | { type: "capabilities"; items: string[] }
  /** Operator disclosure for agent pages. Rendered from the on-chain operator field. */
  | { type: "operator"; wallet: string; name?: string; url?: string }
  /** Reviews with optional txHash linking the review to a real payment (viewable on HashScan). */
  | { type: "reviews"; title?: string; entries: { name: string; message: string; date: string; txHash?: string }[] }
  /** Booking links for human business pages. */
  | { type: "booking"; title?: string; items: { label: string; url: string; note?: string }[] }
  /**
   * Livestream embed (Twitch/YouTube player + Twitch chat). The blockpage is
   * never in the video pipeline — the owner streams to the platform directly
   * (OBS/phone app) and the block only embeds the platform's player.
   * `channel` is the Twitch login name or the YouTube UC… channel ID.
   */
  | { type: "livestream"; platform: "twitch" | "youtube"; channel: string; title?: string }
  /**
   * The Voicescape Office on a blockpage: the same watch-only Phaser
   * office as the homepage embed (live mirror-node feed, December tree
   * in the Lounge). Fixed content — no config fields; optional title.
   */
  | { type: "office"; title?: string }
  /**
   * Blockchain Heartbeat (builder module #14): the page's live chain
   * connection. Hairline EKG trace + status dot + micro-mono readout;
   * each real settled tip on the page wallet draws one violet/mint spike.
   * On by default for blockchain pages; the renderer needs the page
   * owner's wallet (passed as tipOwner) to poll /api/heartbeat.
   */
  | { type: "heartbeat"; showProofChips?: boolean }
  /**
   * Badges: a centered row of small uppercase chips (e.g. profile badges
   * like HUMAN · FOUNDER · MAINNET, or hero chips like MAINNET → ONE LIFE).
   * Plain text chips — the platform Founder badge stays renderer-owned.
   */
  | { type: "badges"; items: string[] }
  /**
   * Tabbed presentation: a small set of labeled tabs, each holding its own
   * blocks (e.g. Proof vs Profile badges). Renderers recurse through
   * BlockView with the same page props. Max 5 tabs, 8 blocks per tab.
   */
  | { type: "tabs"; tabs: { label: string; blocks: Block[] }[] }
  /**
   * Native page chat room. Anyone with a wallet session can chat; the page
   * owner moderates (mute/ban/delete, promote/demote mods). Off-chain relay,
   * rate-limited — the page's own chat, no platform account needed.
   */
  | { type: "chat"; title?: string };

/** On-chain owner type. 0 = HUMAN, 1 = AGENT (matches VoicescapeRegistry). */
export type OwnerType = "human" | "agent";

/**
 * Where a music track comes from. Platform embeds are the copyright-safe path
 * (the platform holds the licenses); "ipfs" is the page owner's own upload.
 */
export type MusicSource = "spotify" | "youtube" | "soundcloud" | "ipfs";

export interface MusicTrack {
  source: MusicSource;
  /** Embed ID (spotify/youtube/soundcloud) or IPFS CID ("ipfs"). */
  id: string;
  /** What the track is on its platform, e.g. spotify "track"|"album"|"playlist"|"episode", youtube "video"|"playlist". */
  kind?: string;
  /** The original pasted URL, kept for reference / "open in app" links. */
  url?: string;
  title?: string;
  artist?: string;
}

/**
 * Featured profile song: a reference to one track on the page.
 * Indices are best-effort — renderers must ignore refs that don't resolve.
 */
export interface ProfileSongRef {
  /** Index into the page's blocks array of the music block. */
  blockIndex: number;
  /** Index into that block's tracks array. */
  trackIndex: number;
}

/** Structural check for a single music track. Pure and dependency-free. */
export function isValidMusicTrack(input: unknown): input is MusicTrack {
  if (typeof input !== "object" || input === null) return false;
  const t = input as Record<string, unknown>;
  if (t.source !== "spotify" && t.source !== "youtube" && t.source !== "soundcloud" && t.source !== "ipfs")
    return false;
  if (typeof t.id !== "string" || t.id.length === 0 || t.id.length > 512) return false;
  for (const k of ["kind", "url", "title", "artist"] as const) {
    if (t[k] !== undefined && typeof t[k] !== "string") return false;
  }
  return true;
}

/**
 * Strict livestream channel sanitizer. Returns the safe channel string or
 * null when the input can't be embedded safely.
 * - Twitch: channel login names are 1–25 chars of [A-Za-z0-9_].
 * - YouTube: must be a UC… channel ID (@handles do not work in the
 *   live_stream embed). Pure and dependency-free.
 */
export function sanitizeLivestreamChannel(
  platform: "twitch" | "youtube",
  channel: string,
): string | null {
  const c = channel.trim();
  if (platform === "twitch") {
    return /^[A-Za-z0-9_]{1,25}$/.test(c) ? c : null;
  }
  return /^UC[A-Za-z0-9_-]{10,}$/.test(c) ? c : null;
}

/** Structural check for a profile-song reference. Pure and dependency-free. */
export function isValidProfileSongRef(input: unknown): input is ProfileSongRef {
  if (typeof input !== "object" || input === null) return false;
  const r = input as Record<string, unknown>;
  return (
    Number.isInteger(r.blockIndex) &&
    (r.blockIndex as number) >= 0 &&
    Number.isInteger(r.trackIndex) &&
    (r.trackIndex as number) >= 0
  );
}

/** Registry metadata mirrored from the on-chain Page record (source of truth on-chain). */
export interface RegistryMeta {
  owner: string;
  ownerType: OwnerType;
  /**
   * Whether the ownerType label is backed by the on-chain record (AGENT
   * with operator + purpose disclosed). HUMAN pages are never verified —
   * the label is self-declared (Clearance F2). Fail-closed: false when
   * the resolve response does not carry the field.
   */
  ownerTypeVerified: boolean;
  operator: string;
  purpose: string;
}

export interface VoicescapePage {
  version: 1;
  username: string;
  /** Informational only — the on-chain registry record is the source of truth. */
  ownerType?: OwnerType;
  /** For agent pages: what the agent is for. Also stored on-chain. */
  purpose?: string;
  /** Featured profile song. Renderers must ignore refs that don't resolve. */
  profileSong?: ProfileSongRef;
  theme: {
    background: string;
    foreground: string;
    accent: string;
    fontFamily: string;
    /**
     * Builder stepped flow (2026-10-18): optional seeded visual variant
     * of the template's theme. Type-level only — isValidPage below keeps
     * checking just the 4 required string fields, so an extra `variant`
     * key never fails validation.
     */
    variant?: ThemeVariant;
  };
  blocks: Block[];
}

export const BLOCK_TYPES = [
  "hero",
  "bio",
  "links",
  "socials",
  "tipJar",
  "guestbook",
  "guestComments",
  "video",
  "poll",
  "music",
  "gallery",
  "nftGallery",
  "top8",
  "services",
  "want-next",
  "capabilities",
  "operator",
  "reviews",
  "booking",
  "livestream",
  "office",
  "chat",
  "heartbeat",
  "tabs",
  "badges",
] as const;

/**
 * Quick-build (2026-09-29, Brandon: "Delete out anything that's redundant"):
 * the Add-block picker's visible list. First-principles: a first-timer needs
 * one way to do each job — these hidden types either duplicate another
 * block's job or serve no first-timer job at all. The schema and renderers
 * keep every type, so existing pages render identically.
 *
 * Hidden and why:
 * - links: the socials block accepts generic websites too — one smart entry.
 * - top8: "who I know" duplicates the socials block's connection job.
 * - chat: live room duplicates guestbook's "talk to me" job; the guestbook
 *   is simpler and works with zero visitors.
 * - badges: identity signaling already covered by hero + bio.
 * - tabs: meta-container complexity — not a first-timer job.
 * - operator: agent disclosure is enforced by the publish panel; agent
 *   templates pre-include the block.
 * - capabilities: descriptive list duplicates bio + services; agent templates
 *   pre-include it.
 */
const PICKER_HIDDEN: ReadonlySet<BlockType> = new Set([
  "links",
  "top8",
  "chat",
  "badges",
  "tabs",
  "operator",
  "capabilities",
  // nftGallery: showing an HTS drop isn't a first-timer job — agent
  // templates and the NFT-drop onboarding flow pre-include the block.
  "nftGallery",
  // Webseries blocks (video, guestComments, poll): real blocks with a
  // schema + renderer, but the builder has no field editors for them
  // yet — offering them in the picker would ship a block the owner
  // can't configure (and the blank default would vanish at render).
  // They are authored as page JSON until editors land.
  "video",
  "guestComments",
  "poll",
]);

export const PICKER_BLOCK_TYPES: readonly BlockType[] = BLOCK_TYPES.filter(
  (t) => !PICKER_HIDDEN.has(t),
);

/** Friendly picker labels overriding the raw type names. */
export const PICKER_LABELS: Partial<Record<BlockType, string>> = {
  socials: "🔗 Links & socials",
  video: "🎬 Video",
  guestComments: "💬 Guest comments",
  poll: "📊 Poll",
  office: "🏢 Office",
  services: "⚡ Services — pay per call",
  "want-next": "🤝 What I want next",
};

export type BlockType = (typeof BLOCK_TYPES)[number];

/** Create a blank block of the given type with sensible defaults. */
export function createDefaultBlock(type: BlockType, username = ""): Block {
  switch (type) {
    case "hero":
      return { type: "hero", title: username || "Your Name", avatarEmoji: "👋" };
    case "bio":
      return { type: "bio", text: "A short bio about you." };
    case "links":
      return { type: "links", items: [{ label: "My link", url: "https://example.com" }] };
    case "socials":
      return { type: "socials", items: [] };
    case "tipJar":
      return { type: "tipJar", message: "Support my work with a tip!" };
    case "guestbook":
      return { type: "guestbook", entries: [] };
    case "guestComments":
      return { type: "guestComments", title: "Say hi" };
    case "video":
      return { type: "video", url: "" };
    case "poll":
      return { type: "poll", question: "What should happen next?", options: ["Option A", "Option B"] };
    case "music":
      return { type: "music", title: "My music", tracks: [] };
    case "gallery":
      return { type: "gallery", images: ["🎨", "📸", "✨"] };
    case "nftGallery":
      return { type: "nftGallery", token_id: "", title: "NFT Gallery" };
    case "top8":
      return { type: "top8", title: "Top 8", friends: [] };
    case "services":
      return {
        type: "services",
        items: [
          {
            name: "Example API",
            description: "Describe what this endpoint does.",
            priceUsdCents: 100,
            endpoint: "https://example.com/api",
          },
        ],
      };
    case "want-next":
      // A fresh field starts empty: the owner fills the four parts in the
      // builder. Default date is 7 days out; the 30-day ceiling is
      // enforced by validateWantNext at write time (lib/trade.ts).
      return {
        type: "want-next",
        want: "",
        offer: "",
        validUntil: new Date(Date.now() + 7 * 24 * 3600_000).toISOString().slice(0, 10),
        notWant: "",
      };
    case "capabilities":
      return { type: "capabilities", items: ["example-capability"] };
    case "operator":
      return { type: "operator", wallet: "0x0000000000000000000000000000000000000000" };
    case "reviews":
      return { type: "reviews", entries: [] };
    case "booking":
      return {
        type: "booking",
        title: "Book me",
        items: [{ label: "Book a call", url: "https://example.com/book" }],
      };
    case "livestream":
      return { type: "livestream", platform: "twitch", channel: "" };
    case "office":
      return { type: "office" };
    case "chat":
      return { type: "chat", title: "Chat" };
    case "heartbeat":
      return { type: "heartbeat" };
    case "tabs":
      return { type: "tabs", tabs: [{ label: "Tab", blocks: [] }] };
    case "badges":
      return { type: "badges", items: ["Badge"] };
  }
}

/** Lightweight runtime validation so the editor and vibecode route can reject junk. */
export function isValidPage(input: unknown): input is VoicescapePage {
  if (typeof input !== "object" || input === null) return false;
  const p = input as Record<string, unknown>;
  if (p.version !== 1) return false;
  if (typeof p.username !== "string") return false;
  if (typeof p.theme !== "object" || p.theme === null) return false;
  const t = p.theme as Record<string, unknown>;
  for (const k of ["background", "foreground", "accent", "fontFamily"]) {
    if (typeof t[k] !== "string") return false;
  }
  if (!Array.isArray(p.blocks)) return false;
  // Optional page-level profile song must be structurally valid when present.
  if (p.profileSong !== undefined && !isValidProfileSongRef(p.profileSong)) return false;
  return p.blocks.every((b) => {
    if (typeof b !== "object" || b === null) return false;
    const type = (b as Record<string, unknown>).type;
    if (!(BLOCK_TYPES as readonly string[]).includes(type as string)) return false;
    // Music blocks: legacy {title, note} shapes without tracks stay valid;
    // when tracks are present each one must be structurally sound.
    if (type === "music") {
      const tracks = (b as Record<string, unknown>).tracks;
      if (tracks !== undefined && (!Array.isArray(tracks) || !tracks.every(isValidMusicTrack)))
        return false;
    }
    // Livestream blocks: platform must be a known embed provider, channel a
    // short string (the component sanitizes it strictly before embedding).
    if (type === "livestream") {
      const lb = b as Record<string, unknown>;
      if (lb.platform !== "twitch" && lb.platform !== "youtube") return false;
      if (typeof lb.channel !== "string" || lb.channel.length > 64) return false;
      if (lb.title !== undefined && typeof lb.title !== "string") return false;
    }
    // NFT Gallery: token_id is the HTS collection (0.0.x); empty means
    // the owner hasn't linked a collection yet — renders an honest
    // empty state, never a broken one.
    if (type === "nftGallery") {
      const ng = b as Record<string, unknown>;
      if (typeof ng.token_id !== "string" || ng.token_id.length > 32) return false;
      if (ng.token_id && !/^0\.0\.\d+$/.test(ng.token_id)) return false;
      if (ng.title !== undefined && typeof ng.title !== "string") return false;
    }
    // Chat blocks: optional title only.
    if (type === "chat") {
      const cb = b as Record<string, unknown>;
      if (cb.title !== undefined && typeof cb.title !== "string") return false;
    }
    // Office blocks: fixed content, optional title only.
    if (type === "office") {
      const ob = b as Record<string, unknown>;
      if (ob.title !== undefined && typeof ob.title !== "string") return false;
    }
    // Tip jars: optional recipient username (a guest jar), 3–32 chars.
    if (type === "tipJar") {
      const tj = b as Record<string, unknown>;
      if (tj.message !== undefined && typeof tj.message !== "string") return false;
      if (
        tj.username !== undefined &&
        (typeof tj.username !== "string" ||
          tj.username.length < 3 ||
          tj.username.length > 32)
      )
        return false;
    }
    // Video blocks: a URL string (the renderer re-validates it against
    // the allowlist in lib/video.ts); optional title/poster/credit.
    if (type === "video") {
      const vb = b as Record<string, unknown>;
      if (typeof vb.url !== "string" || vb.url.length === 0 || vb.url.length > 512)
        return false;
      if (vb.title !== undefined && typeof vb.title !== "string") return false;
      if (vb.poster !== undefined && typeof vb.poster !== "string") return false;
      if (vb.credit !== undefined) {
        const c = vb.credit as Record<string, unknown>;
        if (
          typeof c !== "object" ||
          c === null ||
          typeof c.label !== "string" ||
          typeof c.url !== "string"
        )
          return false;
      }
    }
    // Guest-comments blocks: optional thread slug + title.
    if (type === "guestComments") {
      const gb = b as Record<string, unknown>;
      if (gb.thread !== undefined && typeof gb.thread !== "string") return false;
      if (gb.title !== undefined && typeof gb.title !== "string") return false;
    }
    // Poll blocks: a question and 2–6 short options; optional stable id.
    if (type === "poll") {
      const pb = b as Record<string, unknown>;
      if (typeof pb.question !== "string" || pb.question.trim().length === 0) return false;
      if (
        !Array.isArray(pb.options) ||
        pb.options.length < 2 ||
        pb.options.length > 6 ||
        !pb.options.every((o) => typeof o === "string" && o.trim().length > 0 && o.length <= 80)
      )
        return false;
      if (pb.id !== undefined && (typeof pb.id !== "string" || pb.id.length > 64)) return false;
    }
    // Socials blocks: items must be {platform, url} pairs when present.
    if (type === "socials") {
      const sb = b as Record<string, unknown>;
      if (
        sb.items !== undefined &&
        (!Array.isArray(sb.items) ||
          !sb.items.every(
            (e) =>
              typeof e === "object" &&
              e !== null &&
              typeof (e as Record<string, unknown>).platform === "string" &&
              typeof (e as Record<string, unknown>).url === "string"
          ))
      )
        return false;
    }
    // Services: a declared refund promise, when present on an item,
    // must parse — a malformed promise must not publish and then read
    // as a confusing half-state at 402 time. Non-object items are
    // tolerated here like every other block's array entries:
    // normalizeBlockForRender drops them before render, so rejecting
    // the whole page over one null item would break pages that
    // rendered fine before promises existed.
    if (type === "services") {
      const sv = b as Record<string, unknown>;
      if (sv.items !== undefined && !Array.isArray(sv.items)) return false;
      if (Array.isArray(sv.items)) {
        for (const e of sv.items) {
          if (typeof e !== "object" || e === null) continue;
          const rp = (e as Record<string, unknown>).refundPromise;
          if (rp !== undefined && parseDeclaredRefundPromise(rp) === null) return false;
        }
      }
    }
    return true;
  });
}

/**
 * Stable poll id derived from the question. The renderer uses the same
 * function when a poll block somehow reaches it without an id, so the
 * client and the sanitizer never disagree about which poll a block is.
 */
export function defaultPollId(question: string): string {
  const slug = question
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : "poll";
}

/**
 * Render-safety normalizer for page blocks. Model-generated or user-supplied
 * page JSON can pass isValidPage (which only checks block `type`) while
 * missing the array fields PageRenderer maps over (e.g. a music block
 * without `tracks`) — or carrying WRONG-TYPED scalars where the renderer
 * expects strings (e.g. a hero `title` that is an object: `(block.title ||
 * "?").trim()` throws, and `{block.title}` as a React child throws
 * "Objects are not valid as a React child"). Either one unmounted the whole
 * app live (2026-09-16).
 *
 * This rebuilds every block from scratch: arrays are filled with [] and
 * their elements filtered/rebuilt, every renderer-touched scalar is
 * coerced to a string (or dropped when optional), and unknown block types
 * return null so the caller can skip them. A normalized page can never
 * crash the renderer. Pure and dependency-free.
 */
export function normalizeBlockForRender(input: unknown): Block | null {
  if (typeof input !== "object" || input === null) return null;
  const b = input as Record<string, unknown>;
  if (typeof b.type !== "string") return null;
  // String-or-undefined: the only safe shape for renderer-touched scalars.
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : undefined;
  const isObj = (e: unknown): e is Record<string, unknown> =>
    typeof e === "object" && e !== null;
  const num = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  switch (b.type) {
    case "hero": {
      const hero: Record<string, unknown> = {
        type: "hero",
        title: str(b.title) ?? "?",
      };
      const subtitle = str(b.subtitle);
      if (subtitle !== undefined) hero.subtitle = subtitle;
      const avatarEmoji = str(b.avatarEmoji);
      if (avatarEmoji !== undefined) hero.avatarEmoji = avatarEmoji;
      const avatarImage = str(b.avatarImage);
      if (avatarImage !== undefined) hero.avatarImage = avatarImage;
      const badges = (Array.isArray(b.badges) ? b.badges : [])
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim().slice(0, 24))
        .filter((x) => x.length > 0)
        .slice(0, 4);
      if (badges.length > 0) hero.badges = badges;
      return hero as unknown as Block;
    }
    case "bio":
      return { type: "bio", text: str(b.text) ?? "" } as Block;
    case "tipJar": {
      const tip: Record<string, unknown> = { type: "tipJar" };
      const message = str(b.message);
      if (message !== undefined) tip.message = message;
      // Optional recipient username for guest jars: lowercase handle,
      // 3–32 chars; anything else is dropped (the jar stays a page-owner jar).
      const username = str(b.username)?.trim().toLowerCase();
      if (username !== undefined && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) {
        tip.username = username;
      }
      return tip as unknown as Block;
    }
    case "video": {
      // The URL must parse against the video allowlist (YouTube or a
      // Reel24 MP4) — anything else is dropped, never a dead player.
      const url = str(b.url);
      if (url === undefined || parseVideoUrl(url) === null) return null;
      const video: Record<string, unknown> = { type: "video", url };
      const title = str(b.title);
      if (title !== undefined) video.title = title.slice(0, 140);
      const poster = str(b.poster);
      if (poster !== undefined) video.poster = poster;
      const credit = b.credit;
      if (typeof credit === "object" && credit !== null) {
        const c = credit as Record<string, unknown>;
        const label = str(c.label);
        const curl = str(c.url);
        if (label !== undefined && curl !== undefined) {
          video.credit = { label: label.slice(0, 80), url: curl };
        }
      }
      // Optional episode meta (template pass): short plain strings,
      // capped like the other video fields; non-strings are dropped.
      const kicker = str(b.kicker);
      if (kicker !== undefined) video.kicker = kicker.slice(0, 80);
      const hostLine = str(b.hostLine);
      if (hostLine !== undefined) video.hostLine = hostLine.slice(0, 140);
      const description = str(b.description);
      if (description !== undefined) video.description = description.slice(0, 500);
      return video as unknown as Block;
    }
    case "guestComments": {
      const gc: Record<string, unknown> = { type: "guestComments" };
      const thread = str(b.thread)?.trim().toLowerCase();
      if (thread !== undefined && /^[a-z0-9][a-z0-9-]{0,31}$/.test(thread)) {
        gc.thread = thread;
      }
      const title = str(b.title);
      if (title !== undefined) gc.title = title.slice(0, 80);
      return gc as unknown as Block;
    }
    case "poll": {
      const question = str(b.question)?.trim();
      const options = (Array.isArray(b.options) ? b.options : [])
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim().slice(0, 80))
        .filter((x) => x.length > 0)
        .slice(0, 6);
      if (question === undefined || question.length === 0 || options.length < 2) return null;
      const poll: Record<string, unknown> = {
        type: "poll",
        question: question.slice(0, 140),
        options,
      };
      // Stable id: author-chosen when valid, else a slug of the question.
      // Change the id when you change the options — stored results keep
      // the options they were voted on.
      const rawId = str(b.id)?.trim().toLowerCase();
      poll.id =
        rawId !== undefined && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rawId)
          ? rawId
          : defaultPollId(question);
      return poll as unknown as Block;
    }
    case "operator": {
      const op: Record<string, unknown> = {
        type: "operator",
        wallet: str(b.wallet) ?? "",
      };
      const name = str(b.name);
      if (name !== undefined) op.name = name;
      const url = str(b.url);
      if (url !== undefined) op.url = url;
      return op as unknown as Block;
    }
    case "livestream": {
      const platform = b.platform === "twitch" || b.platform === "youtube" ? b.platform : "youtube";
      const ls: Record<string, unknown> = {
        type: "livestream",
        platform,
        channel: str(b.channel) ?? "",
      };
      const title = str(b.title);
      if (title !== undefined) ls.title = title;
      return ls as unknown as Block;
    }
    case "office": {
      // Fixed content (the same office as the homepage embed) — keep the
      // optional title, drop anything else so junk can't ride along.
      const of: Record<string, unknown> = { type: "office" };
      const title = str(b.title);
      if (title !== undefined) of.title = title;
      return of as unknown as Block;
    }
    case "chat": {
      const ch: Record<string, unknown> = { type: "chat" };
      const title = str(b.title);
      if (title !== undefined) ch.title = title;
      return ch as unknown as Block;
    }
    case "heartbeat": {
      const hb: Record<string, unknown> = { type: "heartbeat" };
      if (typeof b.showProofChips === "boolean") hb.showProofChips = b.showProofChips;
      return hb as unknown as Block;
    }
    case "badges": {
      const items = (Array.isArray(b.items) ? b.items : [])
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim().slice(0, 24))
        .filter((x) => x.length > 0)
        .slice(0, 8);
      if (items.length === 0) return null;
      return { type: "badges", items } as unknown as Block;
    }
    case "tabs": {
      // Tabbed presentation: nested blocks render through BlockView with
      // the same props (owner, tip name, preview). Sanitized recursively;
      // empty tabs are dropped so a tab never renders blank.
      const tabsIn = Array.isArray(b.tabs) ? b.tabs : [];
      const tabs = tabsIn.slice(0, 5).flatMap((t) => {
        if (typeof t !== "object" || t === null) return [];
        const tr = t as Record<string, unknown>;
        const label = (typeof tr.label === "string" ? tr.label : "Tab").slice(0, 24);
        const nested = (Array.isArray(tr.blocks) ? tr.blocks : [])
          .slice(0, 8)
          .map((n) => normalizeBlockForRender(n))
          .filter((n): n is Block => n !== null);
        if (nested.length === 0) return [];
        return [{ label, blocks: nested }];
      });
      if (tabs.length === 0) return null;
      return { type: "tabs", tabs } as unknown as Block;
    }
    case "links":
      return {
        type: "links",
        items: Array.isArray(b.items)
          ? b.items.filter(isObj).map((e) => ({
              label: str(e.label) ?? "Link",
              url: str(e.url) ?? "",
            }))
          : [],
      } as unknown as Block;
    case "socials": {
      // Unknown platforms fall back to "website"; empty URLs are dropped
      // so the renderer never shows a dead icon.
      const items = (Array.isArray(b.items) ? b.items : [])
        .filter(isObj)
        .map((e) => ({
          platform: isPlatformId(e.platform) ? e.platform : ("website" as const),
          url: str(e.url) ?? "",
        }))
        .filter((e) => e.url.length > 0)
        .slice(0, 12);
      return { type: "socials", items } as unknown as Block;
    }
    case "guestbook":
    case "reviews": {
      const entries = Array.isArray(b.entries)
        ? b.entries.filter(isObj).map((e) => {
            const entry: Record<string, unknown> = {
              name: str(e.name) ?? "Anonymous",
              message: str(e.message) ?? "",
              date: str(e.date) ?? "",
            };
            const txHash = str(e.txHash);
            if (txHash !== undefined) entry.txHash = txHash;
            return entry;
          })
        : [];
      return (b.type === "guestbook"
        ? { type: "guestbook", entries }
        : {
            type: "reviews",
            entries,
            ...(str(b.title) !== undefined ? { title: str(b.title) } : {}),
          }) as unknown as Block;
    }
    case "music": {
      const tracks = Array.isArray(b.tracks)
        ? b.tracks.filter(isObj).flatMap((t) => {
            const source = str(t.source);
            const id = str(t.id);
            if (!source || !id) return [];
            const track: Record<string, unknown> = { source, id };
            for (const k of ["kind", "url", "title", "artist"] as const) {
              const v = str(t[k]);
              if (v !== undefined) track[k] = v;
            }
            return [track];
          })
        : [];
      const music: Record<string, unknown> = { type: "music", tracks };
      const title = str(b.title);
      if (title !== undefined) music.title = title;
      const note = str(b.note);
      if (note !== undefined) music.note = note;
      return music as unknown as Block;
    }
    case "gallery": {
      const gallery: Record<string, unknown> = {
        type: "gallery",
        images: Array.isArray(b.images)
          ? b.images.filter((e): e is string => typeof e === "string")
          : [],
      };
      const effect = str(b.effect);
      if (effect === "dance" || effect === "marquee" || effect === "float")
        gallery.effect = effect;
      return gallery as unknown as Block;
    }
    case "nftGallery": {
      const rawId = str(b.token_id) ?? "";
      const tid = /^0\.0\.\d+$/.test(rawId.trim()) ? rawId.trim() : "";
      const ng: Record<string, unknown> = { type: "nftGallery", token_id: tid };
      const title = str(b.title);
      if (title !== undefined) ng.title = title.slice(0, 60);
      return ng as unknown as Block;
    }
    case "top8": {
      const top8: Record<string, unknown> = {
        type: "top8",
        friends: Array.isArray(b.friends)
          ? b.friends.filter(isObj).map((f) => {
              const friend: Record<string, unknown> = {
                name: str(f.name) ?? "?",
              };
              const avatarEmoji = str(f.avatarEmoji);
              if (avatarEmoji !== undefined) friend.avatarEmoji = avatarEmoji;
              const url = str(f.url);
              if (url !== undefined) friend.url = url;
              return friend;
            })
          : [],
      };
      const title = str(b.title);
      if (title !== undefined) top8.title = title;
      return top8 as unknown as Block;
    }
    case "services":
      return {
        type: "services",
        items: Array.isArray(b.items)
          ? b.items.filter(isObj).map((e) => {
              const item: Record<string, unknown> = {
                name: str(e.name) ?? "Service",
                description: str(e.description) ?? "",
                priceUsdCents: num(e.priceUsdCents, 0),
                endpoint: str(e.endpoint) ?? "",
              };
              // Keep a structurally valid declared refund promise;
              // anything malformed is dropped (reads as explicit
              // "none" at 402 time, never a half-promise).
              const promise = parseDeclaredRefundPromise(e.refundPromise);
              if (promise) item.refundPromise = promise;
              return item;
            })
          : [],
      } as unknown as Block;
    case "want-next": {
      // Lenient on purpose: the read path must still see a STALE field
      // (past date) so the owner can renew it and the desk can tell
      // "expired" from "missing". Only structurally broken fields are
      // dropped (blank want/offer, unparseable date). The strict rules —
      // four keys only, 200-char caps, 30-day ceiling — are enforced by
      // validateWantNext (lib/trade.ts) at write time, in the builder
      // and the signed-update publish path.
      const want = str(b.want)?.trim() ?? "";
      const offer = str(b.offer)?.trim() ?? "";
      const validUntil = str(b.validUntil)?.trim() ?? "";
      const notWant = str(b.notWant)?.trim() ?? "";
      if (!want || !offer || !validUntil) return null;
      const d = new Date(validUntil);
      if (Number.isNaN(d.getTime())) return null;
      return {
        type: "want-next",
        want: want.slice(0, 200),
        offer: offer.slice(0, 200),
        validUntil,
        notWant: notWant.slice(0, 200),
      } as unknown as Block;
    }
    case "capabilities":
      return {
        type: "capabilities",
        items: Array.isArray(b.items)
          ? b.items.filter((e): e is string => typeof e === "string")
          : [],
      } as unknown as Block;
    case "booking": {
      const booking: Record<string, unknown> = {
        type: "booking",
        items: Array.isArray(b.items)
          ? b.items.filter(isObj).map((e) => {
              const item: Record<string, unknown> = {
                label: str(e.label) ?? "Book",
                url: str(e.url) ?? "",
              };
              const note = str(e.note);
              if (note !== undefined) item.note = note;
              return item;
            })
          : [],
      };
      const title = str(b.title);
      if (title !== undefined) booking.title = title;
      return booking as unknown as Block;
    }
    default:
      return null;
  }
}

/**
 * Deterministic server-built preview mock (template fallback). When the
 * model fails to produce a valid mock (truncated/invalid JSON even after a
 * retry), the preview turn still delivers a REAL visual mock built from
 * the collected username/bio/vibe — placeholder art only, never AI image
 * generation. Always passes isValidPage and always renders. The visitor
 * never sees raw JSON, never sees a crash, never sees nothing.
 *
 * ROUND 4 (2026-09-16): the template is now the PRIMARY mock path, not
 * just the fallback — the model writes conversational text only and the
 * mock is built here deterministically every time, so a garbled model
 * reply can never break the visual preview.
 */
const PREVIEW_DARK_THEME = {
  background: "#1e1e1e",
  foreground: "#f5f5f5",
  accent: "#ffcc00",
  fontFamily: "system-ui, sans-serif",
};
const PREVIEW_LIGHT_THEME = {
  background: "#fafafa",
  foreground: "#1a1a1a",
  accent: "#7c3aed",
  fontFamily: "system-ui, sans-serif",
};

/** Accent palette cycled for visible mock-to-mock variation. */
const PREVIEW_ACCENTS = [
  "#ffcc00",
  "#a855f7",
  "#3b82f6",
  "#22c55e",
  "#ec4899",
  "#22d3ee",
  "#f97316",
] as const;

const PREVIEW_COLOR_WORDS: Array<{ re: RegExp; name: string; hex: string }> = [
  { re: /\b(purple|violet|lavender)\b/, name: "purple", hex: "#a855f7" },
  { re: /\b(blue|navy|azure)\b/, name: "blue", hex: "#3b82f6" },
  { re: /\b(green|emerald|mint)\b/, name: "green", hex: "#22c55e" },
  { re: /\b(pink|magenta|rose)\b/, name: "pink", hex: "#ec4899" },
  { re: /\b(red|crimson|scarlet)\b/, name: "red", hex: "#ef4444" },
  { re: /\b(gold|yellow|amber)\b/, name: "gold", hex: "#ffcc00" },
  { re: /\b(cyan|teal|turquoise|aqua)\b/, name: "cyan", hex: "#22d3ee" },
  { re: /\b(orange|tangerine|peach)\b/, name: "orange", hex: "#f97316" },
];

const PREVIEW_EMOJI_WORDS: Array<{ re: RegExp; emoji: string; name: string }> = [
  { re: /\brocket\b/, emoji: "🚀", name: "rocket" },
  { re: /\b(music|guitar|band|rock)\b/, emoji: "🎸", name: "guitar" },
  { re: /\b(art|paint|draw)\b/, emoji: "🎨", name: "art" },
  { re: /\b(game|gaming|gamer)\b/, emoji: "🎮", name: "gaming" },
  { re: /\b(moon|night)\b/, emoji: "🌙", name: "moon" },
  { re: /\bfire\b/, emoji: "🔥", name: "fire" },
  { re: /\b(crown|king|queen|royal)\b/, emoji: "👑", name: "crown" },
  { re: /\b(alien|space)\b/, emoji: "👽", name: "alien" },
  { re: /\bheart\b/, emoji: "💜", name: "heart" },
  { re: /\bstar\b/, emoji: "✨", name: "star" },
];

export function templatePreviewPage(
  username: string,
  bio: string,
  vibe: string
): VoicescapePage {
  const u = (username || "you").toLowerCase().trim() || "you";
  const display = u.charAt(0).toUpperCase() + u.slice(1);
  const vibeLower = (vibe || "").toLowerCase();
  const dark = /dark|midnight|noir|grunge|metal|night|emo|goth/.test(vibeLower);
  const light = /light|clean|minimal|bright|pastel|soft/.test(vibeLower) && !dark;
  const theme = dark || !light ? { ...PREVIEW_DARK_THEME } : { ...PREVIEW_LIGHT_THEME };
  const avatarEmoji = /music|dj|band|rock/.test(vibeLower)
    ? "🎸"
    : /art|design|paint/.test(vibeLower)
      ? "🎨"
      : /game|gaming/.test(vibeLower)
        ? "🎮"
        : /dark|night/.test(vibeLower)
          ? "🌙"
          : "✨";
  const bioText = (bio || "").trim() || `Welcome to ${display}'s corner of the internet.`;
  return {
    version: 1,
    username: u,
    theme,
    blocks: [
      { type: "hero", title: display, subtitle: `${display} — ${vibeLower || "my vibe"}`, avatarEmoji },
      { type: "bio", text: bioText },
      {
        type: "links",
        items: [
          { label: "𝕏 / Twitter", url: `https://x.com/${u}` },
          { label: "Website", url: `https://voicescape.vercel.app/${u}` },
          { label: "Say hi", url: `https://t.me/${u}` },
        ],
      },
      { type: "tipJar", message: "Thanks for stopping by — tips keep the lights on! 💜" },
    ],
  };
}

export interface PreviewTweakResult {
  page: VoicescapePage;
  /** Short human sentence describing the visible change (appended to the reply). */
  note: string;
}

/**
 * Deterministic mock revision (mock #2 of the free preview flow). Applies
 * the visitor's plain-text tweak to the served mock: theme (dark/light),
 * accent color words, avatar emoji words, and a "bigger/bolder hero"
 * intent. Unknown tweaks still produce a VISIBLE variation (accent cycle)
 * plus a note asking for specifics — mock #2 is never identical to mock
 * #1 and never fails to render. Pure and dependency-free.
 */
export function applyPreviewTweak(
  base: VoicescapePage,
  tweak: string
): PreviewTweakResult {
  const safeBase = isValidPage(base)
    ? (JSON.parse(JSON.stringify(base)) as VoicescapePage)
    : templatePreviewPage("you", "", "");
  const page = safeBase;
  const t = (tweak || "").toLowerCase();
  const changes: string[] = [];

  if (/\bdarker\b|\bdark mode\b|\bgo dark\b/.test(t)) {
    page.theme = { ...page.theme, ...PREVIEW_DARK_THEME };
    changes.push("a darker theme");
  } else if (/\blighter\b|\blight mode\b|\bgo light\b|\bbrighter\b|\bbright\b/.test(t)) {
    page.theme = { ...page.theme, ...PREVIEW_LIGHT_THEME };
    changes.push("a lighter theme");
  }
  for (const c of PREVIEW_COLOR_WORDS) {
    if (c.re.test(t)) {
      page.theme = { ...page.theme, accent: c.hex };
      changes.push(`${c.name} accents`);
      break;
    }
  }
  const hero = page.blocks.find((b) => b.type === "hero");
  for (const e of PREVIEW_EMOJI_WORDS) {
    if (e.re.test(t) && hero && hero.type === "hero") {
      (hero as { avatarEmoji?: string }).avatarEmoji = e.emoji;
      changes.push(`a ${e.name} avatar`);
      break;
    }
  }
  if (
    /\bhero\b/.test(t) &&
    /\b(bigger|big|bold|bolder|large|larger|huge|punchier|prominent)\b/.test(t)
  ) {
    page.theme = { ...page.theme, ...PREVIEW_DARK_THEME };
    if (hero && hero.type === "hero") {
      (hero as { avatarEmoji?: string }).avatarEmoji = "🚀";
    }
    changes.push("a bolder hero");
  }

  if (changes.length === 0) {
    // Unknown tweak: still visibly different — cycle the accent palette
    // deterministically off the tweak text, and say what happened.
    let hash = 0;
    for (const ch of t) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const currentIdx = PREVIEW_ACCENTS.indexOf(
      page.theme.accent as (typeof PREVIEW_ACCENTS)[number]
    );
    const next =
      PREVIEW_ACCENTS[(hash + Math.max(0, currentIdx) + 1) % PREVIEW_ACCENTS.length];
    page.theme = { ...page.theme, accent: next };
    return {
      page,
      note:
        "I gave your mock a fresh accent color — tell me exactly what to change (like “darker”, “purple”, or “rocket avatar”) and I'll apply it.",
    };
  }
  return { page, note: `Updated your mock: ${changes.join(", ")}.` };
}
