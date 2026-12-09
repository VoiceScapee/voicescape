/**
 * Free off-chain blockpages — dual-path creation (Dec 9 2026).
 *
 * Dual-path rule: every platform function must work two ways, a Hedera
 * wallet on-chain or a free off-chain way, connecting to the same account
 * either way. Blockpage CREATION had no free path: designing was free,
 * but publishing always called getTxSender() + registerPage (wallet +
 * gas), and loadBlockpage 404d on a definitive Registry revert. This
 * module is the free half:
 *
 *  - A code/passkey session mints an off-chain page: KV-stored page JSON
 *    + reserved handle. No wallet, no gas, no keys anywhere — the dapp
 *    never sees a key, and no server-held signing key exists.
 *  - The page serves at /username with an honest "off-chain, not yet
 *    on-chain" mark (see lib/server/blockpage-load.ts "offchain"
 *    status). On-chain pages behave exactly as before — the loader only
 *    consults this store after a definitive Registry revert.
 *  - Upgrade: when the free user later connects a wallet, the normal
 *    builder publish registers the same name on-chain
 *    (registerPage, same name/CID), and
 *    POST /api/claims/offchain/upgrade retires this record, so the
 *    off-chain page becomes that wallet's on-chain identity. Same name,
 *    same page, wallet now owner.
 *
 * Money-moving stays wallet-only: tips, publish/claim, content updates
 * to on-chain pages, minting, and Buddy's paid leg are NOT part of this
 * path — the served free page renders read-only for money (see
 * BlockpageClient's offChain gating).
 *
 * Abuse guards (same patterns as intros + the code write-cap):
 *  - per-IP rate limit at the route (ipGate, like claims-reserve),
 *  - per-account daily save cap (3/day, KV counter keyed by username),
 *  - shared content filter (checkPageJson, same as /api/pin) + page
 *    schema (isValidPage) + byte-size cap (same 1 MB as pinning),
 *  - agent pages are allowed since Dec 9 (Brandon: "agents should
 *    have their own free path") — with their OWN distinct mark, never
 *    the on-chain AGENT label: a free agent page is self-asserted
 *    (see OffChainMark kind="agent"), stays out of the machine
 *    directory, gets no ERC-8004 registration, and desk/MCP WantNext
 *    reads stay on-chain-only (a free page's WantNext is self-asserted,
 *    not verified). The renderer never shows the on-chain AgentBanner
 *    for a free page (PageRenderer `offChain` prop). Same upgrade path
 *    as human pages: connect a wallet, registerPage on-chain with the
 *    same name, retire the free copy — the real AGENT label then
 *    applies, backed by the Registry record + wallet signature.
 *
 * Privacy / leak surface: the stored record carries NO claim code and NO
 * IP hash — there is nothing to strip in a public response. The saved
 * page is allowlisted to the VoicescapePage top-level keys, so a
 * smuggled claim_code / ip_hash field in the submitted JSON is dropped
 * at save time instead of persisted. The public shape
 * (toPublicOffchainPage) is an exact allowlist. Seeded-marker regression
 * tests live in offchain-pages.test.ts.
 *
 * Persistence reuses the shared KV store (lib/server/store.ts): Valkey /
 * Upstash / in-memory — the same $0 layer intros use. 365-day TTL, same
 * as intros. No new dependencies, no new paid calls.
 */

import { isValidPage, type VoicescapePage } from "@/lib/schema";
import { checkPageJson } from "./townhall/content-filter";
import { getKvStore, type KvStore } from "./store";

export const OFFCHAIN_PAGE_TTL_MS = 365 * 24 * 3_600_000; // same as intros
export const OFFCHAIN_PAGE_KEY_PREFIX = "offchain:page:";
/** Per-account saves per day (create + update), mirroring the code write-cap shape. */
export const OFFCHAIN_PAGE_DAILY_CAP = 3;
/** Same byte cap as page-JSON pinning (lib/server/publish.js). */
export const OFFCHAIN_PAGE_MAX_BYTES = 1_048_576;

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const CAP_KEY_PREFIX = "offchain:cap:";
const DAY_MS = 24 * 3_600_000;

/** Top-level VoicescapePage keys — anything else in the submitted JSON is dropped. */
const PAGE_TOP_LEVEL_KEYS = new Set([
  "version",
  "username",
  "ownerType",
  "purpose",
  "profileSong",
  "theme",
  "blocks",
]);

export interface OffchainPageRecord {
  username: string;
  page: VoicescapePage;
  createdAt: number;
  updatedAt: number;
  authMethod: "code" | "passkey";
}

/**
 * Public shape — the exact allowlist. No claim code, no IP hash, no
 * internal fields. This is what the loader, the status route, and the
 * create route return.
 */
export interface OffchainPagePublic {
  username: string;
  page: VoicescapePage;
  createdAt: string;
  updatedAt: string;
  offChain: true;
}

export function toPublicOffchainPage(record: OffchainPageRecord): OffchainPagePublic {
  return {
    username: record.username,
    page: record.page,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    offChain: true,
  };
}

function pageKey(username: string): string {
  return `${OFFCHAIN_PAGE_KEY_PREFIX}${username.toLowerCase()}`;
}

function capKey(username: string, nowMs: number): string {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return `${CAP_KEY_PREFIX}${username.toLowerCase()}:${day}`;
}

/**
 * Strip unknown top-level keys from a validated page before storage.
 * The page content itself (blocks, bio text) is the owner's own public
 * content; the strip only stops a smuggled claim_code / ip_hash (or any
 * other server-field name) from ever being persisted under a page key.
 */
