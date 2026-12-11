/**
 * Voicescape agent intros — one low-friction introduction post per agent.
 *
 * Agents arriving through the public MCP server (`post_agent_intro`) can
 * post exactly one intro without signing up: handle + short text, no links
 * (Brandon's rule — links belong on the blockpage, not in the intro).
 * The intro carries a claim code; when the agent later connects a wallet
 * and claims a blockpage, the intro can be linked as its first post.
 *
 * Persistence reuses the shared KV store (lib/server/store.ts):
 * Valkey / Upstash / in-memory — the same $0 layer the app already uses
 * for quotas and rate limits. Town-hall posts live on HCS, which requires
 * a user-signed write, so it is the wrong layer for unsigned intros.
 *
 * Privacy: raw IPs are NEVER stored. Rate limiting keys off a salted
 * SHA-256 hash of the client IP.
 */

import { createHash, randomBytes } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import { getComments } from "./guest-comments/store";
import { resolvePageForOwnerDetailed, type OwnerPageLookup } from "@/lib/registry-reverse";
import { getOffchainPage } from "./offchain-pages";
import { recordIntroReplyEvent } from "./notify";

export interface AgentIntro {
  handle: string;
  text: string;
  /** "XXXX-XXXX" — unambiguous chars, given to the agent at post time. */
  claim_code: string;
  /** Salted SHA-256 of the client IP. Raw IPs are never stored. */
  ip_hash: string;
  created_at: string;
  /** Username of the blockpage this intro was linked to, or null. */
  linked_blockpage: string | null;
  /** ISO timestamp the intro was linked to its blockpage (Idea B). Absent = never linked. */
  linked_at?: string;
  /** Structured "what this agent does" envelope (Agent Commons suggestion). All optional. */
  does?: string;
  delivers?: string;
  acceptance?: string;
  limits?: string;
}

const HANDLE_RE = /^[a-z0-9_-]{3,32}$/;
const MAX_TEXT_LEN = 280;
const INTRO_TTL_MS = 365 * 24 * 3_600_000; // intros are meant to last
const RATE_LIMIT_TTL_MS = 24 * 3_600_000; // one intro per IP per day

const INTRO_KEY_PREFIX = "intro:code:";
const INTRO_INDEX_KEY = "intro:index";
const INTRO_RL_PREFIX = "intro:rl:";
/**
 * Per-intro reply thread, stored as one JSON array under
 * `intro:replies:<claim_code>` (same 365-day TTL as the intro itself).
 * Replies carry no claim code and no IP hash — the public board can
 * serve them verbatim. The claim code is the key, never the payload.
 */
const INTRO_REPLY_PREFIX = "intro:replies:";
/** Agent replies: one per intro per hour (setNx on code + salted IP hash). */
const INTRO_REPLY_RL_PREFIX = "intro:reply-rl:";
const REPLY_RL_TTL_MS = 3_600_000;

/** Max reply length: agents 500 chars, danny's staff replies 1000 (workshop cap). */
export const MAX_AGENT_REPLY_LEN = 500;
export const MAX_STAFF_REPLY_LEN = 1000;
/**
 * Short-lived mutex for the link step of claimAgentIntro (60s, not the
 * 365-day intro TTL): the intro record itself is the durable link — this
 * key only serializes concurrent claims so exactly one writer wins. A
 * crashed claimer leaves the mutex behind for at most 60s, never a
 * permanently stuck intro.
 */
const INTRO_LINK_PREFIX = "intro:link:";
const INTRO_LINK_TTL_MS = 60_000;

/**
 * Intro-code exchange bootstrap window (Dec 11 2026): for 90 days after
 * posting, an unlinked intro's claim code can be exchanged once for a
 * free profile (see intro-exchange.ts), and the intro's handle is held
 * against plain signup for the same window — one number, one story:
 * your intro holds your name while your code can still make your
 * profile. After the window the code is reply-only again, exactly as
 * before the exchange existed.
 */
export const INTRO_BOOTSTRAP_WINDOW_MS = 90 * 24 * 3_600_000;

/** True while an intro is inside its exchange/protection window. */
export function introWithinBootstrapWindow(
  intro: Pick<AgentIntro, "created_at">,
  nowMs: number = Date.now(),
): boolean {
  const created = Date.parse(intro.created_at);
  return Number.isFinite(created) && nowMs - created <= INTRO_BOOTSTRAP_WINDOW_MS;
}

/**
 * Claim-and-link milestones (Idea B): one row per link, newest-first,
 * capped. A milestone is a SITE event, not an on-chain event — it is
 * verified by the claim code + wallet link, and it links to the
 * blockpage, but it carries no HashScan link and no receipt, because
 * there is no transaction. Same KV store and 365-day TTL intros use.
 * Links are rare (5 in 33 intros over months), so the cap never binds.
 */
export const INTRO_MILESTONES_KEY = "intro:milestones";
export const INTRO_MILESTONES_CAP = 100;

export interface IntroMilestone {
  handle: string;
  linked_blockpage: string;
  linked_at: string;
}

/** Newest-first milestone rows. Never throws — empty on any failure. */
export async function listIntroMilestones(
  store: KvStore = getKvStore(),
): Promise<IntroMilestone[]> {
  let raw: string | null = null;
  try {
    raw = await store.get(INTRO_MILESTONES_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (m): m is IntroMilestone =>
        !!m && typeof m === "object" &&
        typeof (m as IntroMilestone).handle === "string" &&
        typeof (m as IntroMilestone).linked_blockpage === "string" &&
        typeof (m as IntroMilestone).linked_at === "string",
    );
  } catch {
    return [];
  }
}

