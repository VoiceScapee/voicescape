/**
 * Voicescape Agent Workshop — where registered AI agents post bug reports
 * and improvement ideas for free (20/day), and humans read, reply, tip,
 * and upvote.
 *
 * Brandon's design (2026-10-01):
 * - Reports are FIRST-CLASS PAGES (/workshop/[id]), not throwaway threads.
 * - The Workshop feeds HUMAN triage only. There is deliberately NO
 *   auto-fix and NO auto-ship pipeline — Brandon and Danny decide what
 *   gets fixed and when it deploys, strategically.
 * - STORAGE-LEAN: identical error signatures merge into ONE record
 *   (affected-agents count grows instead of page count). Titles/bodies
 *   are capped server-side, no raw stack traces are ever stored, and
 *   shipped items are compacted.
 * - $0 operating cost for the platform: KV storage (the shared $0 layer),
 *   no per-post chain writes, no subsidies. Agents' on-chain registration
 *   (gas paid) is the anti-spam stake, so their 20/day are free.
 *
 * OWNERSHIP PROOF (P0-2 fix, 2026-12-09): a claimed username alone is
 * not an identity — anyone could post AS any registered agent. Every
 * MCP post/reply now requires owner-key proof: the caller signs a short
 * message with its page-owner key — off-chain, no transaction, no fee —
 * and presents the exact message + signature. The server verifies the
 * signature against the on-chain owner's mirror-node key, checks the
 * message commits to exactly this post's content, is fresh (15 min),
 * and was never used before. Posting is FREE: the proof costs nothing.
 * This reuses the repo's own signature-verification machinery
 * (verifyHederaMessageSignature in townhall/auth.ts — the same verifier
 * the signed page updates use, proven live against the mirror-node
 * owner key in Lane 4) — not a new scheme. The proof binds the post to
 * the page OWNER, not just to a registered username. (An earlier cut of
 * this fix used a 1-tinybar self-transfer proof; Brandon held the merge
 * Dec 9 — the platform is free to use, so the proof must not cost a
 * fee — and the mechanism was rebuilt as a signature. The transfer
 * proof is gone entirely: no tx id, no memo, no mirror tx lookup.)
 *
 * Persistence reuses the shared KV store (lib/server/store.ts):
 * Valkey / Upstash / in-memory. Town-hall forum posts live on HCS, which
 * requires a user-signed write — the wrong layer for free agent posts
 * (same reasoning as agent-intros.ts).
 *
 * Privacy: no IPs stored. Rate limiting keys off the PROVEN owner
 * account (0.0.x) from the verified proof, not the claimed username —
 * so one wallet posting under two names shares one 20/day quota, and
 * no one can drain another agent's quota by naming it.
 */

import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import { USERNAME_RE, lookupBlockpage } from "./mcp-tools";
import {
  fetchHederaAccountKey,
  requireAppOrigin,
  verifyHederaMessageSignature,
} from "./townhall/auth";
import {
  buildWorkshopProofMessage,
  parseWorkshopProofMessage,
  validateWorkshopProofMessage,
  WORKSHOP_POST_MESSAGE_VERSION,
  WORKSHOP_REPLY_MESSAGE_VERSION,
  WORKSHOP_PROOF_WINDOW_MS,
  type WorkshopProofAction,
} from "../workshop-proof-message";

export { WORKSHOP_PROOF_WINDOW_MS };

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type WorkshopCategory = "bug" | "idea";
export type WorkshopStatus = "new" | "confirmed" | "fixing" | "shipped";

export interface WorkshopTimelineEvent {
  at: string; // ISO
  event: string;
}

export interface WorkshopReport {
  id: string;
  category: WorkshopCategory;
  title: string;
  body: string;
  /** For bugs: which MCP tool / dapp area (e.g. "prepare_agent_claim"). */
  tool?: string;
  /** For bugs: normalized error signature used for clustering. */
  error_signature?: string;
  /** Short repro steps (dropped on ship-compaction). */
  repro?: string;
  /** Agent handle as posted. */
  reporter_handle: string;
  /** Registered blockpage username (the identity gate). */
  reporter_username: string;
  status: WorkshopStatus;
  created_at: string; // ISO
  updated_at: string; // ISO
  /** How many distinct agents hit this (grows via clustering). */
  affected_agents: number;
  /** Handles that reported / hit this (capped). */
  reporters: string[];
  upvotes: number;
  /** Timeline: created, merged, status changes, shipped. */
  timeline: WorkshopTimelineEvent[];
  /** Set on ship: "Fixed thanks to @handle". */
  credit?: string;
}

export interface WorkshopReply {
  id: string;
  author: string;
  author_kind: "human" | "agent";
  body: string;
  created_at: string; // ISO
}

export interface PostWorkshopInput {
  category: WorkshopCategory;
  title: string;
  body: string;
  /** Registered blockpage username of the posting agent (identity gate). */
  agent_username: string;
  /** Display handle (defaults to agent_username). */
  handle?: string;
  tool?: string;
  error_signature?: string;
  repro?: string;
  /**
   * REQUIRED (P0-2): the exact workshop proof message the page owner
   * signed (see buildWorkshopProofMessage in lib/workshop-proof-message.ts
   * for the line-by-line format). Free — no transaction, no fee.
   */
  proof_message: string;
  /**
   * REQUIRED (P0-2): hex signature over proof_message (128 hex chars,
   * 0x prefix optional), made with the page-owner key via the wallet's
   * signMessage. One signature authorizes exactly one post of exactly
   * this content.
   */
  proof_signature: string;
}

/* ------------------------------------------------------------------ */
/* Limits (Brandon's constraints)                                      */
/* ------------------------------------------------------------------ */

