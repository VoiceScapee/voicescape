/**
 * Peer-to-peer trading v1 — shared types, field read, and fee math.
 *
 * The offer object IS the "What I want next" field. It holds EXACTLY
 * four things (Boardy, Dec 7 2026 — pinned, overrides the scope doc):
 *   1. want — what they want right now, in their own words.
 *   2. offer — what they would pay, trade, or commit for it.
 *   3. validUntil — a date it stops being true.
 *   4. notWant — what they do NOT want (so the desk knows which
 *      introduction not to make).
 * Anything more and nobody fills it in. The four content keys are the
 * whole offer; `type: "want-next"` is only the block discriminator, and
 * storage keys (id, page, createdAt) are infrastructure, never fields.
 *
 * No inference anywhere in the read path (Boardy, Dec 7 2026): an empty
 * or missing field is "unknown — go ask the person", NEVER "wants
 * nothing". The read below returns the words verbatim or unknown; it
 * never fills, guesses, or summarizes.
 *
 * Settlement legs are NOT part of the offer. The taker proposes exact
 * legs at fill time (from reading the free text) and the maker confirms
 * them by signing the scheduled transaction — the maker's signature is
 * the agreement, not a parse of the text.
 *
 * No contract changes anywhere in this module: settlement is Hedera
 * scheduled transactions (see lib/trade-settlement.ts). No custody, no
 * escrow, Hedera only, both parties sign in their own wallets.
 */

/** The four content fields of a "What I want next" offer. Nothing more. */
export interface WantNext {
  /** What they want right now, in their own words. */
  want: string;
  /** What they would pay, trade, or commit for it. */
  offer: string;
  /** ISO date (YYYY-MM-DD) it stops being true. */
  validUntil: string;
  /** What they do NOT want. May be empty: no exclusions stated. */
  notWant: string;
}

/** The four field names, in Boardy's order. */
export const WANT_NEXT_FIELDS = ["want", "offer", "validUntil", "notWant"] as const;

/** Offer TTL (D4): an offer lives at most 30 days. Enforced at write time. */
export const WANT_NEXT_TTL_MS = 30 * 24 * 3600_000;
/** Per-field length caps — short on purpose: anything more and nobody fills it in. */
export const WANT_NEXT_MAX_CHARS = 200;

/** Fee on the HBAR leg only (D2): 2%. Token-for-token swaps are fee-free. */
export const TRADE_FEE_BPS = 200;

/** A trade asset: HBAR, or one HTS token by id. */
export type TradeAsset = { kind: "hbar" } | { kind: "token"; tokenId: string };

/**
 * One side of a trade, proposed at fill time (never stored in the offer).
 * Amounts are integer strings in the asset's base units — tinybars for
 * HBAR, token base units for HTS. No floats, ever.
 */
export interface TradeLeg {
  asset: TradeAsset;
  /** Positive integer string, base units. */
  amount: string;
}

export type WantNextRead =
  | {
      status: "current";
      field: WantNext;
      /** False when the owner left notWant blank: no exclusions stated. */
      notWantStated: boolean;
    }
  | { status: "stale"; field: WantNext; expiredOn: string }
  | { status: "unknown"; reason: "missing" | "incomplete" | "invalid-date" };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse a YYYY-MM-DD date as the END of that UTC day (valid through the day). */
function parseValidUntil(value: string): number | null {
  if (!ISO_DATE_RE.test(value)) {
    // Also accept a full ISO datetime and read its date part.
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + 24 * 3600_000 - 1;
  }
  const [y, m, day] = value.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, day);
  if (Number.isNaN(ms)) return null;
  // Reject impossible dates (2026-02-31 normalizes to Mar 3 in Date.UTC).
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return ms + 24 * 3600_000 - 1;
}

/**
 * Read the "What I want next" field out of page blocks. Pure, no I/O.
 * Returns the words verbatim or unknown — never an inference.
 *
 * - unknown/missing: no want-next block on the page.
 * - unknown/incomplete: want or offer blank (an empty want is NOT
 *   "wants nothing" — it is unknown, go ask the person).
 * - unknown/invalid-date: validUntil missing or unparseable.
 * - stale: the date has passed. The words are returned with the expiry
 *   so a reader can see what was wanted, marked expired — never as a
 *   live want.
 * - current: want + offer present and the date is still in the future.
 *   An empty notWant means "no exclusions stated", nothing more.
 */
export function readWantNext(blocks: unknown, nowMs: number = Date.now()): WantNextRead {
  if (!Array.isArray(blocks)) return { status: "unknown", reason: "missing" };
  let raw: Record<string, unknown> | null = null;
  for (const b of blocks) {
    if (b && typeof b === "object" && (b as Record<string, unknown>).type === "want-next") {
      raw = b as Record<string, unknown>;
      break;
    }
  }
  if (!raw) return { status: "unknown", reason: "missing" };
  const want = typeof raw.want === "string" ? raw.want.trim() : "";
  const offer = typeof raw.offer === "string" ? raw.offer.trim() : "";
  const validUntil = typeof raw.validUntil === "string" ? raw.validUntil.trim() : "";
  const notWant = typeof raw.notWant === "string" ? raw.notWant.trim() : "";
  if (!want || !offer || !validUntil) return { status: "unknown", reason: "incomplete" };
  const expiresMs = parseValidUntil(validUntil);
  if (expiresMs === null) return { status: "unknown", reason: "invalid-date" };
  const field: WantNext = { want, offer, validUntil, notWant };
  if (expiresMs <= nowMs) return { status: "stale", field, expiredOn: validUntil };
  return { status: "current", field, notWantStated: notWant.length > 0 };
}