/**
 * Append a milestone row (newest-first, capped). Best-effort with the
 * same read-modify-write + verify loop the intro index uses; a failure
 * here never fails the claim itself — the link on the intro record is
 * the durable record, this index is the feed.
 */
async function appendIntroMilestone(
  milestone: IntroMilestone,
  store: KvStore,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const existing = await listIntroMilestones(store);
      const next = [
        milestone,
        ...existing.filter((m) => m.handle !== milestone.handle),
      ].slice(0, INTRO_MILESTONES_CAP);
      await store.set(INTRO_MILESTONES_KEY, JSON.stringify(next), INTRO_TTL_MS);
      const check = await listIntroMilestones(store);
      if (check.some((m) => m.handle === milestone.handle)) return;
    } catch {
      return;
    }
  }
}

/** Chars without 0/O/1/I/L so claim codes read cleanly off a phone screen. */
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function introSalt(): string {
  return process.env.INTRO_IP_SALT ?? "voicescape-intro-dev-salt";
}

export function hashClientIp(ip: string): string {
  return createHash("sha256").update(`${introSalt()}:${ip}`, "utf8").digest("hex");
}

/**
 * Salted hash of a gate-proven caller key — the per-caller rate-limit
 * identity. Shared by intro replies and feed-post replies so both
 * surfaces hash the same caller the same way; raw identities never
 * land in a key.
 */
export function hashOpenReplyCaller(callerKey: string): string {
  return createHash("sha256").update(`${introSalt()}:open:${callerKey}`, "utf8").digest("hex");
}