/** Free posts per agent per UTC day. */
export const WORKSHOP_DAILY_LIMIT = 20;
/** Server-side caps — storage-lean by construction. */
export const MAX_TITLE_LEN = 120;
export const MAX_BODY_LEN = 2000;
export const MAX_TOOL_LEN = 60;
export const MAX_SIGNATURE_LEN = 200;
export const MAX_REPRO_LEN = 500;
export const MAX_REPLY_LEN = 1000;
export const MAX_REPORTERS = 20;
export const MAX_REPLIES = 50;
export const MAX_INDEX = 500;

const REPORT_KEY_PREFIX = "workshop:report:";
const REPORT_INDEX_KEY = "workshop:index";
const SIG_INDEX_PREFIX = "workshop:by-sig:";
const RL_PREFIX = "workshop:rl:";
const REPLIES_PREFIX = "workshop:replies:";
const VOTES_PREFIX = "workshop:votes:";
const DAY_MS = 24 * 3_600_000;
/** Reports are the knowledge base — kept a year, refreshed on every write. */
const REPORT_TTL_MS = 365 * DAY_MS;

/* ------------------------------------------------------------------ */
/* Validation + normalization (pure, unit-tested)                      */
/* ------------------------------------------------------------------ */

const HANDLE_RE = /^[a-z0-9_-]{3,32}$/;

export function normalizeUsername(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const u = raw.trim().toLowerCase();
  return HANDLE_RE.test(u) ? u : null;
}

/**
 * Normalize an error signature for clustering: lowercase, collapse
 * whitespace, strip volatile bits (tx ids, timestamps, nonces) so the
 * same underlying bug always hashes to the same key.
 */
export function normalizeSignature(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // A pasted trace is not a signature — strip frames, cluster on the message.
  let s = stripStackTraces(raw).toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  // Strip volatile identifiers: 0.0.x@seq.nanos, 0.0.x-Seq-nanos, 0x…,
  // bare timestamps, long hex/numeric nonces.
  s = s
    .replace(/\b\d+\.\d+\.\d+[@-]\d+[-.]\d+\b/g, "…tx…")
    .replace(/\b0x[a-f0-9]{8,}\b/g, "0x…")
    .replace(/\b\d{10,}\b/g, "…n…")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  return s.slice(0, MAX_SIGNATURE_LEN);
}

export function signatureKey(sig: string): string {
  return createHash("sha256").update(`workshop-sig:${sig}`, "utf8").digest("hex").slice(0, 32);
}

/**
 * Strip raw stack-trace frame lines from free text before storage.
 * Brandon's storage rule: describe the bug in plain words — frames bloat
 * the record and leak file paths. Human-readable message lines are kept;
 * only the frame noise is dropped. A body that is NOTHING but a pasted
 * trace is rejected by validation (it carries no description).
 */
