/**
 * The on-chain leg of blockpage version history: recover registerPage /
 * updatePage transactions for one username from the mirror-node
 * contract-results feed, resolve each one's transaction id, and label
 * every version with its consensus time and summary.
 *
 * Same sources as the directory scan (lib/server/agents-directory.ts)
 * and the holiday registration index — the mirror-node contract-results
 * feed, `error_message: null` = the call succeeded, tx ids resolved via
 * /transactions?timestamp=eq:… with the entity_id guard. This module is
 * deliberately standalone (it does not import the directory module) so
 * the history route stays light; the decoders below are twins of the
 * directory's, kept in sync by the tests.
 *
 * Verified live Dec 6, 2026: the Registry's contract-results feed
 * returns `from` (the caller, as a long-zero EVM address) and the
 * registerPage selector 0xc02fdb27 decodes to (username, ipfsHash); a
 * bare `timestamp=` query does NOT exact-match — `timestamp=eq:<ts>` is
 * required. The mirror node is the only source here; no RPC, no keys.
 */

import { ethers } from "ethers";
import { REGISTRY_ABI } from "../tx";
import { getActiveChain } from "../chains";
import { registryAddressToMirrorId } from "../contracts";
import { fetchPageJsonFromIpfs } from "./ipfs-fetch";
import {
  PAGE_HISTORY_CHAIN_TTL_MS,
  isOnChainHistoryVersion,
  pageHistoryChainKey,
  summarizePageChange,
  type OnChainHistoryVersion,
} from "./page-history";
import type { KvStore } from "./store";

const REGISTRY_IFACE = new ethers.Interface(REGISTRY_ABI);

/* ------------------------------------------------------------------ */
/* Calldata decoders                                                   */
/* ------------------------------------------------------------------ */

/**
 * Decode a registerPage call: (username, ipfsHash, ownerType, operator,
 * purpose). Null for anything else — including contract CREATEs, whose
 * function_parameters is deployment bytecode (parseTransaction returns
 * null there, it does not throw).
 */
export function decodeRegisterCalldata(calldata: string): {
  username: string;
  ipfsHash: string;
} | null {
  try {
    const parsed = REGISTRY_IFACE.parseTransaction({ data: calldata });
    if (parsed?.name !== "registerPage") return null;
    const [username, ipfsHash] = parsed.args as unknown as [string, string];
    return typeof username === "string" && typeof ipfsHash === "string"
      ? { username, ipfsHash }
      : null;
  } catch {
    return null;
  }
}

/** Decode an updatePage call: (username, ipfsHash). Null otherwise. */
export function decodeUpdateCalldata(calldata: string): {
  username: string;
  ipfsHash: string;
} | null {
  try {
    const parsed = REGISTRY_IFACE.parseTransaction({ data: calldata });
    if (parsed?.name !== "updatePage") return null;
    const [username, ipfsHash] = parsed.args as unknown as [string, string];
    return typeof username === "string" && typeof ipfsHash === "string"
      ? { username, ipfsHash }
      : null;
  } catch {
    return null;
  }
}

/**
 * A Hedera long-zero EVM address (0x0000… + 8-byte account number) →
 * "0.0.N". Returns null for real EVM addresses and the zero address —
 * those are not Hedera accounts and must never be displayed as one.
 */
export function evmAddressToAccountId(address: string): string | null {
  const m = /^0x0{24}([0-9a-fA-F]{1,16})$/.exec(address.trim());
  if (!m) return null;
  try {
    const num = BigInt(`0x${m[1]}`);
    if (num === 0n) return null;
    return `0.0.${num.toString()}`;
  } catch {
    return null;
  }
}

/** Registry address (0.0.N or EVM) → the contract id the mirror wants.
 *  The Registry's real EVM address is not long-zero, so it maps via the
 *  known-address table in lib/contracts — never by arithmetic. */
export function mirrorContractId(registryAddress: string): string {
  const trimmed = registryAddress.trim();
  if (/^\d+\.\d+\.\d+$/.test(trimmed)) return trimmed;
  const known = registryAddressToMirrorId(trimmed);
  if (known !== trimmed) return known;
  return evmAddressToAccountId(trimmed) ?? trimmed;
}

/* ------------------------------------------------------------------ */
/* Bounded fetch                                                       */
/* ------------------------------------------------------------------ */

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Scan the contract-results feed                                      */
/* ------------------------------------------------------------------ */

