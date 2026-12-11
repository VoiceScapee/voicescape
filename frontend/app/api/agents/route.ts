import { NextRequest, NextResponse } from "next/server";
import { getKvStore } from "@/lib/server/store";
import {
  applyFilters,
  attachAvailability,
  buildAgentDirectoryDetailed,
  type DirectoryResponse,
} from "@/lib/server/agents-directory";
import { buildSearchIndex, searchAgents } from "@/lib/server/agent-search";
import { publicCacheControl } from "@/lib/server/public-cache";

/**
 * GET /api/agents — the machine-readable Voicescape agent directory
 * ("Yellow Pages", v1).
 *
 * Query params (all optional):
 *   q=string               canonical free-text query: multi-term AND,
 *                          OR across fields (username, purpose,
 *                          capabilities, service names/descriptions) —
 *                          the same predicate the search index uses
 *                          (lib/server/agent-search). NOT a capability
 *                          alias anymore (Phase 1 Step 2, scope §3 Step 8).
 *   capability=string        substring match on capability tags + service names
 *   maxPriceUsdCents=number  only agents with a service at or under this price
 *   limit=number             max agents returned
 *   available=true           only agents whose "open for work" flag is set
 *                            (owner-set via POST /api/agents/[agent]/availability;
 *                            unset/expired flags are excluded, never stale)
 *
 * `q` and `capability` compose as AND (the directory's behavior). When
 * `q` is present the non-`q` filters still apply in the builder and the
 * ranked index results are returned (the `match` explanation is stripped
 * here — this response shape is unchanged except for the `q` semantics).
 * When `q` is absent the path below is exactly the pre-Step-2 behavior.
 *
 * Response: { v, network, registry, updatedAt, count, agents[], honesty }.
 * Every agent entry is backed by a real on-chain AGENT registration
 * (ownerType=1). Operator disclosure is optional — undisclosed operators
 * surface as null. See lib/server/agents-directory.ts
 * for the honesty notes — reputation is community votes, NOT
 * proof-of-payment; endpoints are self-reported.
 *
 * Caching (directory-build-timeout fix, 2026-11-29): this route used to
 * have NO shared cache — only the 5-minute in-process cache — so every
 * cold serverless instance paid a full build, and a cold first load
 * timed out at the 15 s budget (measured: a cold build takes ~29 s,
 * mostly IPFS + trust). It now reads the same shared KV build
 * (`agents:directory:v2`, 15 min fresh, 24 h fail-stale) as
 * GET /api/agents/directory and GET /api/agents/search, so a cold
 * instance serves the warm build instead of building cold. The build
 * itself runs with NO filters (the cached copy is the unfiltered
 * build); filters and the `q` index apply per request, on top.
 * Availability re-attaches fresh per request, so the owner-set flag
 * never lags the cache.
 *
 * ?fresh=1 (2026-12-09, desk): skip the shared KV cache read and the
 * in-process build cache, never fail-stale to a retained build, and
 * answer no-store. A complete fresh build is still written into the
 * shared cache, so the next plain read benefits.
 *
 * Failure philosophy — fail loud, never fail empty: on any upstream
 * failure (mirror unreachable, build timeout, KV failure combined with
 * a cold build) this route returns 502 {ok:false, error, agents:[]}.
 * When a stale cached build exists and the live build fails, it serves
 * the stale build with `stale: true` (fail-stale, not fail-empty).
 * When a fresh build resolves only SOME agents (a transient resolve
 * failure), that partial build is served with `partial: true` but never
 * written as fresh — and the retained stale build is preferred when one
 * exists, so a partial build can never masquerade as the directory.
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

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = params.get("q")?.trim() || undefined;
  const capability = params.get("capability") ?? undefined;
  const maxRaw = params.get("maxPriceUsdCents");
  const limitRaw = params.get("limit");
  const maxPriceUsdCents =
    maxRaw !== null && maxRaw !== "" && Number.isFinite(Number(maxRaw))
      ? Math.max(0, Math.floor(Number(maxRaw)))
      : undefined;
  const limit =
    limitRaw !== null && limitRaw !== "" && Number.isFinite(Number(limitRaw))
      ? Math.max(0, Math.floor(Number(limitRaw)))
      : undefined;
  const available = params.get("available") === "true" ? true : undefined;
  /**
   * ?fresh=1 — force a live build: skip the shared KV cache read, skip
   * the in-process build cache, never fail-stale to a retained build,
   * and answer no-store (a fresh answer must not itself be cached for
   * the next fresh caller). A complete fresh build is still written
   * into the shared cache, so the next plain read benefits. The desk's
   * GET endpoint passes this through on its self-fetch (2026-12-09).
   */
  const fresh = params.get("fresh") === "1";

  const host = req.headers.get("host") ?? "localhost:3000";
  const store = getKvStore();

  // Shared-cache read (fail-open: a broken cache must not take the
  // directory offline — the live build below is the fallback). A fresh
  // read skips this entirely: `cached` stays null, so cacheFresh and
  // cacheRetainable are both false and no stale build can be served.
  let cached: CachedDirectory | null = null;
  if (!fresh) {
    try {
      cached = parseCachedDirectory(await store.get(DIRECTORY_CACHE_KEY));
    } catch {
      cached = null;
    }
  }
  const cachedAgeMs = cached ? Date.now() - cached.storedAt : Number.POSITIVE_INFINITY;
  const cacheFresh = cached !== null && cachedAgeMs < DIRECTORY_CACHE_TTL_MS;
  const cacheRetainable = cached !== null && cachedAgeMs < DIRECTORY_CACHE_RETAIN_MS;

  // Apply the request's filters (and the `q` index) to a build whose
  // agents already carry fresh availability. `dir` is the UNFILTERED
  // build; `extra` carries stale/partial flags when serving one.
  const respondFromDir = (dir: DirectoryResponse, extra: Record<string, unknown> = {}) => {
    // A fresh answer is never edge-cached: the next fresh caller must
    // get its own live build, not this one. Plain reads get a 30s CDN
    // window (Dec 11 2026 cost diet; was max-age=60).
    const cacheControl = fresh
      ? "no-cache, no-store, must-revalidate"
      : publicCacheControl(30, 120);
    if (!q) {
      const filtered = applyFilters(dir.agents, { capability, maxPriceUsdCents, limit, available });
      return NextResponse.json(
        { ...dir, agents: filtered, count: filtered.length, ...extra },
        { headers: { "cache-control": cacheControl } },
      );
    }
    // q present: the canonical index predicate (multi-term AND, OR across
    // fields). The non-q filters still apply, so q ANDs with
    // capability/price/availability; limit applies to ranked results
    // (no limit supplied → the index default, 20, per scope §3 Step 3).
    const filteredForIndex = applyFilters(dir.agents, { capability, maxPriceUsdCents, available });
    const index = buildSearchIndex(filteredForIndex, dir.updatedAt);
    const results = searchAgents(index, { q, limit });
    // The rich response shape is unchanged except for the q semantics:
    // strip the index's additive `match` explanation here (the search API
    // and MCP carry it; this route does not).
    const agents = results.map(({ match: _match, ...agent }) => agent);
    return NextResponse.json(
      { ...dir, count: agents.length, agents, ...extra },
      { headers: { "cache-control": cacheControl } },
    );
  };

  // Serve a cached build (fresh or retained stale) with availability
  // re-attached fresh per request, so the owner-set flag never lags.
  const serveCached = async (entry: CachedDirectory, extra: Record<string, unknown>) => {
    const agents = await attachAvailability(entry.dir.agents, store);
    return respondFromDir({ ...entry.dir, agents }, extra);
  };

  // Fresh cache hit: serve it.
  if (cacheFresh && cached) {
    return serveCached(cached, {});
  }

  // Cold build (or stale cache): the canonical builder, bounded at 15 s.
  // Built with NO filters — the cached copy is the unfiltered build and
  // the request's filters apply per request, on top (see respondFromDir).
  try {
    const { dir, complete, resolveErrors } = await buildAgentDirectoryDetailed(
      host,
      {},
      { timeoutMs: 15_000, fresh },
    );

    // An incomplete build is served for this request but NEVER written
    // as fresh — a partial build cached as fresh served 4/8 agents for
    // 27 minutes (2026-11-29). Prefer the retained stale build when one
    // exists; otherwise serve the partial build uncached, flagged.
    if (!complete) {
      const message = `agent directory build incomplete: ${resolveErrors
        .map((e) => `${e.username} (${e.reason})`)
        .join("; ")}`;
      console.error(`[agents] ${message}`);
      if (cacheRetainable && cached) {
        console.error(
          `[agents] serving stale cached build from ${new Date(cached.storedAt).toISOString()} instead of the partial build`,
        );
        return serveCached(cached, { stale: true, error: message });
      }
      return respondFromDir(dir, { partial: true, error: message });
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

    return respondFromDir(dir);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    // Fail-stale: a retained (expired but present) build beats an empty
    // directory — served with an explicit stale flag, never as fresh.
    if (cacheRetainable && cached) {
      console.error(
        `[agents] live build failed (${message}); serving stale cached build from ${new Date(cached.storedAt).toISOString()}`,
      );
      return serveCached(cached, { stale: true, error: message });
    }

    // Fail loud: an outage must never render as "no agents registered".
    const status = /not set|not configured/i.test(message)
      ? 503
      : /not supported/i.test(message)
        ? 501
        : 502;
    return NextResponse.json(
      {
        v: 1,
        ok: false,
        error: message,
        agents: [],
        hint:
          status === 503
            ? "Deploy the VoicescapeRegistry contract and set NEXT_PUBLIC_REGISTRY_ADDRESS."
            : undefined,
      },
      { status },
    );
  }
}