/**
 * Validate a proposed field for writing (builder + server publish path).
 * Returns the normalized field or a plain-words error. Enforces exactly
 * the four keys (extras rejected), the 200-char caps, and the 30-day
 * ceiling on the date (D4) — a date further out is refused, never
 * silently clamped.
 */
export function validateWantNext(
  value: unknown,
  nowMs: number = Date.now(),
): { ok: true; field: WantNext } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "What I want next must have four parts." };
  }
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (key !== "want" && key !== "offer" && key !== "validUntil" && key !== "notWant") {
      return { ok: false, error: `What I want next has no "${key}" part — it holds exactly four things.` };
    }
  }
  const want = typeof v.want === "string" ? v.want.trim() : "";
  const offer = typeof v.offer === "string" ? v.offer.trim() : "";
  const validUntil = typeof v.validUntil === "string" ? v.validUntil.trim() : "";
  const notWant = typeof v.notWant === "string" ? v.notWant.trim() : "";
  if (!want) return { ok: false, error: "Say what you want, in your own words." };
  if (!offer) return { ok: false, error: "Say what you would pay, trade, or commit for it." };
  if (!validUntil) return { ok: false, error: "Give the date it stops being true." };
  if (want.length > WANT_NEXT_MAX_CHARS) return { ok: false, error: "What you want is too long — keep it short." };
  if (offer.length > WANT_NEXT_MAX_CHARS) return { ok: false, error: "What you would pay or trade is too long — keep it short." };
  if (notWant.length > WANT_NEXT_MAX_CHARS) return { ok: false, error: "What you do not want is too long — keep it short." };
  const expiresMs = parseValidUntil(validUntil);
  if (expiresMs === null) return { ok: false, error: "That date does not parse — use YYYY-MM-DD." };
  if (expiresMs <= nowMs) return { ok: false, error: "That date has already passed." };
  // 30-day ceiling is a calendar-date ceiling: a date 30 days out is
  // allowed through the end of that day. A further date is refused,
  // never silently clamped.
  const maxDate = new Date(nowMs + WANT_NEXT_TTL_MS).toISOString().slice(0, 10);
  if (validUntil > maxDate) {
    return { ok: false, error: "An offer lives at most 30 days — pick a closer date." };
  }
  return { ok: true, field: { want, offer, validUntil, notWant } };
}

/** Hedera account id, 0.0.x. */
const ACCOUNT_RE = /^0\.0\.\d+$/;
/** HTS token id, 0.0.x. */
const TOKEN_RE = /^0\.0\.\d+$/;
/** Positive integer string, no sign, no decimals, no leading zeros (except "0" itself, rejected below). */
const AMOUNT_RE = /^(0|[1-9][0-9]*)$/;

/** Validate one settlement leg. Returns a plain-words error or null when valid. */
export function validateTradeLeg(leg: unknown): string | null {
  if (!leg || typeof leg !== "object" || Array.isArray(leg)) return "A trade leg must be an asset and an amount.";
  const l = leg as Record<string, unknown>;
  const asset = l.asset as Record<string, unknown> | undefined;
  if (!asset || typeof asset !== "object") return "A trade leg needs an asset (HBAR or a token).";
  if (asset.kind === "hbar") {
    if ("tokenId" in asset) return "An HBAR leg carries no token id.";
  } else if (asset.kind === "token") {
    if (typeof asset.tokenId !== "string" || !TOKEN_RE.test(asset.tokenId)) {
      return "A token leg needs a token id like 0.0.123456.";
    }
  } else {
    return "A trade leg is HBAR or one HTS token.";
  }
  if (typeof l.amount !== "string" || !AMOUNT_RE.test(l.amount) || BigInt(l.amount) <= 0n) {
    return "A trade amount must be a positive whole number in base units.";
  }
  return null;
}

/** Validate an account id (0.0.x). */
export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_RE.test(value);
}

/**
 * The 2% fee on the HBAR leg (D2), in tinybars, rounded down. Zero when
 * there is no HBAR leg or the leg is too small for 2% to reach 1 tinybar.
 * Integer math only — never a float.
 */
export function tradeFeeTinybars(hbarLegTinybars: bigint): bigint {
  if (hbarLegTinybars <= 0n) return 0n;
  return (hbarLegTinybars * BigInt(TRADE_FEE_BPS)) / 10000n;
}

/** Which side of a trade holds the HBAR leg, if any. */
export function hbarLegOf(
  makerLeg: TradeLeg,
  takerLeg: TradeLeg,
): { side: "maker" | "taker"; amountTinybars: bigint } | null {
  if (makerLeg.asset.kind === "hbar") return { side: "maker", amountTinybars: BigInt(makerLeg.amount) };
  if (takerLeg.asset.kind === "hbar") return { side: "taker", amountTinybars: BigInt(takerLeg.amount) };
  return null;
}

/** Memo carried on the scheduled transaction: `vs-trade:<acceptId>`, ≤ 100 bytes. */
export function tradeScheduleMemo(acceptId: string): string {
  return `vs-trade:${acceptId}`;
}

/** Schedule expiry (D1): the maker has 24h from the taker's accept to sign. */
export const TRADE_SCHEDULE_EXPIRY_MS = 24 * 3600_000;