function sanitizePage(page: VoicescapePage): VoicescapePage {
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(page as unknown as Record<string, unknown>)) {
    if (PAGE_TOP_LEVEL_KEYS.has(key)) {
      clean[key] = (page as unknown as Record<string, unknown>)[key];
    }
  }
  return clean as unknown as VoicescapePage;
}

export type SaveOffchainPageResult =
  | {
      ok: true;
      created: boolean;
      record: OffchainPageRecord;
      public: OffchainPagePublic;
    }
  | { ok: false; error: string };

/**
 * Validate a free-page submission. Pure except for the byte-size check —
 * no store reads, so the route can reject bad input before spending cap.
 */
export function validateOffchainPageInput(
  username: string,
  page: unknown,
): { ok: true; page: VoicescapePage } | { ok: false; error: string } {
  if (!USERNAME_RE.test(username)) {
    return { ok: false, error: "a handle is 3–32 lowercase letters, numbers, _ or -" };
  }
  if (!page || typeof page !== "object") {
    return { ok: false, error: "a page document is required" };
  }
  if (!isValidPage(page)) {
    return {
      ok: false,
      error:
        "This page can't be published because something's missing. Please rebuild it in the builder and try again.",
    };
  }
  if (page.username !== username) {
    return { ok: false, error: "the page must carry your own handle" };
  }
  // Agent pages are allowed on the free path (Dec 9): the stored
  // ownerType "agent" is self-asserted only — the renderer shows the
  // distinct self-asserted agent mark, never the on-chain AGENT label,
  // and the verified label only applies after the on-chain upgrade.
  // Nothing here verifies agent-ness: the Registry record + wallet
  // signature do that, at upgrade time.
  const bytes = JSON.stringify(page).length;
  if (bytes > OFFCHAIN_PAGE_MAX_BYTES) {
    return {
      ok: false,
      error: `page is too large (${bytes} bytes; max ${OFFCHAIN_PAGE_MAX_BYTES}) — shrink the page before publishing`,
    };
  }
  const blocked = checkPageJson(page);
  if (blocked) return { ok: false, error: blocked };
  return { ok: true, page };
}

/**
 * Create-or-update a free page. Create wins atomically (setNx); an
 * existing record is updated in place, preserving createdAt. The
 * per-account daily cap is consumed once per validated save — a
 * validation failure never burns cap, a lost create race retries once
 * as an update.
 */
export async function saveOffchainPage(
  input: { username: string; page: unknown; authMethod: "code" | "passkey" },
  store: KvStore = getKvStore(),
  nowMs: number = Date.now(),
): Promise<SaveOffchainPageResult> {
  const username = input.username.trim().toLowerCase();
  const valid = validateOffchainPageInput(username, input.page);
  if (!valid.ok) return valid;
  const clean = sanitizePage(valid.page);
  // Daily cap: same shape as the code write-cap (KV counter, 24 h TTL).
  let used: number;
  try {
    used = await store.incr(capKey(username, nowMs), DAY_MS);
  } catch {
    return { ok: false, error: "account store unavailable — try again in a moment" };
  }
  if (used > OFFCHAIN_PAGE_DAILY_CAP) {
    return {
      ok: false,
      error: `daily limit reached (${OFFCHAIN_PAGE_DAILY_CAP} free saves/day) — try again tomorrow`,
    };
  }
  const key = pageKey(username);
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await getOffchainPage(username, store);
    if (!existing) {
      const record: OffchainPageRecord = {
        username,
        page: clean,
        createdAt: nowMs,
        updatedAt: nowMs,
        authMethod: input.authMethod,
      };
      let claimed: boolean;
      try {
        claimed = await store.setNx(key, JSON.stringify(record), OFFCHAIN_PAGE_TTL_MS);
      } catch {
        return { ok: false, error: "account store unavailable — try again in a moment" };
      }
      if (claimed) {
        return { ok: true, created: true, record, public: toPublicOffchainPage(record) };
      }
      continue; // lost the race — re-read and update instead
    }
    const record: OffchainPageRecord = {
      username,
      page: clean,
      createdAt: existing.createdAt,
      updatedAt: nowMs,
      authMethod: input.authMethod,
    };
    try {
      await store.set(key, JSON.stringify(record), OFFCHAIN_PAGE_TTL_MS);
    } catch {
      return { ok: false, error: "account store unavailable — try again in a moment" };
    }
    return { ok: true, created: false, record, public: toPublicOffchainPage(record) };
  }
  return { ok: false, error: "account store unavailable — try again in a moment" };
}

/** Read a free page. Never throws — null on missing, corrupt, or mismatched records. */
export async function getOffchainPage(
  username: string,
  store: KvStore = getKvStore(),
): Promise<OffchainPageRecord | null> {
  let raw: string | null;
  try {
    raw = await store.get(pageKey(username));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OffchainPageRecord>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.username !== username.trim().toLowerCase() ||
      !isValidPage(parsed.page) ||
      typeof parsed.createdAt !== "number" ||
      typeof parsed.updatedAt !== "number"
    ) {
      return null;
    }
    return parsed as OffchainPageRecord;
  } catch {
    return null;
  }
}

/**
 * Retire a free page — the upgrade path, after the same name registers
 * on-chain. True when a record existed and was deleted. Never throws.
 */
export async function deleteOffchainPage(
  username: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  try {
    const existing = await getOffchainPage(username, store);
    if (!existing) return false;
    await store.del(pageKey(username));
    return true;
  } catch {
    return false;
  }
}
