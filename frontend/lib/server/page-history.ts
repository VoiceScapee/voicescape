/**
 * Blockpage version history — version types, merge + ordering, change
 * summaries, receipt URLs, and history storage.
 *
 * Two chains, kept separate and labelled by source — never merged into one
 * timeline that pretends second precision:
 *
 * - Signed versions: off-chain updates the owner signed with their own key
 *   (see lib/server/signed-page-updates.ts). Their date is the SERVER
 *   received-at time plus the owner's own signed "Issued At" — never chain
 *   time. Signed history starts when this feature ships; past signed
 *   versions were overwritten in place and are unrecoverable.
 * - On-chain versions: registerPage / updatePage transactions, recovered
 *   from the mirror-node contract-results feed (see
 *   lib/server/page-history-chain.ts). Their date is the consensus time.
 *
 * Storage: one key per page, a single array, newest first, cap 50, 365-day
 * TTL refreshed on append. Old CIDs stay pinned — no unpin path exists and
 * none is added here.
 *
 * No new dependencies. No keys, ever — history only records signatures
 * the owner already made.
 */

import type { KvStore } from "./store";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/** A signed off-chain update, as the owner signed it. */
export interface SignedHistoryVersion {
  kind: "signed";
  /** Monotonic per-owner nonce (1, 2, 3, …) — the version's identity. */
  nonce: number;
  /** IPFS CID of the page JSON this version points at. */
  cid: string;
  /** The on-chain CID this version edited from. */
  baseCid: string;
  /** The owner's Hedera account id (0.0.x) that signed this version. */
  signerAccountId: string;
  /**
   * Server received-at (ms). Shown in the detail panel alongside the
   * owner's own signed "Issued At" — never as the list date, and never
   * as chain time: the list date for a signed version is the signed
   * time below, labelled "Signed".
   */
  receivedAtMs: number;
  /** The owner's own signed "Issued At" (ISO), bounded to a 15-min window. */
  issuedAt: string;
  /** The exact message the owner signed. */
  message: string;
  /** The owner's signature over the message (hex). */
  signature: string;
  /** One-line human summary, computed at record time (see below). */
  summary: string;
}

/** A registerPage / updatePage transaction, recovered from the mirror. */
export interface OnChainHistoryVersion {
  kind: "on-chain";
  /** Dashed tx id "0.0.N-seconds-nanos" (mirror transaction_id) — null only when the mirror lookup failed. */
  txId: string | null;
  /** Mirror tx hash (0x…) — fallback receipt when the tx id is unknown. */
  txHash: string | null;
  /** IPFS CID the transaction set. */
  cid: string;
  /** CID the previous version pointed at (null on the root). */
  prevCid: string | null;
  /** The wallet that signed and paid gas for the transaction. */
  signerAccountId: string;
  /** Mirror consensus timestamp (ms) — authoritative chain time. */
  consensusAtMs: number;
  /** One-line human summary ("Original page" on the root). */
  summary: string;
  /** True for the registerPage transaction that created the page. */
  isOriginal: boolean;
}

export type PageHistoryVersion = SignedHistoryVersion | OnChainHistoryVersion;

/* ------------------------------------------------------------------ */
/* Caps + keys                                                         */
/* ------------------------------------------------------------------ */

/** Signed versions live 365 days; every append refreshes the key. */
export const PAGE_HISTORY_TTL_MS = 365 * 24 * 60 * 60 * 1000;
/** Oldest signed versions drop off past this many stored. */
export const PAGE_HISTORY_MAX_VERSIONS = 50;
/** List page size — the route and the component both use this. */
export const PAGE_HISTORY_PAGE_SIZE = 20;
/** The on-chain chain is re-scanned at most once an hour per page. */
export const PAGE_HISTORY_CHAIN_TTL_MS = 60 * 60 * 1000;

/** One history key per page — a single array, newest first. */
export function pageHistoryKey(username: string): string {
  return `signed-page-update:history:${username.toLowerCase()}`;
}

/** Cached on-chain chain per page (register + every updatePage). */
export function pageHistoryChainKey(username: string): string {
  return `page-history:chain:${username.toLowerCase()}`;
}

/* ------------------------------------------------------------------ */
/* Validation (fail-closed: a corrupt row is dropped, never served)    */
/* ------------------------------------------------------------------ */

