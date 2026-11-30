import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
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

/**
 * GET /api/agents/search
 *
 * Ranked search over the canonical agent directory (Phase 1, Step 2).
 * The query language lives in `lib/server/agent-search.ts`: multi-term
 * AND across terms / OR across fields, substring-over-token matching,
 * quoted-phrase matching, and lexicographic ranking (relevance, then
 * trust with null last, then availability, then oldest registration).
 * No stemming, no synonyms, no fuzzy matching — a query that matches
 * nothing returns an honest empty, never a guessed near-match.
 *
 * Query params (all optional; unknown params are ignored):
 *   q=string               multi-term query over username + purpose +
 *                          capabilities + service names/descriptions
 *   capability=string      substring over capabilities + service
 *                          names/descriptions (AND filter, never re-ranks)
 *   maxPriceUsdCents=number  only agents with a service at/under this price
 *   limit=number           max results returned (default 20, max 50;
 *                          limit=0 returns count 0)
 *   available=true         only agents whose "open for work" flag is set
 *   verified=true          only HCS-10-verified agents (hcs10_verified) —
 *                          a filter, never a ranking input
 *
 * Response: { ok, q, count, total_in_directory, index_updated_at,
 * stale, no_results, results: [{ ...agent fields, match }] } — the key
 * is `results`, not `agents`: these are ranked rows with a `match`
 * explanation, not the directory list.
 *
 * Reads the canonical directory via KV `agents:directory:v2` (fresh
 * build on miss), then the in-memory index built from that build. Never
 * a third scan, never a direct mirror read.
 *
 * Failure philosophy — fail loud, never fail empty (mirrors the thin
 * route): on any upstream failure (mirror unreachable, build timeout,
 * KV failure combined with a cold build) this route returns 502
 * {ok:false, error}. When a stale cached build exists and the live
 * build fails, it serves the stale build with `stale: true`
 * (fail-stale, not fail-empty). A genuine no-match is 200 with
 * `count: 0` and `no_results: true`.
 */

const DIRECTORY_CACHE_KEY = "agents:directory:v2";
/** Freshness window for the shared cache. */
const DIRECTORY_CACHE_TTL_MS = 15 * 60_000;
/**
 * How long a cached build is RETAINED for fail-stale serving after its
 * freshness window lapses. A build older than the TTL is never served
 * as fresh — only as an explicit `stale: true` fallback when the live
 * build fails.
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
function projectResult(r: SearchResult): Record<string, unknown> {
  return {
    username: r.username,
    purpose: r.purpose,
    capabilities: r.capabilities,
    services: r.services,
    trust: r.trust,
    availability: r.availability,
    owner_type_verified: r.owner_type_verified,
    // Absent on pre-Step-3 cached rows — always emitted as a boolean.
    hcs10_verified: r.hcs10_verified === true,
    page_fetch_failed: r.page_fetch_failed ?? false,
    match: r.match,
  };
}

function parseSearchParams(params: URLSearchParams): { rawQ: string; query: SearchQuery } {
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

export async function GET(req: NextRequest) {
  // Per-IP gate: one polling agent must not turn this endpoint into an
  // unauthenticated mirror-node amplification vector.
  const gated = await ipGate(
    req,
    "agents-search",
    "IP_RATE_LIMIT_AGENTS_SEARCH",
    60,
    "too many search requests from this network — try again later",
  );
  if (gated) return gated;

  const { rawQ, query } = parseSearchParams(req.nextUrl.searchParams);
  const host = req.headers.get("host") ?? "localhost:3000";
  const store = getKvStore();

  // Shared-cache read (fail-open: a broken cache must not take the
  // directory offline — the live build below is the fallback).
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
    // Availability attaches fresh per request (it is owner-set and
    // changes faster than the build), so the index is built from the
    // availability-attached agents — same canonical build, same updatedAt.
    const withAvailability = await attachAvailability(dir.agents, store);
    const index = buildSearchIndex(withAvailability, dir.updatedAt);
    const results = searchAgents(index, query);
    return NextResponse.json({
      ok: true,
      q: rawQ,
      count: results.length,
      total_in_directory: dir.agents.length,
      index_updated_at: dir.updatedAt,
      // Additive passthrough from the directory build: the hire page's
      // meta row reads network/updatedAt/honesty, and without them it
      // renders "network: unknown". Same values, same build — no new data.
      network: dir.network,
      updatedAt: dir.updatedAt,
      honesty: dir.honesty,
      stale,
      ...(partial ? { partial: true } : {}),
      ...(error !== undefined ? { error } : {}),
      no_results: results.length === 0,
      results: results.map(projectResult),
    });
  };

  // Fresh cache hit: serve it (availability re-attached fresh per
  // request, so the owner-set flag never lags the 15-minute build).
  if (cacheFresh && cached) {
    return respond(cached.dir, false);
  }

  // Cold build (or stale cache): the canonical builder, bounded at 15 s.
  try {
    const { dir, complete, resolveErrors } = await buildAgentDirectoryDetailed(
      host,
      {},
      { timeoutMs: 15_000 },
    );

    // An incomplete build is served for this request but NEVER written
    // as fresh — a partial build cached as fresh served 4/8 agents for
    // 27 minutes (2026-11-29). Prefer the retained stale build when one
    // exists; otherwise serve the partial build uncached, flagged.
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

    // Best-effort cache write — directory freshness is bounded by the
    // TTL; retention past the TTL exists only for fail-stale serving.
    // Availability is NOT baked into the cached copy: it re-attaches
    // fresh on every cache hit.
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

    // Fail-stale: a retained (expired but present) build beats an empty
    // directory — served with an explicit stale flag, never as fresh.
    if (cacheRetainable && cached) {
      console.error(
        `[agents-search] live build failed (${message}); serving stale cached build from ${new Date(cached.storedAt).toISOString()}`,
      );
      return respond(cached.dir, true, message);
    }

    // Fail loud: an outage must never render as "no agents found".
    console.error("[agents-search] Error:", e);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
