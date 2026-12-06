import { getKvStore, type KvStore } from "@/lib/server/store";
import { getRegistryMirrorId } from "@/lib/contracts";
import {
  buildPageChain,
  readCachedChain,
  writeCachedChain,
} from "@/lib/server/page-history-chain";
import {
  PAGE_HISTORY_CHAIN_TTL_MS,
  PAGE_HISTORY_PAGE_SIZE,
  findVersion,
  mergeHistoryVersions,
  pageHistoryKey,
  paginateHistoryVersions,
  parseSignedHistory,
  parseVersionParam,
  signedPastMissing,
  withReceipt,
  type HistoryVersionView,
  type OnChainHistoryVersion,
} from "@/lib/server/page-history";

/**
 * The history service behind GET /api/pages/:username/history.
 *
 * Lives here — not in the route file — because Next.js route files may
 * only export route handlers and config; an exported service function
 * fails the production build's route-type check.
 *
 * Two reads on the hot path: the signed history key and the cached
 * on-chain chain (1 h per page). The mirror node is never touched on
 * a cache hit. On a cache miss the chain is built inline, bounded at
 * 10 s; on failure the service fails open to signed-only history. A
 * stale cache is served as-is with a best-effort background refresh.
 * No auth, no session: every version is public verification data
 * (signatures and transaction ids the owner already published).
 */

export interface PageHistoryQuery {
  cursor?: string | null;
  limit?: number;
  version?: string | null;
}

export interface PageHistoryList {
  username: string;
  total: number;
  /** Versions with receipt links attached (server-side, one source of truth). */
  versions: HistoryVersionView[];
  nextCursor: string | null;
  /** True when on-chain versions predate the signed list — the signed
   *  past is missing (signed history starts at deploy). */
  signedPastMissing: boolean;
  /** False when the on-chain chain could not be loaded — the list is
   *  signed-only this time, not empty. */
  chainAvailable: boolean;
}

export type PageHistoryServiceResult =
  | { kind: "list"; list: PageHistoryList }
  | { kind: "version"; version: HistoryVersionView }
  | { kind: "not-found" };

export interface PageHistoryServiceDeps {
  store?: KvStore;
  /** Null skips the on-chain leg entirely (signed-only history). */
  registryAddress?: string | null;
  buildChain?: (
    registryAddress: string,
    username: string,
  ) => Promise<{ versions: OnChainHistoryVersion[]; complete: boolean }>;
  nowMs?: () => number;
}

async function refreshChain(
  store: KvStore,
  registryAddress: string,
  username: string,
  buildChain: PageHistoryServiceDeps["buildChain"],
): Promise<void> {
  const built = await (buildChain ?? buildPageChain)(registryAddress, username);
  if (built.complete) {
    await writeCachedChain(store, username, built.versions, true);
  }
}

/**
 * Load the on-chain chain for a page: fresh cache wins, a stale cache
 * is served with a background refresh, a missing cache is built inline
 * (bounded at 10 s by buildPageChain's default). Any failure fails
 * open to an empty chain — the list is signed-only, never an error.
 */
async function loadChain(
  store: KvStore,
  registryAddress: string | null | undefined,
  username: string,
  deps: PageHistoryServiceDeps,
  nowMs: number,
): Promise<{ versions: OnChainHistoryVersion[]; available: boolean }> {
  let cached = null;
  try {
    cached = await readCachedChain(store, username);
  } catch {
    cached = null;
  }
  if (cached) {
    if (nowMs - cached.cachedAtMs < PAGE_HISTORY_CHAIN_TTL_MS) {
      return { versions: cached.versions, available: true };
    }
    // Stale: serve it now, refresh in the background (best-effort —
    // a refresh that never lands just means the next load retries).
    if (registryAddress) {
      void refreshChain(store, registryAddress, username, deps.buildChain).catch(() => {});
    }
    return { versions: cached.versions, available: true };
  }
  if (!registryAddress) return { versions: [], available: false };
  try {
    const built = await (deps.buildChain ?? buildPageChain)(registryAddress, username);
    if (!built.complete) return { versions: [], available: false };
    await writeCachedChain(store, username, built.versions, true);
    return { versions: built.versions, available: true };
  } catch {
    return { versions: [], available: false };
  }
}

export async function getPageHistory(
  username: string,
  query: PageHistoryQuery,
  deps: PageHistoryServiceDeps = {},
): Promise<PageHistoryServiceResult> {
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  // null is an explicit "skip the on-chain leg" (signed-only) — it must
  // NOT fall through to the default registry address (?? would).
  // The default is the mirror id form ("0.0.N"), not the EVM form
  // getRegistryAddress returns — the chain module maps the EVM form
  // too, but a mirror read path should ask for the mirror id.
  const registryAddress =
    deps.registryAddress === undefined
      ? getRegistryMirrorId()
      : deps.registryAddress;

  let signed: Awaited<ReturnType<typeof parseSignedHistory>> = [];
  try {
    signed = parseSignedHistory(await store.get(pageHistoryKey(username)), nowMs);
  } catch {
    signed = [];
  }
  const { versions: onChain, available: chainAvailable } = await loadChain(
    store,
    registryAddress,
    username,
    deps,
    nowMs,
  );
  const merged = mergeHistoryVersions(signed, onChain);

  if (query.version != null) {
    const param = parseVersionParam(query.version);
    if (!param) return { kind: "not-found" };
    const version = findVersion(merged, param);
    if (!version) return { kind: "not-found" };
    return { kind: "version", version: withReceipt(version) };
  }

  const { page, nextCursor } = paginateHistoryVersions(
    merged,
    query.cursor ?? null,
    query.limit ?? PAGE_HISTORY_PAGE_SIZE,
  );
  return {
    kind: "list",
    list: {
      username,
      total: merged.length,
      versions: page.map(withReceipt),
      nextCursor,
      signedPastMissing: signedPastMissing(signed, onChain),
      chainAvailable,
    },
  };
}