export function isSignedHistoryVersion(v: unknown): v is SignedHistoryVersion {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    r.kind === "signed" &&
    typeof r.nonce === "number" &&
    Number.isSafeInteger(r.nonce) &&
    r.nonce >= 0 &&
    typeof r.cid === "string" &&
    r.cid.length > 0 &&
    typeof r.baseCid === "string" &&
    typeof r.signerAccountId === "string" &&
    r.signerAccountId.length > 0 &&
    typeof r.receivedAtMs === "number" &&
    Number.isFinite(r.receivedAtMs) &&
    typeof r.issuedAt === "string" &&
    typeof r.message === "string" &&
    typeof r.signature === "string"
  );
}

/**
 * Parse the stored signed history. Rows older than the 365-day TTL fall
 * out here too — the key TTL is the first line of defence, this is the
 * second, so a backend that ignores TTLs still never serves a stale row.
 */
export function parseSignedHistory(
  raw: string | null,
  nowMs: number = Date.now(),
): SignedHistoryVersion[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (v): v is SignedHistoryVersion =>
      isSignedHistoryVersion(v) &&
      v.receivedAtMs > nowMs - PAGE_HISTORY_TTL_MS &&
      v.receivedAtMs <= nowMs + 60_000,
  );
}

export function isOnChainHistoryVersion(v: unknown): v is OnChainHistoryVersion {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    r.kind === "on-chain" &&
    (r.txId === null || (typeof r.txId === "string" && r.txId.length > 0)) &&
    (r.txHash === null || typeof r.txHash === "string") &&
    typeof r.cid === "string" &&
    r.cid.length > 0 &&
    (r.prevCid === null || typeof r.prevCid === "string") &&
    typeof r.signerAccountId === "string" &&
    r.signerAccountId.length > 0 &&
    typeof r.consensusAtMs === "number" &&
    Number.isFinite(r.consensusAtMs) &&
    typeof r.summary === "string" &&
    typeof r.isOriginal === "boolean"
  );
}

/** Parse a cached on-chain chain. The on-chain root never expires. */
export function parseOnChainChain(raw: string | null): OnChainHistoryVersion[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isOnChainHistoryVersion);
}

/* ------------------------------------------------------------------ */
/* Append (best-effort — never throws, never fails the update)         */
/* ------------------------------------------------------------------ */

/**
 * Record one signed version. Idempotent on nonce: a replayed submit
 * (same nonce) is never recorded twice. Returns false on any failure —
 * the caller ignores the result; a missed history row must never fail
 * the page update it records.
 */