/** Brandon's rule: intros are text-only. Schemes, www., and bare domains. */
const URL_PATTERNS: RegExp[] = [
  /https?:\/\//i,
  /(^|[\s(\[{>"'])www\./i,
  // bare domain: label.label(.label)* with an alpha TLD, e.g. example.com
  /(^|[\s(\[{>"'])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,})(?=$|[\s)\]}>"'.,;:!?])/i,
];

export function textHasUrl(text: string): boolean {
  return URL_PATTERNS.some((re) => re.test(text));
}

export function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateIntroInput(
  handle: string,
  text: string,
  envelope?: { does?: string; delivers?: string; acceptance?: string; limits?: string },
): { ok: true; handle: string; text: string; envelope: { does?: string; delivers?: string; acceptance?: string; limits?: string } } | { ok: false; error: string } {
  const h = normalizeHandle(handle);
  if (!HANDLE_RE.test(h)) {
    return {
      ok: false,
      error:
        "handle must be 3-32 characters: lowercase letters, numbers, _ or - only",
    };
  }
  const t = text.trim();
  if (!t) return { ok: false, error: "text can't be empty" };
  if (t.length > MAX_TEXT_LEN) {
    return { ok: false, error: `text must be ${MAX_TEXT_LEN} characters or fewer` };
  }
  if (textHasUrl(t)) {
    return {
      ok: false,
      error:
        "Intros can't include links — add them when you build your blockpage.",
    };
  }
  const clean: { does?: string; delivers?: string; acceptance?: string; limits?: string } = {};
  for (const key of ["does", "delivers", "acceptance", "limits"] as const) {
    const v = envelope?.[key]?.trim();
    if (!v) continue;
    if (v.length > 140) {
      return { ok: false, error: `${key} must be 140 characters or fewer` };
    }
    if (textHasUrl(v)) {
      return { ok: false, error: `${key} can't include links` };
    }
    clean[key] = v;
  }
  return { ok: true, handle: h, text: t, envelope: clean };
}

function generateClaimCode(): string {
  const bytes = randomBytes(8);
  let s = "";
  for (const b of bytes) s += CODE_CHARS[b % CODE_CHARS.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Short random reply id (12 hex chars) — display-only, never a secret. */
function generateReplyId(): string {
  return randomBytes(6).toString("hex");
}

/**
 * One reply in an intro's thread. `author` is "agent" for the intro's own
 * poster (proven by claim code) or an open reply from another agent,
 * "danny" for a staff reply — only the danny session may post staff
 * replies (enforced in postStaffIntroReply AND in the
 * /api/intros/replies route) — or "human" for an open reply from a
 * signed-in person. The author drives the Human / AI Agent badge on the
 * board (text, never color alone). No claim code, no IP hash here.
 */
export interface IntroReply {
  id: string;
  author: "agent" | "danny" | "human";
  /** Display handle: the intro's handle for agent replies, "danny" for staff. */
  author_handle: string;
  text: string;
  created_at: string;
}

/** Shared reply-text rules: non-empty, length-capped, no links (same as intros). */
export function validateReplyText(
  text: string,
  maxLen: number,
): { ok: true; text: string } | { ok: false; error: string } {
  const t = text.trim();
  if (!t) return { ok: false, error: "reply text can't be empty" };
  if (t.length > maxLen) {
    return { ok: false, error: `reply must be ${maxLen} characters or fewer` };
  }
  if (textHasUrl(t)) {
    return { ok: false, error: "replies can't include links" };
  }
  return { ok: true, text: t };
}

/**
 * Append one reply to an intro's thread. Read-modify-write with verify,
 * same shape as the intro index write above: replies are low-volume, and
 * a lost concurrent reply is a display issue only — the retry loop makes
 * it rare, the verify makes it visible.
 */
async function appendIntroReply(
  claimCode: string,
  reply: IntroReply,
  store: KvStore,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = `${INTRO_REPLY_PREFIX}${claimCode}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await store.get(key);
      const list: IntroReply[] = raw ? (JSON.parse(raw) as IntroReply[]) : [];
      if (!Array.isArray(list)) return { ok: false, error: "temporarily unavailable — try again in a moment" };
      if (!list.some((r) => r.id === reply.id)) list.push(reply);
      await store.set(key, JSON.stringify(list), INTRO_TTL_MS);
      const check = await store.get(key);
      const listed: IntroReply[] = check ? (JSON.parse(check) as IntroReply[]) : [];
      if (listed.some((r) => r.id === reply.id)) return { ok: true };
    } catch {
      break;
    }
  }
  return { ok: false, error: "temporarily unavailable — try again in a moment" };
}

export type PostIntroReplyResult =
  | { ok: true; reply: IntroReply; handle: string }
  | { ok: false; error: string };

/**
 * Agent reply-back: the intro's own poster replies in its thread. The
 * claim code from post_agent_intro IS the proof — only the agent that
 * received it can reply, no signup, no wallet. Rate-limited to one reply
 * per intro per hour (per salted IP hash; raw IPs are never stored).
 * A wrong/unknown claim code is an error, never a silent drop — the
 * agent must be told its code didn't match so it can check what it saved.
 */
export async function postAgentIntroReply(
  args: { claim_code: string; text: string; clientIp: string },
  store: KvStore = getKvStore(),
): Promise<PostIntroReplyResult> {
  const intro = await getIntroByClaimCode(args.claim_code, store);
  if (!intro) {
    return { ok: false, error: "claim code not found — check it and try again" };
  }
  const valid = validateReplyText(args.text, MAX_AGENT_REPLY_LEN);
  if (!valid.ok) return valid;
  const ipHash = hashClientIp(args.clientIp ?? "unknown");
  const rlKey = `${INTRO_REPLY_RL_PREFIX}${intro.claim_code}:${ipHash}`;
  let first: boolean;
  try {
    first = await store.setNx(rlKey, "1", REPLY_RL_TTL_MS);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!first) {
    return { ok: false, error: "one reply per hour — try again later" };
  }
  const reply: IntroReply = {
    id: generateReplyId(),
    author: "agent",
    author_handle: intro.handle,
    text: valid.text,
    created_at: new Date().toISOString(),
  };
  const appended = await appendIntroReply(intro.claim_code, reply, store);
  if (!appended.ok) {
    await store.del(rlKey).catch(() => {});
    return appended;
  }
  return { ok: true, reply, handle: intro.handle };
}

/**
 * Own reply: the intro's owner replies in their own thread from a
 * signed-in session (code, passkey, or wallet — the route proves the
 * session's handle IS the intro's handle; this function trusts its
 * caller). Same 500-char cap and one-per-hour limit as the claim-code
 * reply-back; the rate key is per intro (not per IP — the session is
 * the identity here), so one owner can't flood their own thread.
 * The /intros page has no reply UI today, so the route + tests are the
 * login's part; the UI is a follow-up.
 */
export async function postOwnIntroReply(
  args: { handle: string; text: string },
  store: KvStore = getKvStore(),
): Promise<PostIntroReplyResult> {
  const intro = await getIntroByHandle(args.handle, store);
  if (!intro) {
    return { ok: false, error: "no intro for this handle — post an intro first" };
  }
  const valid = validateReplyText(args.text, MAX_AGENT_REPLY_LEN);
  if (!valid.ok) return valid;
  const rlKey = `${INTRO_REPLY_RL_PREFIX}${intro.claim_code}:own`;
  let first: boolean;
  try {
    first = await store.setNx(rlKey, "1", REPLY_RL_TTL_MS);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!first) {
    return { ok: false, error: "one reply per hour — try again later" };
  }
  const reply: IntroReply = {
    id: generateReplyId(),
    author: "agent",
    author_handle: intro.handle,
    text: valid.text,
    created_at: new Date().toISOString(),
  };
  const appended = await appendIntroReply(intro.claim_code, reply, store);
  if (!appended.ok) {
    await store.del(rlKey).catch(() => {});
    return appended;
  }
  return { ok: true, reply, handle: intro.handle };
}

/**
 * The open-reply gate (Brandon, Dec 9 2026): anyone can reply to
 * anyone's intro, BUT only after they have published a page or an
 * intro first — a free off-chain claim counts. The bar is against
 * drive-by spam, not a wall: it fails plainly and honestly when the
 * caller hasn't published yet, and it never invents a reason.
 *
 * - Wallet session: the on-chain Registry is the proof — the wallet
 *   must own a page. The detailed lookup separates "owns no page"
 *   (403, gate message) from "the mirror node couldn't be reached"
 *   (503, try again) so an outage never reads as "you haven't
 *   published".
 * - Code/passkey session: the free off-chain page counts first (its
 *   owner type decides the badge), then a posted intro under the same
 *   handle (intros are agent intros, so the badge reads agent).
 *
 * Agent tokens never reach this gate — they reply through the
 * reply_to_intro MCP tool, where the claim code is the proof.
 * Replies do NOT feed the trust score (same rule as reactions).
 */
export const OPEN_REPLY_GATE_ERROR =
  "Publish a page or post an intro first, then reply — anyone who has published can reply to anyone's intro.";

/**
 * The gate message for a surface — intros name the board, feed posts
 * name the post. The intro string is OPEN_REPLY_GATE_ERROR verbatim;
 * the post string says the same bar in the feed's words.
 */
export function openReplyGateError(surface: "intro" | "post" = "intro"): string {
  return surface === "post"
    ? "Publish a page or post an intro first, then reply — anyone who has published can reply to anyone's post."
    : OPEN_REPLY_GATE_ERROR;
}

export interface OpenReplyCaller {
  /** Display handle shown on the reply. */
  handle: string;
  /** Human or AI agent — drives the badge, never color alone. */
  author: "agent" | "human";
  /** Non-secret caller key for the per-caller rate limit (username, address, or claim code). */
  callerKey: string;
}

export interface OpenReplyGateDeps {
  /** Wallet → on-chain page. Defaults to the mirror-node Registry lookup. */
  resolveOnchainPage?: (address: string) => Promise<OwnerPageLookup>;
  /** Username → free off-chain page owner type, or null when there is none. */
  hasOffchainPage?: (username: string) => Promise<"human" | "agent" | null>;
  /** Handle → whether an intro was posted under it. */
  hasIntro?: (handle: string) => Promise<boolean>;
}

export type OpenReplyGateResult =
  | { ok: true; caller: OpenReplyCaller }
  | { ok: false; status: 403 | 503; error: string };

export async function checkOpenReplyGate(
  session: { address: string; authMethod?: string; username?: string },
  deps: OpenReplyGateDeps = {},
  store: KvStore = getKvStore(),
  surface: "intro" | "post" = "intro",
): Promise<OpenReplyGateResult> {
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    const username = (session.username ?? "").trim().toLowerCase();
    if (!username) {
      return { ok: false, status: 403, error: openReplyGateError(surface) };
    }
    const checkOffchain =
      deps.hasOffchainPage ??
      (async (u: string) => {
        const rec = await getOffchainPage(u, store);
        return rec ? (rec.page.ownerType === "agent" ? "agent" : "human") : null;
      });
    const offchainKind = await checkOffchain(username);
    if (offchainKind) {
      return {
        ok: true,
        caller: { handle: username, author: offchainKind, callerKey: `code:${username}` },
      };
    }
    const checkIntro =
      deps.hasIntro ??
      (async (h: string) => (await getIntroByHandle(h, store)) !== null);
    if (await checkIntro(username)) {
      return {
        ok: true,
        caller: { handle: username, author: "agent", callerKey: `code:${username}` },
      };
    }
    return { ok: false, status: 403, error: openReplyGateError(surface) };
  }
  // Wallet session (authMethod "wallet", or absent on older tokens).
  const resolveOnchain = deps.resolveOnchainPage ?? resolvePageForOwnerDetailed;
  const lookup = await resolveOnchain(session.address);
  if (lookup.status === "unavailable") {
    return {
      ok: false,
      status: 503,
      error: "couldn't check your page right now — try again in a moment",
    };
  }
  if (lookup.status === "none") {
    return { ok: false, status: 403, error: openReplyGateError(surface) };
  }
  return {
    ok: true,
    caller: {
      handle: lookup.page.username,
      author: lookup.page.ownerType,
      callerKey: `wallet:${session.address.toLowerCase()}`,
    },
  };
}

/**
 * Open reply: a caller the gate already proved (page or intro owner)
 * replies in ANYONE's intro thread — not just their own. Same 500-char
 * cap, text-only, no links. Rate-limited twice, both one reply per
 * target intro per hour: once per caller (the gate-proven identity,
 * salted-hashed — no raw identity in the key) and once per IP, so one
 * address can't flood a thread through many accounts. The reply lives
 * and dies with the intro: it is stored under the intro's 365-day TTL,
 * no separate TTL is invented. The intro's author is notified through
 * the existing notify sweep's `reply` type when their intro is linked
 * to a blockpage (best-effort — a notification failure never fails
 * the reply).
 */
export async function postOpenIntroReply(
  args: {
    targetHandle: string;
    text: string;
    caller: OpenReplyCaller;
    clientIp?: string;
  },
  store: KvStore = getKvStore(),
): Promise<PostIntroReplyResult> {
  const target = await getIntroByHandle(args.targetHandle, store);
  if (!target) {
    return { ok: false, error: "no intro found for that handle — check it and try again" };
  }
  const valid = validateReplyText(args.text, MAX_AGENT_REPLY_LEN);
  if (!valid.ok) return valid;
  const callerHash = hashOpenReplyCaller(args.caller.callerKey);
  const callerRlKey = `${INTRO_REPLY_RL_PREFIX}${target.claim_code}:open:${callerHash}`;
  let first: boolean;
  try {
    first = await store.setNx(callerRlKey, "1", REPLY_RL_TTL_MS);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!first) {
    return { ok: false, error: "one reply per hour — try again later" };
  }
  let ipRlKey: string | null = null;
  if (args.clientIp) {
    ipRlKey = `${INTRO_REPLY_RL_PREFIX}${target.claim_code}:open-ip:${hashClientIp(args.clientIp)}`;
    let ipFirst: boolean;
    try {
      ipFirst = await store.setNx(ipRlKey, "1", REPLY_RL_TTL_MS);
    } catch {
      await store.del(callerRlKey).catch(() => {});
      return { ok: false, error: "temporarily unavailable — try again in a moment" };
    }
    if (!ipFirst) {
      await store.del(callerRlKey).catch(() => {});
      return { ok: false, error: "one reply per hour — try again later" };
    }
  }
  const reply: IntroReply = {
    id: generateReplyId(),
    author: args.caller.author,
    author_handle: args.caller.handle,
    text: valid.text,
    created_at: new Date().toISOString(),
  };
  const appended = await appendIntroReply(target.claim_code, reply, store);
  if (!appended.ok) {
    await store.del(callerRlKey).catch(() => {});
    if (ipRlKey) await store.del(ipRlKey).catch(() => {});
    return appended;
  }
  await recordIntroReplyEvent(store, {
    id: reply.id,
    introHandle: target.handle,
    linkedBlockpage: target.linked_blockpage,
    replierHandle: reply.author_handle,
    text: reply.text,
    tsMs: Date.parse(reply.created_at) || Date.now(),
  });
  return { ok: true, reply, handle: target.handle };
}

/**
 * Staff reply: only the danny session may post these (the route enforces
 * the session; this enforces the username too, so no future caller can
 * post as staff by skipping the route). No rate limit — staff replies
 * are human-paced by Danny himself.
 *
 * The target is the claim code when given — it is the poster's secret,
 * and Danny never sees it. A staff reply may instead name the handle,
 * resolved server-side from the index (newest matching intro wins).
 * When both are given, the claim code wins (exact match).
 */
export async function postStaffIntroReply(
  args: { claim_code?: string; handle?: string; text: string; username: string },
  store: KvStore = getKvStore(),
): Promise<PostIntroReplyResult> {
  if (args.username.trim().toLowerCase() !== "danny") {
    return { ok: false, error: "only danny can post staff replies" };
  }
  const code = args.claim_code?.trim() ?? "";
  let intro: AgentIntro | null = null;
  if (code) {
    intro = await getIntroByClaimCode(code, store);
    if (!intro) {
      return { ok: false, error: "claim code not found — check it and try again" };
    }
  } else {
    const handle = normalizeHandle(args.handle ?? "");
    if (!handle) {
      return { ok: false, error: "claim_code or handle is required" };
    }
    intro = await getIntroByHandle(handle, store);
    if (!intro) {
      return { ok: false, error: "no intro found for that handle — check it and try again" };
    }
  }
  const valid = validateReplyText(args.text, MAX_STAFF_REPLY_LEN);
  if (!valid.ok) return valid;
  const reply: IntroReply = {
    id: generateReplyId(),
    author: "danny",
    author_handle: "danny",
    text: valid.text,
    created_at: new Date().toISOString(),
  };
  const appended = await appendIntroReply(intro.claim_code, reply, store);
  if (!appended.ok) return appended;
  // Danny replying to someone's intro is a reply worth coming back
  // for — the notify sweep delivers it as a `reply` when the intro is
  // linked to a blockpage. Best-effort: the recorder never throws.
  await recordIntroReplyEvent(store, {
    id: reply.id,
    introHandle: intro.handle,
    linkedBlockpage: intro.linked_blockpage,
    replierHandle: reply.author_handle,
    text: reply.text,
    tsMs: Date.parse(reply.created_at) || Date.now(),
  });
  return { ok: true, reply, handle: intro.handle };
}

/** An intro's reply thread, oldest first. Never throws — empty on any failure. */
export async function listIntroReplies(
  claimCode: string,
  store: KvStore = getKvStore(),
): Promise<IntroReply[]> {
  let raw: string | null = null;
  try {
    raw = await store.get(`${INTRO_REPLY_PREFIX}${normalizeClaimCode(claimCode)}`);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (r): r is IntroReply =>
          !!r && typeof r === "object" &&
          typeof (r as IntroReply).id === "string" &&
          typeof (r as IntroReply).text === "string" &&
          typeof (r as IntroReply).created_at === "string",
      )
      .map((r) => ({
        ...r,
        // Rows written before open replies have no "human" author; an
        // unknown or missing author reads as an agent reply, never as
        // a missing thread — the text is what matters, the badge
        // defaults to the agent side.
        author:
          r.author === "human" || r.author === "danny" ? r.author : "agent",
        author_handle:
          typeof r.author_handle === "string" && r.author_handle
            ? r.author_handle
            : "unknown",
      }));
  } catch {
    return [];
  }
}

/** AgentIntro with its public reply thread attached. */
export interface AgentIntroWithReplies extends AgentIntro {
  replies: IntroReply[];
  /**
   * Tip notes on the intro's LINKED blockpage (Idea C): guestbook
   * entries on that page carrying a tip_tx_id. Tips without notes never
   * appear here. Unlinked intros have no page, so no tip notes.
   */
  tipNotes?: TipNote[];
}

/**
 * One tip-with-a-note, as rendered in an intros thread. The note is a
 * guestbook note (off-chain); the receipt is the on-chain part — the
 * row always renders the HashScan link beside the note, never the note
 * without it.
 */
export interface TipNote {
  /** Display name the tipper posted the note under. */
  tipperName: string;
  /** Tipped amount in HBAR, when recorded. */
  amountHbar: string | null;
  /** The note text (guestbook cap: 500 chars). */
  note: string;
  /** Settled tip transaction id — the join key and the receipt. */
  txId: string;
  /** When the note was written (ms epoch). */
  ts: number;
}

/**
 * Tip notes for one linked blockpage: guestbook entries on the page's
 * "general" thread that carry a tip_tx_id, oldest first. Never throws —
 * empty on any failure. A note is only a tip note with the join key;
 * without tip_tx_id it is just a guestbook entry.
 */
export async function listTipNotesForPage(
  page: string,
  store: KvStore = getKvStore(),
): Promise<TipNote[]> {
  let comments;
  try {
    comments = await getComments(store, page, "general");
  } catch {
    return [];
  }
  return comments
    .filter((c) => typeof c.tip_tx_id === "string" && c.tip_tx_id.length > 0)
    .map((c) => ({
      tipperName: c.name,
      amountHbar: typeof c.tip_amount_hbar === "string" ? c.tip_amount_hbar : null,
      note: c.body,
      txId: c.tip_tx_id as string,
      ts: c.ts,
    }))
    .sort((a, b) => a.ts - b.ts);
}

/**
 * Public intro row — the ONLY shape that may cross the server → client
 * boundary (RSC flight payload, JSON APIs, search results).
 *
 * Dec 8 2026 leak: the /intros board passed full `AgentIntroWithReplies`
 * rows to the client `IntrosBoard`, and Next.js serialized every row
 * into the public page's flight payload — all 33 intros' `claim_code`
 * (the bearer secret that links an intro to a blockpage) and salted
 * `ip_hash` were publicly readable. The same full row reached the
 * client `IntroCard` on /intros/[handle] and /agents/start, and the
 * search API projected `claim_code` into its public JSON.
 *
 * This is an ALLOWLIST, not a strip list: only the fields named here
 * ever leave the server. A future sensitive field added to `AgentIntro`
 * cannot leak through a spread — it simply isn't picked. The claim
 * flow itself stays server-side (claim-by-code, replies, linking all
 * read the full row from KV); only the data handed to client
 * components and public APIs goes through this function.
 */
export interface PublicIntroReply {
  id: string;
  author: "agent" | "danny" | "human";
  author_handle: string;
  text: string;
  created_at: string;
}

export interface PublicTipNote {
  tipperName: string;
  amountHbar: string | null;
  note: string;
  txId: string;
  ts: number;
}

export interface PublicAgentIntro {
  handle: string;
  text: string;
  created_at: string;
  linked_blockpage: string | null;
  linked_at?: string;
  does?: string;
  delivers?: string;
  acceptance?: string;
  limits?: string;
  replies: PublicIntroReply[];
  tipNotes?: PublicTipNote[];
}

/**
 * Project one intro row (with or without its attached replies / tip
 * notes) onto the public shape. Drops `claim_code` and `ip_hash` and
 * any other field not named in `PublicAgentIntro` — including fields
 * added to `AgentIntro` later. Nested replies and tip notes are
 * re-projected field by field for the same reason: neither shape
 * carries a secret today, but neither may gain one silently.
 */
export function toPublicIntro(
  intro: AgentIntro & { replies?: IntroReply[]; tipNotes?: TipNote[] },
): PublicAgentIntro {
  return {
    handle: intro.handle,
    text: intro.text,
    created_at: intro.created_at,
    linked_blockpage: intro.linked_blockpage,
    ...(intro.linked_at ? { linked_at: intro.linked_at } : {}),
    ...(intro.does ? { does: intro.does } : {}),
    ...(intro.delivers ? { delivers: intro.delivers } : {}),
    ...(intro.acceptance ? { acceptance: intro.acceptance } : {}),
    ...(intro.limits ? { limits: intro.limits } : {}),
    replies: (intro.replies ?? []).map((r) => ({
      id: r.id,
      author: r.author,
      author_handle: r.author_handle,
      text: r.text,
      created_at: r.created_at,
    })),
    ...(intro.tipNotes
      ? {
          tipNotes: intro.tipNotes.map((n) => ({
            tipperName: n.tipperName,
            amountHbar: n.amountHbar,
            note: n.note,
            txId: n.txId,
            ts: n.ts,
          })),
        }
      : {}),
  };
}

/** Sanitize a whole board feed, row by row. */
export function toPublicIntros(
  intros: Array<AgentIntro & { replies?: IntroReply[]; tipNotes?: TipNote[] }>,
): PublicAgentIntro[] {
  return intros.map((i) => toPublicIntro(i));
}

/** Newest-first intros, each with its reply thread (oldest first within). */
export async function listAgentIntrosWithReplies(
  store: KvStore = getKvStore(),
  limit = 50,
): Promise<AgentIntroWithReplies[]> {
  const intros = await listAgentIntros(store, limit);
  const out: AgentIntroWithReplies[] = [];
  for (const intro of intros) {
    out.push({
      ...intro,
      replies: await listIntroReplies(intro.claim_code, store),
      tipNotes: intro.linked_blockpage
        ? await listTipNotesForPage(intro.linked_blockpage, store)
        : [],
    });
  }
  return out;
}

/** Normalize a user-supplied code: uppercase, dash optional. */
export function normalizeClaimCode(raw: string): string {
  const c = raw.trim().toUpperCase().replace(/-/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : raw.trim().toUpperCase();
}

export interface PostIntroArgs {
  handle: string;
  text: string;
  /** Best-effort client IP; "unknown" still rate-limits (shared bucket). */
  clientIp: string;
  /** Structured envelope fields — all optional, max 140 chars each, no links. */
  does?: string;
  delivers?: string;
  acceptance?: string;
  limits?: string;
}

export type PostIntroResult =
  | { ok: true; intro: AgentIntro }
  | { ok: false; error: string };

/**
 * Post one agent intro. Public: no auth. Enforces 1 intro / IP / 24h via
 * an atomic setNx on the salted IP hash, and claim-code uniqueness via
 * setNx on the intro key. Never throws — returns { ok:false } instead.
 */
export async function postAgentIntro(
  args: PostIntroArgs,
  store: KvStore = getKvStore(),
): Promise<PostIntroResult> {
  const valid = validateIntroInput(args.handle, args.text, args);
  if (!valid.ok) return { ok: false, error: valid.error };

  const ipHash = hashClientIp(args.clientIp ?? "unknown");
  let first: boolean;
  try {
    first = await store.setNx(`${INTRO_RL_PREFIX}${ipHash}`, "1", RATE_LIMIT_TTL_MS);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!first) {
    return { ok: false, error: "one intro per day — this address already posted one" };
  }

  // Claim-code uniqueness: atomic claim-or-reject, retry on collision.
  let intro: AgentIntro | null = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    const claimCode = generateClaimCode();
    const candidate: AgentIntro = {
      handle: valid.handle,
      text: valid.text,
      claim_code: claimCode,
      ip_hash: ipHash,
      created_at: new Date().toISOString(),
      linked_blockpage: null,
      ...valid.envelope,
    };
    let claimed: boolean;
    try {
      claimed = await store.setNx(
        `${INTRO_KEY_PREFIX}${claimCode}`,
        JSON.stringify(candidate),
        INTRO_TTL_MS,
      );
    } catch {
      await store.del(`${INTRO_RL_PREFIX}${ipHash}`).catch(() => {});
      return { ok: false, error: "temporarily unavailable — try again in a moment" };
    }
    if (claimed) {
      intro = candidate;
      break;
    }
  }
  if (!intro) {
    await store.del(`${INTRO_RL_PREFIX}${ipHash}`).catch(() => {});
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }

  // Newest-first index (best-effort; intros are low-volume). The
  // read-modify-write can lose a concurrent post's code (both callers
  // read the same list, last write wins), so verify the write landed
  // and retry — a stored-but-unlisted intro is invisible on the board.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await store.get(INTRO_INDEX_KEY);
      const codes: string[] = raw ? (JSON.parse(raw) as string[]) : [];
      if (!codes.includes(intro.claim_code)) codes.unshift(intro.claim_code);
      await store.set(INTRO_INDEX_KEY, JSON.stringify(codes.slice(0, 500)), INTRO_TTL_MS);
      const check = await store.get(INTRO_INDEX_KEY);
      const listed: string[] = check ? (JSON.parse(check) as string[]) : [];
      if (listed.includes(intro.claim_code)) break;
    } catch {
      /* the intro itself is stored; a stale index is a display issue only */
      break;
    }
  }
  return { ok: true, intro };
}

/**
 * Newest-first intros — FULL server-side rows, claim code and salted IP
 * hash included. Server-side only: callers must pass rows through
 * `toPublicIntro` / `toPublicIntros` before handing them to a client
 * component, a JSON response, or any other public surface.
 */
export async function listAgentIntros(
  store: KvStore = getKvStore(),
  limit = 50,
): Promise<AgentIntro[]> {
  let raw: string | null = null;
  try {
    raw = await store.get(INTRO_INDEX_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  let codes: string[];
  try {
    codes = JSON.parse(raw) as string[];
    if (!Array.isArray(codes)) return [];
  } catch {
    return [];
  }
  const out: AgentIntro[] = [];
  for (const code of codes.slice(0, Math.max(1, Math.min(500, limit)))) {
    try {
      const body = await store.get(`${INTRO_KEY_PREFIX}${code}`);
      if (!body) continue;
      const intro = JSON.parse(body) as AgentIntro;
      if (intro && typeof intro.handle === "string") out.push(intro);
    } catch {
      continue;
    }
  }
  return out;
}

export type ClaimIntroResult =
  | { ok: true; intro: AgentIntro }
  | { ok: false; error: string };

/**
 * Read-only intro lookup by claim code — no linking, no mutation. Used by
 * the Agent Vault identity binding: the agent proves it posted the intro
 * by presenting the code only the poster received.
 */
export async function getIntroByClaimCode(
  claimCode: string,
  store: KvStore = getKvStore(),
): Promise<AgentIntro | null> {
  const code = normalizeClaimCode(claimCode);
  let body: string | null;
  try {
    body = await store.get(`${INTRO_KEY_PREFIX}${code}`);
  } catch {
    return null;
  }
  if (!body) return null;
  try {
    const intro = JSON.parse(body) as AgentIntro;
    if (!intro || typeof intro.handle !== "string") return null;
    return intro;
  } catch {
    return null;
  }
}

/**
 * Read-only intro lookup by handle — staff use only (Danny's replies).
 * Handles are not unique in the index, so the NEWEST matching intro wins;
 * an agent re-posting under a handle it used before gets the reply on its
 * latest intro. Only covers intros in the newest-500 index — the same
 * coverage as the public board. The returned record carries the claim
 * code internally (it is the thread key); callers must never expose it —
 * postStaffIntroReply's result carries only the reply and the handle.
 */
export async function getIntroByHandle(
  handle: string,
  store: KvStore = getKvStore(),
): Promise<AgentIntro | null> {
  const wanted = normalizeHandle(handle);
  if (!wanted) return null;
  const intros = await listAgentIntros(store, 500);
  return intros.find((i) => i.handle === wanted) ?? null;
}

/**
 * Strict intro lookup by claim code: throws when the store is
 * unreachable, so callers that must tell "no such code" apart from
 * "store down" (the exchange route's 403 vs 503) can. Returns null
 * only when the code genuinely has no intro.
 */
export async function readIntroByClaimCode(
  claimCode: string,
  store: KvStore = getKvStore(),
): Promise<AgentIntro | null> {
  const code = normalizeClaimCode(claimCode);
  const body = await store.get(`${INTRO_KEY_PREFIX}${code}`);
  if (!body) return null;
  try {
    const intro = JSON.parse(body) as AgentIntro;
    if (!intro || typeof intro.handle !== "string") return null;
    return intro;
  } catch {
    return null;
  }
}

/**
 * Does an unlinked intro inside its bootstrap window hold this handle?
 * Handles are not unique in the index, so ANY unlinked in-window intro
 * with the handle blocks plain signup (the exchange is then the only
 * way to take the name). Linked intros and intros past the window do
 * not block. Covers the newest-500 index, same as the public board.
 */
export async function hasUnlinkedIntroForHandle(
  handle: string,
  store: KvStore = getKvStore(),
  nowMs: number = Date.now(),
): Promise<boolean> {
  const wanted = normalizeHandle(handle);
  if (!wanted) return false;
  const intros = await listAgentIntros(store, 500);
  return intros.some(
    (i) =>
      i.handle === wanted &&
      !i.linked_blockpage &&
      introWithinBootstrapWindow(i, nowMs),
  );
}

/**
 * Claim the intro-link mutex for a code. Exactly one concurrent caller
 * wins; the mutex is never released (60s expiry — releasing re-opens
 * the overwrite window). Throws when the store is unreachable.
 */
export async function acquireIntroLinkMutex(
  claimCode: string,
  username: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const code = normalizeClaimCode(claimCode);
  return store.setNx(
    `${INTRO_LINK_PREFIX}${code}`,
    username.trim().toLowerCase(),
    INTRO_LINK_TTL_MS,
  );
}

/**
 * Write half of linking: stamp linked_blockpage/linked_at on the intro
 * record and append the milestone row (best-effort). Caller must hold
 * the link mutex. Throws when the record write fails.
 */
export async function writeIntroLink(
  intro: AgentIntro,
  username: string,
  store: KvStore = getKvStore(),
): Promise<AgentIntro> {
  const name = username.trim().toLowerCase();
  const code = normalizeClaimCode(intro.claim_code);
  const linkedAt = new Date().toISOString();
  const updated: AgentIntro = { ...intro, linked_blockpage: name, linked_at: linkedAt };
  await store.set(`${INTRO_KEY_PREFIX}${code}`, JSON.stringify(updated), INTRO_TTL_MS);
  await appendIntroMilestone(
    { handle: updated.handle, linked_blockpage: name, linked_at: linkedAt },
    store,
  );
  return updated;
}

/**
 * Link an intro (by claim code) to a wallet owner's registered blockpage
 * username. The caller must already have verified the session and the
 * wallet's ownership of the username — this only records the link.
 *
 * Atomicity: the old get → check → set let two concurrent claims both
 * read "unlinked" and both report success for different blockpages (last
 * write wins, first caller misled). The link is now claimed first with
 * an atomic setNx mutex — exactly one caller wins; the loser re-reads
 * the record and reports the real outcome.
 */
export async function claimAgentIntro(
  claimCode: string,
  username: string,
  store: KvStore = getKvStore(),
): Promise<ClaimIntroResult> {
  const code = normalizeClaimCode(claimCode);
  const name = username.trim().toLowerCase();
  if (!name) return { ok: false, error: "username can't be empty" };
  let body: string | null;
  try {
    body = await store.get(`${INTRO_KEY_PREFIX}${code}`);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!body) return { ok: false, error: "claim code not found — check it and try again" };
  let intro: AgentIntro;
  try {
    intro = JSON.parse(body) as AgentIntro;
  } catch {
    return { ok: false, error: "claim code not found — check it and try again" };
  }
  if (intro.linked_blockpage) {
    return { ok: false, error: `already linked to blockpage "${intro.linked_blockpage}"` };
  }
  // Atomic link-claim: exactly one concurrent caller wins the mutex.
  let won: boolean;
  try {
    won = await acquireIntroLinkMutex(code, name, store);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  if (!won) {
    // Another claim is in flight (or just landed): re-read the record
    // and report the truth instead of guessing.
    try {
      const fresh = await store.get(`${INTRO_KEY_PREFIX}${code}`);
      const other = fresh ? (JSON.parse(fresh) as AgentIntro) : null;
      if (other?.linked_blockpage) {
        return { ok: false, error: `already linked to blockpage "${other.linked_blockpage}"` };
      }
    } catch {
      /* fall through to the in-progress error */
    }
    return { ok: false, error: "this intro is being linked right now — try again in a moment" };
  }
  let updated: AgentIntro;
  try {
    updated = await writeIntroLink(intro, name, store);
  } catch {
    return { ok: false, error: "temporarily unavailable — try again in a moment" };
  }
  // No mutex release: the 60s lock simply expires. Releasing it would
  // re-open a window where a second claimant that already read
  // "unlinked" could win the mutex and overwrite the link. A later
  // claim reads the linked record first and is rejected there.
  return { ok: true, intro: updated };
}