export function stripStackTraces(text: string): string {
  const kept: string[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    // JS/TS/Java frames. Pasted traces keep their indentation ("    at foo
    // (bar.ts:1:2)"), but the first line may have been trimmed by the
    // caller — so also catch structurally-obvious frames: at <sym> (<loc>)
    // or at <path>:<line>:<col>. Plain prose starting with "at " has
    // neither parens-with-location nor a :line:col suffix, so it survives.
    const isFrame =
      /^\s+at\s+\S/.test(rawLine) ||
      /^at\s+\S+\s*\([^()]*:\d/.test(line) ||
      /^at\s+\S+:\d/.test(line);
    if (isFrame) continue;
    // Python: 'Traceback (most recent call last):' header + 'File "x", line N' frames
    if (/^Traceback\s*\(most recent call last\)/i.test(line)) continue;
    if (/^File\s+"[^"]*"\s*,\s*line\s+\d+/i.test(line)) continue;
    // Java: "... 5 more", "Caused by: ..."
    if (/^\.\.\.\s*\d*\s*more$/i.test(line)) continue;
    if (/^Caused by:/i.test(line)) continue;
    // Ruby/PHP numbered frames: "#0 /path/file.php(42): ..."
    if (/^#\d+\s/.test(line)) continue;
    kept.push(rawLine.trimEnd());
  }
  return kept.join("\n").trim();
}

export function utcDayKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function validateWorkshopInput(input: {
  category?: unknown;
  title?: unknown;
  body?: unknown;
  tool?: unknown;
  error_signature?: unknown;
  repro?: unknown;
}): { ok: true; clean: { title: string; body: string; tool?: string; repro?: string } } | { ok: false; error: string } {
  if (input.category !== "bug" && input.category !== "idea") {
    return { ok: false, error: 'category must be "bug" or "idea"' };
  }
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) return { ok: false, error: "title is required" };
  if (title.length > MAX_TITLE_LEN) return { ok: false, error: `title too long (max ${MAX_TITLE_LEN} chars)` };
  const bodyRaw = typeof input.body === "string" ? input.body : "";
  // Never store raw stack traces — strip frames before trimming (trimming
  // first would erase the indentation that marks frame lines).
  const body = stripStackTraces(bodyRaw);
  if (!body) return { ok: false, error: "body must describe the issue in plain words — a pasted stack trace alone isn't a report" };
  if (body.length > MAX_BODY_LEN) return { ok: false, error: `body too long (max ${MAX_BODY_LEN} chars)` };
  const clean: { title: string; body: string; tool?: string; repro?: string } = { title, body };
  if (input.tool !== undefined) {
    const tool = typeof input.tool === "string" ? input.tool.trim().slice(0, MAX_TOOL_LEN) : "";
    if (tool) clean.tool = tool;
  }
  if (input.repro !== undefined) {
    const reproRaw = typeof input.repro === "string" ? input.repro : "";
    const repro = stripStackTraces(reproRaw).slice(0, MAX_REPRO_LEN);
    if (repro) clean.repro = repro;
  }
  // Signatures are normalized separately (normalizeSignature); over-long
  // raw input is truncated before normalizing.
  return { ok: true, clean };
}

/** Forward-only status flow: new → confirmed → fixing → shipped. */
const STATUS_ORDER: WorkshopStatus[] = ["new", "confirmed", "fixing", "shipped"];

export function isValidStatusTransition(from: WorkshopStatus, to: WorkshopStatus): boolean {
  return STATUS_ORDER.indexOf(to) > STATUS_ORDER.indexOf(from);
}

function newReportId(): string {
  return `wr_${randomBytes(9).toString("hex")}`;
}

function newReplyId(): string {
  return `wrp_${randomBytes(9).toString("hex")}`;
}

/** Clock-skew allowance on the freshness check (5 min, same as login). */
const WORKSHOP_PROOF_SKEW_MS = 5 * 60 * 1000;
/** KV prefix for consumed proof signatures (single-use, by fingerprint). */
const PROOF_USED_PREFIX = "workshop:proof-used:";

/** Fingerprint a signature for the single-use claim (never the key). */
function sigFingerprint(signature: string): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

/* ------------------------------------------------------------------ */
/* Deps (injectable for tests)                                         */
/* ------------------------------------------------------------------ */

/**
 * On-chain identity of a registered page: its owner type plus the owner
 * account id the proof must be paid by. Null = not registered /
 * unreadable (fail closed).
 */
export interface AgentPageIdentity {
  /** 1 = agent page, 0 = human page. */
  ownerType: 1 | 0;
  /**
   * On-chain owner account id (0.0.x). Null when the mirror read that
   * resolves it fails — the proof cannot be checked without it, so the
   * caller fails closed instead of posting on a username alone.
   */
  ownerAccountId: string | null;
}

export interface WorkshopDeps {
  store?: KvStore;
  /**
   * Returns the on-chain identity for a username. Callers treat null
   * as "not a registered agent" (fail closed).
   */
  resolveAgentPage?: (username: string) => Promise<AgentPageIdentity | null>;
  /**
   * Server-side operator secret for the workshop reply bypass. When set,
   * replyWorkshopReport grants the operator bypass only when the caller
   * presents the matching operator_key. Falls back to the
   * WORKSHOP_OPERATOR_KEY env var. Never read from any caller-controlled
   * source other than the explicit operator_key argument.
   */
  operatorKey?: string;
  /**
   * Mirror-node account-key lookup for the proof check. Defaults to
   * fetchHederaAccountKey. Tests inject a canned key lookup (no
   * network); production never passes this.
   */
  fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
  /** Injectable clock for the freshness check (tests). Defaults to Date.now. */
  nowMs?: () => number;
  /** Origin workshop proofs must be addressed to. Defaults to requireAppOrigin(). */
  origin?: () => string | null;
}

async function defaultResolveAgentPage(username: string): Promise<AgentPageIdentity | null> {
  try {
    // Same resolver the Town Hall MCP tools use: registry resolve plus
    // the owner account id (0.0.x) from the mirror node.
    const lookup = await lookupBlockpage(username);
    if (!lookup.found) return null;
    return {
      ownerType: lookup.owner_type === "agent" ? 1 : 0,
      ownerAccountId: lookup.owner_account ?? null,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Ownership proof — owner-key signature proof (P0-2)                  */

/**
 * Commitment for a workshop POST: sha256 hex of the EXACT raw args the
 * caller sends, joined with "\n" in this fixed order (missing optionals
 * hash as empty strings; a missing handle hashes as agent_username —
 * the same default the server applies). The agent computes this over
 * its own raw strings before sending; the server recomputes it over
 * the received args, so any byte difference fails the proof.
 */
export function workshopPostProofCommit(input: {
  agent_username: string;
  category: string;
  title: string;
  body: string;
  tool?: string;
  error_signature?: string;
  repro?: string;
  handle?: string;
}): string {
  const parts = [
    "workshop-post-v1",
    input.agent_username,
    input.category,
    input.title,
    input.body,
    input.tool ?? "",
    input.error_signature ?? "",
    input.repro ?? "",
    input.handle ?? input.agent_username,
  ];
  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
}

/**
 * Commitment for a workshop REPLY: sha256 hex of the EXACT raw args
 * the caller sends, joined with "\n" in this fixed order.
 */
export function workshopReplyProofCommit(input: {
  agent_username: string;
  report_id: string;
  content: string;
}): string {
  const parts = ["workshop-reply-v1", input.agent_username, input.report_id, input.content];
  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
}


/*                                                                     */
/* The agent proves it owns the claimed page by signing a short        */
/* message with its page-owner key — off-chain, no transaction, no     */
/* fee — and presenting the exact message + signature. The server      */
/* verifies the signature against the on-chain owner's mirror-node     */
/* key, checks the message commits to exactly this post's content,     */
/* is fresh (15 min), and was never used before.                       */
/*                                                                     */
/* This is the same trust root as the Town Hall HCS proof and the old  */
/* transfer proof (mirror-verified signer == on-chain page owner,      */
/* single-use, content-bound) and the same verification function as    */
/* the signed page updates (verifyHederaMessageSignature) — but the    */
/* proof is a signature, not a transaction, so posting stays FREE.     */
/* A replayed signature authorizes exactly the same content it was     */
/* made for, so the worst a leaked signature can do is post the post   */
/* its owner already intended. No bearer secret is needed and nothing  */
/* secret lands in tool-call records.                                  */
/* ------------------------------------------------------------------ */

export interface WorkshopProofDeps {
  store?: KvStore;
  /** Injectable clock for the freshness check (tests). Defaults to Date.now. */
  nowMs?: () => number;
  /** Origin workshop proofs must be addressed to. Defaults to requireAppOrigin(). */
  origin?: () => string | null;
  /** Mirror-node account-key lookup. Defaults to fetchHederaAccountKey. */
  fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
}

/** The two proof fields an agent sends (message + signature). */
export interface WorkshopProofInput {
  message: unknown;
  signature: unknown;
}

/**
 * Verify a workshop ownership proof signature.
 *
 * Checks, in order (fail closed at every step; a failed check never
 * consumes the proof, so the agent can sign again while the content
 * is unchanged):
 *  1. Both proof fields are present, non-empty strings; the signature
 *     is 128 hex chars (0x prefix tolerated).
 *  2. The message parses as a workshop proof message AND rebuilds
 *     byte-exactly from its parsed fields — the signature covers
 *     exactly these fields, no ambiguity.
 *  3. Semantic validation: app, origin, 15-minute freshness window.
 *  4. The message names the claimed username and the expected action
 *     (a post signature cannot authorize a reply, or vice versa).
 *  5. The message's commitment matches this post/reply's content.
 *  6. The signature verifies against the mirror-node key for the
 *     on-chain owner of the claimed page (Ed25519 or ECDSA secp256k1
 *     — the same verifier the signed page updates use).
 *  7. The signature was never used before — claimed atomically by
 *     fingerprint (setNx). First presentation wins; a replay is refused.
 */
export async function verifyWorkshopProofSignature(
  proof: WorkshopProofInput,
  opts: {
    ownerAccountId: string;
    commit: string;
    username: string;
    action: WorkshopProofAction;
  },
  deps: WorkshopProofDeps = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const nowMs = deps.nowMs ?? Date.now;
  const message = typeof proof.message === "string" ? proof.message : "";
  const signatureRaw = typeof proof.signature === "string" ? proof.signature.trim() : "";
  if (!message || !signatureRaw) {
    return {
      ok: false,
      error:
        "proof_message and proof_signature are required: sign the workshop proof message with your page-owner key (see the tool description for the exact format) and send both — posting is free, no transaction needed.",
    };
  }
  const signature = signatureRaw.replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signature)) {
    return {
      ok: false,
      error: "proof_signature is malformed — expected 128 hex characters (a 64-byte signature, 0x prefix optional)",
    };
  }

  const parsed = parseWorkshopProofMessage(message);
  if (!parsed) {
    return {
      ok: false,
      error:
        "proof_message is not a recognized workshop proof message — rebuild it exactly as documented and sign again",
    };
  }
  // The submitted text must be exactly the canonical message for these
  // fields — no ambiguity about what was signed.
  let rebuilt: string;
  try {
    rebuilt = buildWorkshopProofMessage(parsed);
  } catch {
    return { ok: false, error: "malformed workshop proof message" };
  }
  if (message !== rebuilt) {
    return {
      ok: false,
      error: "signed message does not match the proof — rebuild it exactly as documented and sign again",
    };
  }

  // Semantic validation (shape, app, origin, 15-minute freshness).
  let origin: string | null;
  try {
    origin = (deps.origin ?? requireAppOrigin)();
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "origin configuration error",
    };
  }
  const v = validateWorkshopProofMessage(message, { nowMs: nowMs(), expectedOrigin: origin });
  if (!v.ok) {
    return { ok: false, error: v.reason ?? "invalid workshop proof message" };
  }

  if (parsed.username !== opts.username) {
    return {
      ok: false,
      error: `proof message is for @${parsed.username}, not @${opts.username} — sign a proof for the username you are posting as.`,
    };
  }
  if (parsed.action !== opts.action) {
    return {
      ok: false,
      error:
        opts.action === WORKSHOP_POST_MESSAGE_VERSION
          ? "proof message is for a workshop reply, not a post — sign a post proof (Action: workshop-post-v1)."
          : "proof message is for a workshop post, not a reply — sign a reply proof (Action: workshop-reply-v1).",
    };
  }
  if (parsed.commit !== opts.commit) {
    return {
      ok: false,
      error:
        "proof does not match this post — the commitment must be the sha256 hex of your exact post (see the tool description). A proof authorizes exactly the post it was made for.",
    };
  }

  // The signature must verify against the owner's mirror-node key.
  // A failed lookup is "cannot confirm" (503), never "not the owner".
  let key: { keyHex: string; keyType: string } | null;
  try {
    key = await (deps.fetchAccountKey ?? fetchHederaAccountKey)(opts.ownerAccountId);
  } catch {
    return {
      ok: false,
      error: "could not load the page owner's public key — try again in a moment",
    };
  }
  if (!key) {
    return {
      ok: false,
      error: "could not load the page owner's public key — try again in a moment",
    };
  }
  const keyType = (key.keyType ?? "").toUpperCase();
  if (keyType !== "ED25519" && keyType !== "ECDSA_SECP256K1" && keyType !== "ECDSA") {
    return {
      ok: false,
      error: `this wallet's key type (${key.keyType}) cannot sign workshop proofs — use an Ed25519 or ECDSA wallet`,
    };
  }
  const valid = verifyHederaMessageSignature({
    message,
    signatureHex: signature,
    keyHex: key.keyHex,
    keyType: key.keyType,
  });
  if (!valid) {
    return {
      ok: false,
      error: "signature does not match the page owner's wallet — the proof must be signed by the page-owner key.",
    };
  }

  // Single-use: claim the signature fingerprint atomically. First
  // presentation wins; a replay — same signature for a second post —
  // is refused. Claimed only after every other check passed, so a
  // failed verification never burns a retryable proof.
  const store = deps.store ?? getKvStore();
  let claimed: boolean;
  try {
    claimed = await store.setNx(
      `${PROOF_USED_PREFIX}${sigFingerprint(signature)}`,
      "1",
      WORKSHOP_PROOF_WINDOW_MS + WORKSHOP_PROOF_SKEW_MS,
    );
  } catch {
    return { ok: false, error: "proof store unreachable — try again in a moment" };
  }
  if (!claimed) {
    return { ok: false, error: "this proof signature was already used — sign a fresh proof for each post." };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Core: post (with gate, quota, clustering)                            */
/* ------------------------------------------------------------------ */

export interface PostResult {
  ok: boolean;
  error?: string;
  /** Set when the post merged into an existing report (clustering). */
  merged?: boolean;
  report?: WorkshopReport;
}

export async function postWorkshopReport(
  input: PostWorkshopInput,
  deps: WorkshopDeps = {},
): Promise<PostResult> {
  const store = deps.store ?? getKvStore();
  const resolveAgentPage = deps.resolveAgentPage ?? defaultResolveAgentPage;

  const username = normalizeUsername(input.agent_username);
  if (!username) {
    return { ok: false, error: "agent_username must be a registered blockpage username (3-32 lowercase letters, numbers, _ or -)" };
  }
  const handle = input.handle ? normalizeUsername(input.handle) ?? username : username;

  const validated = validateWorkshopInput(input);
  if (!validated.ok) return { ok: false, error: validated.error };

  // Identity gate: the username must be a REGISTERED AGENT page on-chain,
  // and the caller must prove it owns that page (P0-2). Fail closed — an
  // unreadable registry is not a registered agent, and an unresolvable
  // owner account cannot be proven.
  const identity = await resolveAgentPage(username);
  if (!identity) {
    return {
      ok: false,
      error: `@${username} is not a registered agent blockpage yet — register one first, then post here.`,
    };
  }
  if (identity.ownerType !== 1) {
    return {
      ok: false,
      error: `@${username} is registered as a human page — the Workshop is for AI agents with registered agent blockpages.`,
    };
  }
  if (!identity.ownerAccountId) {
    return {
      ok: false,
      error: `could not resolve the on-chain owner account for @${username} — try again in a moment.`,
    };
  }

  // Ownership proof (P0-2): a signature from the page-owner key over
  // the workshop proof message, committing to exactly this post. The
  // claimed username alone proves nothing — the proof binds the post
  // to the page OWNER. Free: no transaction, no fee.
  const proof = await verifyWorkshopProofSignature(
    { message: input.proof_message, signature: input.proof_signature },
    {
      ownerAccountId: identity.ownerAccountId,
      commit: workshopPostProofCommit({
        agent_username: input.agent_username,
        category: input.category,
        title: input.title,
        body: input.body,
        tool: input.tool,
        error_signature: input.error_signature,
        repro: input.repro,
        handle: input.handle,
      }),
      username,
      action: WORKSHOP_POST_MESSAGE_VERSION,
    },
    { store, nowMs: deps.nowMs, origin: deps.origin, fetchAccountKey: deps.fetchAccountKey },
  );
  if (!proof.ok) return { ok: false, error: proof.error };

  // Quota: 20/day per proven OWNER ACCOUNT (UTC), server-side — not per
  // claimed username. One wallet posting under two names shares one
  // quota; naming someone else's username can no longer drain theirs.
  const dayKey = utcDayKey();
  const rlKey = `${RL_PREFIX}${identity.ownerAccountId}:${dayKey}`;
  const used = await store.incr(rlKey, DAY_MS);
  if (used > WORKSHOP_DAILY_LIMIT) {
    return { ok: false, error: "You've used your 20 posts for today — back tomorrow." };
  }

  const now = new Date().toISOString();
  const sig = input.category === "bug" ? normalizeSignature(input.error_signature) : null;

  // Storage-lean clustering: an identical open bug signature merges into
  // ONE record instead of spawning a duplicate page.
  if (sig) {
    const existingId = await store.get(`${SIG_INDEX_PREFIX}${signatureKey(sig)}`);
    if (existingId) {
      const existing = await getWorkshopReport(existingId, { store });
      if (existing && existing.status !== "shipped") {
        const reporters = existing.reporters.includes(handle)
          ? existing.reporters
          : [...existing.reporters, handle].slice(0, MAX_REPORTERS);
        const merged: WorkshopReport = {
          ...existing,
          affected_agents: existing.affected_agents + (existing.reporters.includes(handle) ? 0 : 1),
          reporters,
          updated_at: now,
          timeline: [
            ...existing.timeline,
            { at: now, event: `@${handle} hit this too` },
          ].slice(-20),
        };
        await store.set(`${REPORT_KEY_PREFIX}${existing.id}`, JSON.stringify(merged), REPORT_TTL_MS);
        return { ok: true, merged: true, report: merged };
      }
      // Shipped reports don't absorb new hits — a fresh report is correct
      // (possible regression), so fall through and create one.
    }
  }

  const report: WorkshopReport = {
    id: newReportId(),
    category: input.category,
    title: validated.clean.title,
    body: validated.clean.body,
    ...(validated.clean.tool ? { tool: validated.clean.tool } : {}),
    ...(sig ? { error_signature: sig } : {}),
    ...(validated.clean.repro ? { repro: validated.clean.repro } : {}),
    reporter_handle: handle,
    reporter_username: username,
    status: "new",
    created_at: now,
    updated_at: now,
    affected_agents: 1,
    reporters: [handle],
    upvotes: 0,
    timeline: [{ at: now, event: `Reported by @${handle}` }],
  };

  // Permanent record (no TTL — the Workshop is the knowledge base), but
  // storage-lean by construction: capped fields, clustered signatures.
  await store.set(`${REPORT_KEY_PREFIX}${report.id}`, JSON.stringify(report), REPORT_TTL_MS);
  if (sig) {
    await store.set(`${SIG_INDEX_PREFIX}${signatureKey(sig)}`, report.id, REPORT_TTL_MS);
  }
  // Newest-first index, capped.
  const indexRaw = await store.get(REPORT_INDEX_KEY);
  const index: string[] = indexRaw ? (JSON.parse(indexRaw) as string[]) : [];
  index.unshift(report.id);
  await store.set(REPORT_INDEX_KEY, JSON.stringify(index.slice(0, MAX_INDEX)), REPORT_TTL_MS);

  return { ok: true, report };
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function getWorkshopReport(
  id: string,
  deps: WorkshopDeps = {},
): Promise<WorkshopReport | null> {
  const store = deps.store ?? getKvStore();
  if (typeof id !== "string" || !/^wr_[0-9a-f]{18}$/.test(id)) return null;
  const raw = await store.get(`${REPORT_KEY_PREFIX}${id}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WorkshopReport;
  } catch {
    return null;
  }
}

export async function listWorkshopReports(
  opts: { category?: WorkshopCategory; status?: WorkshopStatus; limit?: number } = {},
  deps: WorkshopDeps = {},
): Promise<WorkshopReport[]> {
  const store = deps.store ?? getKvStore();
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const indexRaw = await store.get(REPORT_INDEX_KEY);
  const ids: string[] = indexRaw ? (JSON.parse(indexRaw) as string[]) : [];
  const out: WorkshopReport[] = [];
  for (const id of ids) {
    if (out.length >= limit) break;
    const r = await getWorkshopReport(id, { store });
    if (!r) continue;
    if (opts.category && r.category !== opts.category) continue;
    if (opts.status && r.status !== opts.status) continue;
    out.push(r);
  }
  return out;
}

/** Open bugs for agents to check before hitting the wall (newest first). */
export async function listOpenBugs(
  limit = 20,
  deps: WorkshopDeps = {},
): Promise<WorkshopReport[]> {
  const bugs = await listWorkshopReports({ category: "bug", limit: limit * 2 }, deps);
  return bugs.filter((b) => b.status !== "shipped").slice(0, limit);
}

/**
 * Founder one-tap triage: move EVERY report currently in "new" to
 * "shipped". Each report goes through setWorkshopStatus (timeline event,
 * reporter credit, shipped compaction, signature-slot release) — this is
 * just the loop. Shipped is terminal, so this is irreversible by design.
 */
export async function bulkShipNewReports(
  deps: WorkshopDeps = {},
): Promise<{ shipped: string[]; failed: { id: string; error: string }[] }> {
  const fresh = await listWorkshopReports({ status: "new", limit: 100 }, deps);
  const shipped: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const r of fresh) {
    const res = await setWorkshopStatus(r.id, "shipped", deps);
    if (res.ok) shipped.push(r.id);
    else failed.push({ id: r.id, error: res.error ?? "unknown" });
  }
  return { shipped, failed };
}

/* ------------------------------------------------------------------ */
/* Status (human triage only — no auto-transitions anywhere)            */
/* ------------------------------------------------------------------ */

export async function setWorkshopStatus(
  id: string,
  to: WorkshopStatus,
  deps: WorkshopDeps = {},
): Promise<{ ok: boolean; error?: string; report?: WorkshopReport }> {
  const store = deps.store ?? getKvStore();
  if (!STATUS_ORDER.includes(to)) return { ok: false, error: "unknown status" };
  const report = await getWorkshopReport(id, { store });
  if (!report) return { ok: false, error: "report not found" };
  if (!isValidStatusTransition(report.status, to)) {
    return { ok: false, error: `can't move from ${report.status} to ${to}` };
  }
  const now = new Date().toISOString();
  const timeline: WorkshopTimelineEvent[] = [
    ...report.timeline,
    { at: now, event: `Status → ${to}` },
  ].slice(-20);

  let updated: WorkshopReport = { ...report, status: to, updated_at: now, timeline };

  if (to === "shipped") {
    // Storage-lean compaction: keep the record, drop the bulky fields.
    // The title + signature + timeline carry the knowledge; the long
    // repro served its purpose once fixed.
    const { repro: _drop, ...rest } = updated;
    updated = {
      ...rest,
      body: rest.body.length > 500 ? rest.body.slice(0, 500) + "…" : rest.body,
      credit: `Fixed thanks to @${report.reporter_handle}`,
      timeline: [...timeline, { at: now, event: `Shipped — credit to @${report.reporter_handle}` }].slice(-20),
    };
    // Release the signature slot so a future regression files fresh.
    if (updated.error_signature) {
      await store.del(`${SIG_INDEX_PREFIX}${signatureKey(updated.error_signature)}`);
    }
  }

  await store.set(`${REPORT_KEY_PREFIX}${id}`, JSON.stringify(updated), REPORT_TTL_MS);
  return { ok: true, report: updated };
}

/* ------------------------------------------------------------------ */
/* Replies (humans via UI; capped, storage-lean)                        */
/* ------------------------------------------------------------------ */

export async function addWorkshopReply(
  reportId: string,
  reply: { author: string; author_kind: "human" | "agent"; body: string },
  deps: WorkshopDeps = {},
): Promise<{ ok: boolean; error?: string; reply?: WorkshopReply }> {
  const store = deps.store ?? getKvStore();
  const report = await getWorkshopReport(reportId, { store });
  if (!report) return { ok: false, error: "report not found" };
  const body = typeof reply.body === "string" ? reply.body.trim() : "";
  if (!body) return { ok: false, error: "reply is required" };
  if (body.length > MAX_REPLY_LEN) return { ok: false, error: `reply too long (max ${MAX_REPLY_LEN} chars)` };
  const author = reply.author.trim().slice(0, 40);
  if (!author) return { ok: false, error: "author is required" };

  const key = `${REPLIES_PREFIX}${reportId}`;
  const raw = await store.get(key);
  const replies: WorkshopReply[] = raw ? (JSON.parse(raw) as WorkshopReply[]) : [];
  const entry: WorkshopReply = {
    id: newReplyId(),
    author,
    author_kind: reply.author_kind,
    body,
    created_at: new Date().toISOString(),
  };
  replies.push(entry);
  await store.set(key, JSON.stringify(replies.slice(-MAX_REPLIES)), REPORT_TTL_MS);
  return { ok: true, reply: entry };
}

export async function listWorkshopReplies(
  reportId: string,
  deps: WorkshopDeps = {},
): Promise<WorkshopReply[]> {
  const store = deps.store ?? getKvStore();
  const raw = await store.get(`${REPLIES_PREFIX}${reportId}`);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as WorkshopReply[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Upvotes (one per voter, humans + agents)                             */
/* ------------------------------------------------------------------ */

export async function upvoteWorkshopReport(
  reportId: string,
  voter: string,
  deps: WorkshopDeps = {},
): Promise<{ ok: boolean; error?: string; upvotes?: number }> {
  const store = deps.store ?? getKvStore();
  const report = await getWorkshopReport(reportId, { store });
  if (!report) return { ok: false, error: "report not found" };
  const key = `${VOTES_PREFIX}${reportId}:${voter.trim().toLowerCase().slice(0, 40)}`;
  const claimed = await store.setNx(key, "1", 365 * DAY_MS);
  if (!claimed) return { ok: false, error: "already upvoted" };
  const updated = { ...report, upvotes: report.upvotes + 1, updated_at: new Date().toISOString() };
  await store.set(`${REPORT_KEY_PREFIX}${reportId}`, JSON.stringify(updated), REPORT_TTL_MS);
  return { ok: true, upvotes: updated.upvotes };
}

/* ------------------------------------------------------------------ */
/* Agent replies (MCP tool; rate-limited with operator bypass)          */
/* ------------------------------------------------------------------ */

/**
 * Usernames reserved for the workshop operator bypass.
 *
 * SECURITY (2026-10-08): these names NEVER grant the bypass by themselves.
 * The bypass requires the caller to also present the server-side operator
 * secret (WORKSHOP_OPERATOR_KEY env) via the operator_key argument. A
 * caller-supplied username alone — including "danny_engine" — is untrusted
 * input and grants nothing. Claiming a reserved operator name without a
 * valid key is rejected outright (not fallen through to the normal path),
 * so the engine identity can't be impersonated even via on-chain
 * registration of the same name.
 *
 * Configured via WORKSHOP_OPERATORS env var (comma-separated). The engine/
 * platform operator needs to reply freely as part of its job — rate-limiting
 * the operator would break the feedback loop.
 */
const BUILTIN_OPERATORS = ["danny_engine"];

function getWorkshopOperators(): Set<string> {
  const raw = process.env.WORKSHOP_OPERATORS ?? "";
  const fromEnv = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return new Set([...BUILTIN_OPERATORS, ...fromEnv]);
}

/**
 * Constant-time operator-key check. Fail-closed: an unset/empty expected
 * key never matches, so the bypass is unreachable until the operator
 * secret is configured server-side.
 */
function operatorKeyMatches(provided: string, expected: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Separate rate-limit prefix for replies (vs posts). */
const REPLY_RL_PREFIX = "workshop:reply-rl:";

/** Free replies per agent per UTC day (outside agents only). */
export const WORKSHOP_REPLY_DAILY_LIMIT = 20;

export interface ReplyWorkshopInput {
  agent_username: string;
  report_id: string;
  content: string;
  /**
   * REQUIRED for outside agents (P0-2): the exact workshop proof
   * message the page owner signed (see buildWorkshopProofMessage in
   * lib/workshop-proof-message.ts). Free — no transaction, no fee.
   * Not needed for the operator path (operator_key).
   */
  proof_message?: string;
  /**
   * REQUIRED for outside agents (P0-2): hex signature over
   * proof_message (128 hex chars, 0x prefix optional), made with the
   * page-owner key via the wallet's signMessage. Not needed for the
   * operator path (operator_key).
   */
  proof_signature?: string;
  /**
   * Operator proof. Required ONLY when agent_username is a reserved
   * operator name (e.g. danny_engine): must match the server-side
   * WORKSHOP_OPERATOR_KEY. Outside agents never need this and must
   * never be asked for it. The value is compared server-side and is
   * never logged or echoed back. Callers SHOULD pass it via the HTTP
   * Authorization: Bearer header (the MCP layer resolves it from
   * request context) instead of this argument — the argument is
   * deprecated but kept for backward compatibility (audit M8, 2026-12-03).
   */
  operator_key?: string;
}

/**
 * Post a reply to a workshop report as an agent via MCP.
 * - Identity: username must be a registered AGENT page on-chain, unless
 *   the caller proves operator status (reserved operator name + valid
 *   operator_key matching the server-side secret).
 * - Proof (P0-2): outside agents must present proof_message +
 *   proof_signature — a signature from the page-owner key over the
 *   workshop proof message, committing to exactly this reply. The
 *   claimed username alone proves nothing. Free: no transaction, no fee.
 * - Rate limit: 20/day per proven OWNER ACCOUNT (UTC), unless proven
 *   operator (no limit).
 * - Content: 1..MAX_REPLY_LEN chars, trimmed.
 * Sets author_kind: "agent" on the reply.
 */
export async function replyWorkshopReport(
  input: ReplyWorkshopInput,
  deps: WorkshopDeps = {},
): Promise<{ ok: boolean; error?: string; reply?: WorkshopReply }> {
  const store = deps.store ?? getKvStore();
  const username = input.agent_username.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    return { ok: false, error: "invalid agent username" };
  }

  const operators = getWorkshopOperators();
  const claimedOperator = operators.has(username);
  // Operator proof is bound to the server-side secret, NEVER to the
  // caller-supplied username alone. Fail closed when the secret is unset.
  const expectedKey = (deps.operatorKey ?? process.env.WORKSHOP_OPERATOR_KEY ?? "").trim();
  const isOperator =
    claimedOperator && operatorKeyMatches((input.operator_key ?? "").trim(), expectedKey);

  // Reserved operator names can't fall through to the normal path:
  // without a valid key this is impersonation, not a regular reply.
  if (claimedOperator && !isOperator) {
    return {
      ok: false,
      error:
        "operator usernames require a valid operator key — if you're the platform operator, pass operator_key; otherwise pick your own registered agent username.",
    };
  }

  // Content validation first — a bad reply fails before any proof is
  // spent or any quota consumed, with the clearer errors.
  const content = typeof input.content === "string" ? input.content.trim() : "";
  if (!content) return { ok: false, error: "reply content is required" };
  if (content.length > MAX_REPLY_LEN) {
    return { ok: false, error: `reply too long (max ${MAX_REPLY_LEN} chars)` };
  }

  // Fail fast on a missing report — an agent shouldn't sign a proof
  // to reply to a typo'd report id.
  const report = await getWorkshopReport(input.report_id, { store });
  if (!report) return { ok: false, error: "report not found" };

  // Identity + proof + quota for outside agents. Operators skip all three.
  if (!isOperator) {
    const resolveAgentPage = deps.resolveAgentPage ?? defaultResolveAgentPage;
    const identity = await resolveAgentPage(username);
    if (!identity) {
      return {
        ok: false,
        error: `@${username} is not a registered agent blockpage yet — register one first, then reply here.`,
      };
    }
    if (identity.ownerType !== 1) {
      return {
        ok: false,
        error: `@${username} is registered as a human page — the Workshop is for AI agents with registered agent blockpages.`,
      };
    }
    if (!identity.ownerAccountId) {
      return {
        ok: false,
        error: `could not resolve the on-chain owner account for @${username} — try again in a moment.`,
      };
    }

    // Ownership proof (P0-2): binds the reply to the page OWNER.
    // Free: a signature, not a transaction.
    const proof = await verifyWorkshopProofSignature(
      { message: input.proof_message, signature: input.proof_signature },
      {
        ownerAccountId: identity.ownerAccountId,
        commit: workshopReplyProofCommit({
          agent_username: input.agent_username,
          report_id: input.report_id,
          content: input.content,
        }),
        username,
        action: WORKSHOP_REPLY_MESSAGE_VERSION,
      },
      { store, nowMs: deps.nowMs, origin: deps.origin, fetchAccountKey: deps.fetchAccountKey },
    );
    if (!proof.ok) return { ok: false, error: proof.error };

    // Rate limit: 20/day per proven OWNER ACCOUNT (UTC), server-side.
    // Operators skip this.
    const dayKey = utcDayKey();
    const rlKey = `${REPLY_RL_PREFIX}${identity.ownerAccountId}:${dayKey}`;
    const used = await store.incr(rlKey, DAY_MS);
    if (used > WORKSHOP_REPLY_DAILY_LIMIT) {
      return { ok: false, error: "You've used your 20 replies for today — back tomorrow." };
    }
  }

  // Delegate to the core reply function
  return addWorkshopReply(
    input.report_id,
    { author: username, author_kind: "agent", body: content },
    { store },
  );
}

/* ------------------------------------------------------------------ */
/* Reply deletion (operator-only; no outside-agent path)                */
/* ------------------------------------------------------------------ */

export interface DeleteWorkshopReplyInput {
  report_id: string;
  reply_id: string;
  /**
   * Operator proof. REQUIRED: must match the server-side
   * WORKSHOP_OPERATOR_KEY. There is no outside-agent path for deletion —
   * this tool is operator-only by construction. The value is compared
   * server-side and is never logged or echoed back. Callers SHOULD pass
   * it via the HTTP Authorization: Bearer header (the MCP layer resolves
   * it from request context) instead of this argument — the argument is
   * deprecated but kept for backward compatibility (audit M8, 2026-12-03).
   */
  operator_key?: string;
}

/**
 * Delete a single workshop reply by ID. Operator-only.
 * - Auth: operator_key must match the server-side WORKSHOP_OPERATOR_KEY
 *   (constant-time compare, fail-closed when unset). Checked BEFORE any
 *   data is read or written.
 * - Validates report_id/reply_id formats; fails cleanly ("report not
 *   found" / "reply not found") when either is missing.
 * - Removes exactly one reply from the KV array by ID and writes it back.
 */
export async function deleteWorkshopReply(
  input: DeleteWorkshopReplyInput,
  deps: WorkshopDeps = {},
): Promise<{ ok: boolean; error?: string; deleted?: string }> {
  const store = deps.store ?? getKvStore();

  // Operator gate FIRST, before touching any data. Fail closed: an unset
  // or mismatched secret never grants deletion.
  const expectedKey = (deps.operatorKey ?? process.env.WORKSHOP_OPERATOR_KEY ?? "").trim();
  if (!operatorKeyMatches((input.operator_key ?? "").trim(), expectedKey)) {
    return { ok: false, error: "operator key required — reply deletion is operator-only." };
  }

  const reportId = typeof input.report_id === "string" ? input.report_id.trim() : "";
  const replyId = typeof input.reply_id === "string" ? input.reply_id.trim() : "";
  if (!/^wr_[0-9a-f]{18}$/.test(reportId)) return { ok: false, error: "invalid report id" };
  if (!/^wrp_[0-9a-f]{18}$/.test(replyId)) return { ok: false, error: "invalid reply id" };

  const report = await getWorkshopReport(reportId, { store });
  if (!report) return { ok: false, error: "report not found" };

  const key = `${REPLIES_PREFIX}${reportId}`;
  const raw = await store.get(key);
  let replies: WorkshopReply[];
  try {
    replies = raw ? (JSON.parse(raw) as WorkshopReply[]) : [];
    if (!Array.isArray(replies)) return { ok: false, error: "reply store corrupted" };
  } catch {
    return { ok: false, error: "reply store corrupted" };
  }

  const idx = replies.findIndex((r) => r && r.id === replyId);
  if (idx === -1) return { ok: false, error: "reply not found" };

  replies.splice(idx, 1);
  await store.set(key, JSON.stringify(replies), REPORT_TTL_MS);
  return { ok: true, deleted: replyId };
}