export async function appendSignedHistoryVersion(
  store: KvStore,
  username: string,
  version: SignedHistoryVersion,
): Promise<boolean> {
  try {
    const existing = parseSignedHistory(await store.get(pageHistoryKey(username)));
    if (existing.some((v) => v.nonce === version.nonce)) return true;
    const next = [version, ...existing].slice(0, PAGE_HISTORY_MAX_VERSIONS);
    await store.set(pageHistoryKey(username), JSON.stringify(next), PAGE_HISTORY_TTL_MS);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Merge + ordering + pagination                                       */
/* ------------------------------------------------------------------ */

/** The timestamp a version sorts by — source-dependent, never mixed up. */
export function versionTimeMs(v: PageHistoryVersion): number {
  return v.kind === "on-chain" ? v.consensusAtMs : v.receivedAtMs;
}

/**
 * Merge both chains, newest first. Ties (same millisecond — possible
 * when a signed update lands in the same second as a chain tx) list the
 * on-chain version first: it is the anchor the signed version edited
 * from. The list is labelled "Newest first" — it makes no claim of exact
 * interleaving at second precision.
 */
export function mergeHistoryVersions(
  signed: SignedHistoryVersion[],
  onChain: OnChainHistoryVersion[],
): PageHistoryVersion[] {
  const all: PageHistoryVersion[] = [...signed, ...onChain];
  return all.sort((a, b) => {
    const dt = versionTimeMs(b) - versionTimeMs(a);
    if (dt !== 0) return dt;
    if (a.kind === "on-chain" && b.kind === "signed") return -1;
    if (a.kind === "signed" && b.kind === "on-chain") return 1;
    return 0;
  });
}

/**
 * Cursor pagination over a merged list. The cursor is a plain decimal
 * offset; a garbage cursor restarts at 0. Limit is clamped to the page
 * size so a caller can never ask for the whole list at once.
 */
export function paginateHistoryVersions(
  versions: PageHistoryVersion[],
  cursor: string | null,
  limit: number,
): { page: PageHistoryVersion[]; nextCursor: string | null } {
  const safeLimit = Math.min(
    Math.max(1, Math.floor(limit) || PAGE_HISTORY_PAGE_SIZE),
    PAGE_HISTORY_PAGE_SIZE,
  );
  let offset = 0;
  if (cursor != null && /^\d+$/.test(cursor)) offset = Number(cursor);
  const page = versions.slice(offset, offset + safeLimit);
  const nextCursor =
    offset + page.length < versions.length ? String(offset + page.length) : null;
  return { page, nextCursor };
}

/**
 * True when the signed past is known to be missing: the page has
 * on-chain versions older than the oldest signed version (or no signed
 * versions at all). The list says so in that case — signed history
 * starts at deploy, past signed versions are gone.
 */
export function signedPastMissing(
  signed: SignedHistoryVersion[],
  onChain: OnChainHistoryVersion[],
): boolean {
  if (onChain.length === 0) return false;
  if (signed.length === 0) return true;
  const oldestSigned = Math.min(...signed.map((v) => v.receivedAtMs));
  return onChain.some((v) => v.consensusAtMs < oldestSigned);
}

/* ------------------------------------------------------------------ */
/* Change summaries — pure differ over two page docs                   */
/* ------------------------------------------------------------------ */

const BLOCK_LABELS: Record<string, string> = {
  hero: "Title",
  bio: "Bio",
  links: "Links",
  socials: "Socials",
  tipJar: "Tip jar",
  guestbook: "Guestbook",
  guestComments: "Guest comments",
  video: "Video",
  poll: "Poll",
  music: "Music",
  gallery: "Gallery",
  nftGallery: "NFT gallery",
  top8: "Top 8",
  services: "Services",
  capabilities: "Capabilities",
  operator: "Operator",
  reviews: "Reviews",
  booking: "Booking",
  livestream: "Livestream",
  heartbeat: "Heartbeat",
  badges: "Badges",
  tabs: "Tabs",
  chat: "Chat",
};

/** Fixed compare order — title and bio first, then the rest. */
const BLOCK_ORDER = [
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
  "capabilities",
  "operator",
  "reviews",
  "booking",
  "livestream",
  "heartbeat",
  "badges",
  "tabs",
  "chat",
];

function labelFor(type: string): string {
  return BLOCK_LABELS[type] ?? type;
}

type BlockRecord = Record<string, unknown>;

function blocksOf(page: unknown): BlockRecord[] {
  if (!page || typeof page !== "object") return [];
  const blocks = (page as { blocks?: unknown }).blocks;
  if (!Array.isArray(blocks)) return [];
  return blocks.filter(
    (b): b is BlockRecord => !!b && typeof b === "object",
  );
}

function firstHost(urls: string[]): string | null {
  for (const url of urls) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      if (host) return host;
    } catch {
      // Not a URL — skip it.
    }
  }
  return null;
}

function linkUrls(page: unknown): string[] {
  const out: string[] = [];
  for (const block of blocksOf(page)) {
    if (block.type !== "links") continue;
    const items = block.items;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (item && typeof item === "object") {
        const url = (item as { url?: unknown }).url;
        if (typeof url === "string" && url) out.push(url);
      }
    }
  }
  return out;
}

function blockText(block: BlockRecord | undefined, field: string): string | null {
  if (!block) return null;
  const value = block[field];
  return typeof value === "string" ? value : null;
}

/**
 * Up to 3 one-line change items between two page docs, in compare order:
 * title, bio, links (count + first host), tip jar, then blocks
 * added/removed/changed by type. Returns [] when nothing it tracks
 * differs.
 */