export interface ChainScanRecord {
  /** Mirror timestamp "seconds.nanos" (the tx's consensus time). */
  timestamp: string;
  cid: string;
  functionName: "registerPage" | "updatePage";
  /** Caller as the mirror reports it (long-zero EVM address). */
  from: string;
  /** Mirror tx hash (0x…) — fallback receipt. */
  txHash: string;
}

export interface ChainScanOptions {
  /** Max feed pages (100 results each). Default 10 — a page with more
   *  than 1,000 registry calls is not a page, it is an attack. */
  maxPages?: number;
  /** Total scan budget. Default 10,000 ms — the route's bound. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ChainScanResult {
  /** Oldest first (the feed is read asc). */
  records: ChainScanRecord[];
  /** False when the page cap, the deadline, or a fetch error stopped
   *  the walk early — the chain is partial, not complete. */
  complete: boolean;
}

/**
 * Walk /contracts/{registry}/results?order=asc for one username.
 * Reverted calls never landed (error_message != null) and are skipped;
 * so are other usernames' calls and the contract CREATE. Throws only
 * when the chain is not hedera-mainnet — a mirror failure returns a
 * partial result instead, so one bad page never hides the whole list.
 */
export async function scanPageChain(
  registryAddress: string,
  username: string,
  opts: ChainScanOptions = {},
): Promise<ChainScanResult> {
  const chain = getActiveChain();
  if (chain.key !== "hedera-mainnet") {
    throw new Error("page history: the on-chain chain is mainnet-only");
  }
  const mirrorBase = chain.mirrorNodeUrl.replace(/\/$/, "");
  const contractId = mirrorContractId(registryAddress);
  const want = username.toLowerCase();
  const maxPages = opts.maxPages ?? 10;
  const deadline = Date.now() + (opts.timeoutMs ?? 10_000);
  const fetchImpl = opts.fetchImpl ?? fetch;

  const records: ChainScanRecord[] = [];
  let url: string | null =
    `${mirrorBase}/api/v1/contracts/${contractId}/results?order=asc&limit=100`;
  let complete = false;
  for (let page = 0; page < maxPages && url; page++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let res: Response;
    try {
      res = await fetchWithTimeout(url, remaining, fetchImpl);
    } catch {
      break;
    }
    if (!res.ok) break;
    let data: {
      results?: Record<string, unknown>[];
      links?: { next?: string | null };
    };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      break;
    }
    for (const r of data.results ?? []) {
      if (r.error_message != null) continue;
      const params = typeof r.function_parameters === "string" ? r.function_parameters : "";
      const register = decodeRegisterCalldata(params);
      const update = register ? null : decodeUpdateCalldata(params);
      const decoded = register ?? update;
      if (!decoded || decoded.username.toLowerCase() !== want) continue;
      records.push({
        timestamp: String(r.timestamp ?? ""),
        cid: decoded.ipfsHash,
        functionName: register ? "registerPage" : "updatePage",
        from: typeof r.from === "string" ? r.from : "",
        txHash: typeof r.hash === "string" ? r.hash : "",
      });
    }
    const next = data.links?.next;
    url = next ? new URL(next, `${mirrorBase}/`).toString() : null;
    if (!url) complete = true;
  }
  return { records, complete };
}

/* ------------------------------------------------------------------ */
/* Resolve transaction ids                                            */
/* ------------------------------------------------------------------ */

/**
 * One mirror lookup per record timestamp:
 * GET /transactions?timestamp=eq:<ts> — the `eq:` is load-bearing; a
 * bare timestamp is treated as an upper bound and returns the WRONG
 * transaction (verified live Dec 6). The record is the one whose
 * entity_id is the Registry contract and whose result is SUCCESS.
 * Failures resolve to null — the version still lists, with the tx hash
 * as its receipt fallback.
 */
