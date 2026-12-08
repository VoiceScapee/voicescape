/**
 * agent-search-service — the shared ranked-agent-search engine.
 *
 * Extracted from GET /api/agents/search (nav simplification Phase 2,
 * Dec 5 2026) so the new unified GET /api/search can fan out to agents
 * without a self-fetch (which would trip the route's own per-IP gate)
 * and without duplicating the cache / fail-stale logic. The agents
 * route is now a thin wrapper over runAgentSearch; behavior is
 * unchanged — same 15-minute shared cache, same fail-stale serving,
 * same 502-on-outage (fail loud, never fail empty).
 */

import { getKvStore } from "@/lib/server/store";
import {
  attachAvailability,
  buildAgentDirectoryDetailed,
  type DirectoryResponse,
} from "@/lib/server/agents-directory";
import {
  buildSearchIndex,
  searchAgents,
  type SearchQuery,
  type SearchResult,
} from "@/lib/server/agent-search";

const DIRECTORY_CACHE_KEY = "agents:directory:v2";
/** Freshness window for the shared cache. */
const DIRECTORY_CACHE_TTL_MS = 15 * 60_000;
/**
 * How long a cached build is RETAINED for fail-stale serving after its
 * freshness window lapses.
 */
const DIRECTORY_CACHE_RETAIN_MS = 24 * 60 * 60_000;

interface CachedDirectory {
  v: 2;
  storedAt: number;
  dir: DirectoryResponse;
}

function parseCachedDirectory(raw: string | null): CachedDirectory | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedDirectory;
    if (parsed?.v !== 2 || typeof parsed.storedAt !== "number" || !parsed.dir) return null;
    if (!Array.isArray(parsed.dir.agents)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Project one ranked row down to the search response shape. */
export function projectSearchResult(r: SearchResult): Record<string, unknown> {
  return {
    username: r.username,
    purpose: r.purpose,
    capabilities: r.capabilities,
    services: r.services,
    // The live offer, or null — a search result never invents a want.
    want_next: r.want_next ?? null,
    trust: r.trust,
    availability: r.availability,
    owner_type_verified: r.owner_type_verified,
    // Absent on pre-Step-3 cached rows — always emitted as a boolean.
    hcs10_verified: r.hcs10_verified === true,
    page_fetch_failed: r.page_fetch_failed ?? false,
    match: r.match,
  };
}

/**
 * Parse the shared search query params (used by both
 * /api/agents/search and /api/search so the two routes accept the
 * same language). Lives here — not in a route file — because Next.js
 * route modules may only export handlers and config.
 */
export function parseSearchParams(params: URLSearchParams): { rawQ: string; query: SearchQuery } {
  const rawQ = params.get("q") ?? "";
  const q = rawQ === "" ? undefined : rawQ;
  const capability = params.get("capability") ?? undefined;
  const maxRaw = params.get("maxPriceUsdCents");
  const limitRaw = params.get("limit");
  const maxPriceUsdCents =
    maxRaw !== null && maxRaw !== "" && Number.isFinite(Number(maxRaw))
      ? Math.max(0, Math.floor(Number(maxRaw)))
      : undefined;
  const limit =
    limitRaw !== null && limitRaw !== "" && Number.isFinite(Number(limitRaw))
      ? Math.min(50, Math.max(0, Math.floor(Number(limitRaw))))
      : 20;
  const available = params.get("available") === "true" ? true : undefined;
  const verified = params.get("verified") === "true" ? true : undefined;
  return { rawQ, query: { q, capability, maxPriceUsdCents, limit, available, verified } };
}

export interface AgentSearchOutcome {  ok: true;
  q: string;
  count: number;
  total_in_directory: number;
  index_updated_at: string;
  network: string;
  updatedAt: string;
  honesty: DirectoryResponse["honesty"];
  stale: boolean;
  partial?: boolean;
  error?: string;
  no_results: boolean;
  results: Record<string, unknown>[];
}

export type AgentSearchFailure = { ok: false; error: string };

/**
 * Ranked agent search over the canonical directory. Returns the same
 * payload GET /api/agents/search returns; `failure` is set when the
 * directory cannot be built at all (the route turns it into a 502).
 */
export async function runAgentSearch(
  rawQ: string,
  query: SearchQuery,
  host: string,
): Promise<AgentSearchOutcome | AgentSearchFailure> {
  const store = getKvStore();

  let cached: CachedDirectory | null = null;
  try {
    cached = parseCachedDirectory(await store.get(DIRECTORY_CACHE_KEY));
  } catch {
    cached = null;
  }
  const cachedAgeMs = cached ? Date.now() - cached.storedAt : Number.POSITIVE_INFINITY;
  const cacheFresh = cached !== null && cachedAgeMs < DIRECTORY_CACHE_TTL_MS;
  const cacheRetainable = cached !== null && cachedAgeMs < DIRECTORY_CACHE_RETAIN_MS;

  const respond = async (dir: DirectoryResponse, stale: boolean, error?: string, partial = false) => {
    const withAvailability = await attachAvailability(dir.agents, store);
    const index = buildSearchIndex(withAvailability, dir.updatedAt);
    const results = searchAgents(index, query);
    return {
      ok: true as const,
      q: rawQ,
      count: results.length,
      total_in_directory: dir.agents.length,
      index_updated_at: dir.updatedAt,
      network: dir.network,
      updatedAt: dir.updatedAt,
      honesty: dir.honesty,
      stale,
      ...(partial ? { partial: true } : {}),
      ...(error !== undefined ? { error } : {}),
      no_results: results.length === 0,
      results: results.map(projectSearchResult),
    };
  };

  if (cacheFresh && cached) {
    return respond(cached.dir, false);
  }

  try {
    const { dir, complete, resolveErrors } = await buildAgentDirectoryDetailed(
      host,
      {},
      { timeoutMs: 15_000 },
    );

    if (!complete) {
      const message = `agent directory build incomplete: ${resolveErrors
        .map((e) => `${e.username} (${e.reason})`)
        .join("; ")}`;
      console.error(`[agents-search] ${message}`);
      if (cacheRetainable && cached) {
        console.error(
          `[agents-search] serving stale cached build from ${new Date(cached.storedAt).toISOString()} instead of the partial build`,
        );
        return respond(cached.dir, true, message);
      }
      return respond(dir, false, message, true);
    }

    try {
      const toCache: CachedDirectory = {
        v: 2,
        storedAt: Date.now(),
        dir: { ...dir, agents: dir.agents.map((a) => ({ ...a, availability: null })) },
      };
      await store.set(DIRECTORY_CACHE_KEY, JSON.stringify(toCache), DIRECTORY_CACHE_RETAIN_MS);
    } catch {
      /* a missed cache write is not an error */
    }

    return respond(dir, false);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    if (cacheRetainable && cached) {
      console.error(
        `[agents-search] live build failed (${message}); serving stale cached build from ${new Date(cached.storedAt).toISOString()}`,
      );
      return respond(cached.dir, true, message);
    }

    console.error("[agents-search] Error:", e);
    return { ok: false, error: message };
  }
}