export function diffPageDocs(basePage: unknown, newPage: unknown): string[] {
  const items: string[] = [];
  const baseBlocks = blocksOf(basePage);
  const newBlocks = blocksOf(newPage);
  const find = (blocks: BlockRecord[], type: string) =>
    blocks.find((b) => b.type === type);

  // Title — the first thing a visitor reads.
  const baseTitle = blockText(find(baseBlocks, "hero"), "title");
  const newTitle = blockText(find(newBlocks, "hero"), "title");
  if (baseTitle !== newTitle) {
    items.push(
      baseTitle == null || newTitle == null ? "Title changed" : "Title updated",
    );
  }

  // Bio.
  const baseBio = blockText(find(baseBlocks, "bio"), "text");
  const newBio = blockText(find(newBlocks, "bio"), "text");
  if (baseBio !== newBio) {
    items.push(baseBio == null || newBio == null ? "Bio changed" : "Bio updated");
  }

  // Links — count + first host, so the row says what actually moved.
  const baseLinks = linkUrls(basePage);
  const newLinks = linkUrls(newPage);
  const addedLinks = newLinks.filter((u) => !baseLinks.includes(u));
  const removedLinks = baseLinks.filter((u) => !newLinks.includes(u));
  if (addedLinks.length > 0) {
    const host = firstHost(addedLinks);
    items.push(
      addedLinks.length === 1 && host
        ? `Added link to ${host}`
        : `Added ${addedLinks.length} links`,
    );
  }
  if (removedLinks.length > 0) {
    items.push(
      removedLinks.length === 1
        ? "Removed 1 link"
        : `Removed ${removedLinks.length} links`,
    );
  }

  // Tip jar — presence or message.
  const baseTip = find(baseBlocks, "tipJar");
  const newTip = find(newBlocks, "tipJar");
  if (JSON.stringify(baseTip ?? null) !== JSON.stringify(newTip ?? null)) {
    items.push(
      baseTip == null || newTip == null ? "Tip jar changed" : "Tip jar updated",
    );
  }

  // Every other block type, by count then by content.
  const types = new Set<string>();
  for (const b of [...baseBlocks, ...newBlocks]) {
    if (typeof b.type === "string") types.add(b.type);
  }
  const orderedTypes = [
    ...BLOCK_ORDER.filter((t) => types.has(t)),
    ...[...types].filter((t) => !BLOCK_ORDER.includes(t)).sort(),
  ];
  for (const type of orderedTypes) {
    if (type === "hero" || type === "bio" || type === "links" || type === "tipJar") {
      continue;
    }
    const baseOfType = baseBlocks.filter((b) => b.type === type);
    const newOfType = newBlocks.filter((b) => b.type === type);
    if (newOfType.length > baseOfType.length) {
      items.push(`Added ${labelFor(type)}`);
    } else if (newOfType.length < baseOfType.length) {
      items.push(`Removed ${labelFor(type)}`);
    } else if (
      JSON.stringify(baseOfType) !== JSON.stringify(newOfType) &&
      baseOfType.length > 0
    ) {
      items.push(`${labelFor(type)} changed`);
    }
  }

  return items.slice(0, 3);
}

/**
 * One-line summary for a version. "Page updated" when either doc could
 * not be fetched (the honest fallback — never invent a change), "No
 * visible changes" when the docs are identical.
 */
export function summarizePageChange(
  basePage: unknown | null,
  newPage: unknown | null,
): string {
  if (basePage == null || newPage == null) return "Page updated";
  if (JSON.stringify(basePage) === JSON.stringify(newPage)) {
    return "No visible changes";
  }
  const items = diffPageDocs(basePage, newPage);
  return items.length > 0 ? items.join(" · ") : "Page updated";
}

/* ------------------------------------------------------------------ */
/* Receipt URLs                                                        */
/* ------------------------------------------------------------------ */

/** Mirror tx id "0.0.N@seconds.nanos" — the form the mirror stores. */
export const MIRROR_TX_ID_RE = /^(\d+)\.(\d+)\.(\d+)@(\d+)\.(\d+)$/;
/** Dashed tx id "0.0.N-seconds-nanos" — the form transaction_id takes
 *  (valid-start time, not consensus time) and the form HashScan and the
 *  mirror API want. This is the canonical stored form: resolveTxIds
 *  returns the mirror's transaction_id verbatim. */
export const DASHED_TX_ID_RE = /^(\d+)\.(\d+)\.(\d+)-(\d+)-(\d+)$/;