export async function resolveTxIds(
  registryAddress: string,
  timestamps: string[],
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Map<string, string | null>> {
  const chain = getActiveChain();
  const mirrorBase = chain.mirrorNodeUrl.replace(/\/$/, "");
  const contractId = mirrorContractId(registryAddress);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const out = new Map<string, string | null>();

  const batchSize = 8;
  for (let i = 0; i < timestamps.length; i += batchSize) {
    const batch = timestamps.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (ts) => {
        try {
          const res = await fetchWithTimeout(
            `${mirrorBase}/api/v1/transactions?timestamp=eq:${encodeURIComponent(ts)}&limit=10`,
            timeoutMs,
            fetchImpl,
          );
          if (!res.ok) return null;
          const data = (await res.json()) as {
            transactions?: Record<string, unknown>[];
          };
          const match = (data.transactions ?? []).find(
            (t) => t.entity_id === contractId && t.result === "SUCCESS",
          );
          return typeof match?.transaction_id === "string"
            ? match.transaction_id
            : null;
        } catch {
          return null;
        }
      }),
    );
    batch.forEach((ts, idx) => out.set(ts, results[idx]));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Build the on-chain version list                                     */
/* ------------------------------------------------------------------ */

export interface ChainBuildDeps {
  fetchImpl?: typeof fetch;
  /** Page-JSON reader for change summaries. Defaults to the KV-cached
   *  multi-gateway fetcher; tests inject a stub. */
  fetchDoc?: (cid: string) => Promise<unknown | null>;
  /** Total build budget (scan + tx ids + summaries). Default 10 s. */
  timeoutMs?: number;
}

async function defaultFetchDoc(cid: string): Promise<unknown | null> {
  try {
    const { data } = await fetchPageJsonFromIpfs(cid, { timeoutMs: 5_000 });
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * Scan + resolve + summarise one page's on-chain chain, oldest first.
 * Summaries are best-effort: a CID that cannot be fetched gets the
 * honest fallback ("Page updated", "Original page" on the root) rather
 * than blocking the list. The whole build is bounded by timeoutMs —
 * callers serve signed-only history when it throws.
 */
export async function buildPageChain(
  registryAddress: string,
  username: string,
  deps: ChainBuildDeps = {},
): Promise<{ versions: OnChainHistoryVersion[]; complete: boolean }> {
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const fetchDoc = deps.fetchDoc ?? defaultFetchDoc;
  const { records, complete } = await scanPageChain(registryAddress, username, {
    timeoutMs,
    fetchImpl: deps.fetchImpl,
  });
  const txIds = await resolveTxIds(
    registryAddress,
    records.map((r) => r.timestamp),
    { timeoutMs: 5_000, fetchImpl: deps.fetchImpl },
  );

  // Fetch each distinct CID once; the KV cache makes repeat reads cheap.
  const docs = new Map<string, unknown | null>();
  for (const record of records) {
    if (!docs.has(record.cid)) {
      docs.set(record.cid, await fetchDoc(record.cid));
    }
  }

  const versions: OnChainHistoryVersion[] = records.map((record, i) => {
    const prevCid = i > 0 ? records[i - 1].cid : null;
    const isOriginal = record.functionName === "registerPage" && i === 0;
    const summary = isOriginal
      ? "Original page"
      : summarizePageChange(
          prevCid != null ? (docs.get(prevCid) ?? null) : null,
          docs.get(record.cid) ?? null,
        );
    return {
      kind: "on-chain",
      txId: txIds.get(record.timestamp) ?? null,
      txHash: record.txHash || null,
      cid: record.cid,
      prevCid,
      signerAccountId:
        evmAddressToAccountId(record.from) ?? (record.from || "unknown"),
      consensusAtMs: Math.round(Number(record.timestamp) * 1000),
      summary,
      isOriginal,
    };
  });
  return { versions, complete };
}

/* ------------------------------------------------------------------ */
/* Cache (1 h per page)                                                */
/* ------------------------------------------------------------------ */

export interface CachedChain {
  versions: OnChainHistoryVersion[];
  complete: boolean;
  cachedAtMs: number;
}

export async function readCachedChain(
  store: KvStore,
  username: string,
): Promise<CachedChain | null> {
  try {
    const raw = await store.get(pageHistoryChainKey(username));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedChain>;
    if (!Array.isArray(parsed.versions) || typeof parsed.cachedAtMs !== "number") {
      return null;
    }
    return {
      versions: parsed.versions.filter(isOnChainHistoryVersion),
      complete: parsed.complete === true,
      cachedAtMs: parsed.cachedAtMs,
    };
  } catch {
    return null;
  }
}

/** Write the chain cache. Only complete scans are cached — a partial
 *  scan is served once and re-scanned next time, never frozen in. */
export async function writeCachedChain(
  store: KvStore,
  username: string,
  versions: OnChainHistoryVersion[],
  complete: boolean,
): Promise<void> {
  if (!complete) return;
  try {
    await store.set(
      pageHistoryChainKey(username),
      JSON.stringify({ versions, complete, cachedAtMs: Date.now() }),
      PAGE_HISTORY_CHAIN_TTL_MS,
    );
  } catch {
    // Cache write failure is not a history failure.
  }
}