/**
 * Any tx-id form → dashed. Idempotent: an already-dashed id passes
 * through unchanged. The @ form converts (its seconds are the
 * consensus time; the dashed form carries the valid-start time —
 * the two differ, so never rebuild one from the other by hand).
 */
export function toDashedTxId(txId: string): string | null {
  const v = txId.trim();
  if (DASHED_TX_ID_RE.test(v)) return v;
  const m = MIRROR_TX_ID_RE.exec(v);
  return m ? `${m[1]}.${m[2]}.${m[3]}-${m[4]}-${m[5]}` : null;
}

/**
 * HashScan tx URL. Same format as the codebase's own hashscanTxUrl
 * (lib/prepared-tx.ts) — verified against the mirror node, not against
 * HashScan itself: this VM's egress returns HashScan's SPA shell with a
 * 404, so the link's render in a real browser is not curl-verifiable
 * from here.
 */
export function hashscanTxUrl(txId: string): string | null {
  const dashed = toDashedTxId(txId);
  return dashed ? `https://hashscan.io/mainnet/transaction/${dashed}` : null;
}

/** Mirror-node API URL for a transaction (the fallback receipt). */
export function mirrorTxUrl(txId: string): string | null {
  const dashed = toDashedTxId(txId);
  return dashed
    ? `https://mainnet.mirrornode.hedera.com/api/v1/transactions/${dashed}`
    : null;
}

/** Mirror-node API URL for a transaction hash (0x…). */
export function mirrorTxHashUrl(txHash: string): string | null {
  const hash = txHash.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  return `https://mainnet.mirrornode.hedera.com/api/v1/transactions/${hash}`;
}

export interface VersionReceipt {
  hashscanUrl: string | null;
  mirrorUrl: string | null;
}

/** Receipt links for a version — null for signed versions (their receipt
 *  is the message + signature, shown in the verify panel instead). */
export function versionReceipt(v: PageHistoryVersion): VersionReceipt | null {
  if (v.kind === "signed") return null;
  return {
    hashscanUrl: v.txId ? hashscanTxUrl(v.txId) : null,
    mirrorUrl:
      (v.txId ? mirrorTxUrl(v.txId) : null) ??
      (v.txHash ? mirrorTxHashUrl(v.txHash) : null),
  };
}

/**
 * A version as the history API serves it — receipt links attached so
 * the client never rebuilds a URL (one source of truth, server-side).
 */
export type HistoryVersionView = PageHistoryVersion & {
  receipt: VersionReceipt | null;
};

/** Attach the receipt links to one version (signed versions get null). */
export function withReceipt(v: PageHistoryVersion): HistoryVersionView {
  return { ...v, receipt: versionReceipt(v) };
}

/* ------------------------------------------------------------------ */
/* Version-param parsing (?v=<nonce|tx>)                               */
/* ------------------------------------------------------------------ */

export type VersionParam =
  | { type: "nonce"; nonce: number }
  | { type: "tx"; txId: string };

/**
 * Parse ?v= — a bare nonce for signed versions, a tx id for on-chain
 * ones. Accepts either tx-id form ("0.0.N-seconds-nanos" or
 * "0.0.N@seconds.nanos") and normalizes to the dashed form the stored
 * versions carry, so ?v= matches what the mirror recorded.
 */
export function parseVersionParam(raw: string | null): VersionParam | null {
  if (!raw) return null;
  const v = raw.trim();
  if (/^\d+$/.test(v)) return { type: "nonce", nonce: Number(v) };
  const dashed = toDashedTxId(v);
  if (dashed) return { type: "tx", txId: dashed };
  return null;
}

/** Find the version a parsed ?v= points at, or null. */
export function findVersion(
  versions: PageHistoryVersion[],
  param: VersionParam,
): PageHistoryVersion | null {
  if (param.type === "nonce") {
    return (
      versions.find((v) => v.kind === "signed" && v.nonce === param.nonce) ??
      null
    );
  }
  return (
    versions.find((v) => v.kind === "on-chain" && v.txId === param.txId) ??
    null
  );
}

/* ------------------------------------------------------------------ */
/* Small helper                                                        */
/* ------------------------------------------------------------------ */

/** Race a promise against a timeout — null on timeout, never throws. */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
