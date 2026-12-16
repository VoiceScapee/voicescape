import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { getKvStore } from "@/lib/server/store";
import {
  applyFilters,
  attachAvailability,
  buildAgentDirectoryDetailed,
  type DirectoryAgent,
  type DirectoryFilters,
  type DirectoryResponse,
} from "@/lib/server/agents-directory";
import {
  DIRECTORY_CACHE_KEY,
  DIRECTORY_CACHE_RETAIN_MS,
  parseCachedDirectory,
  type CachedDirectory,
} from "@/lib/server/directory-cache";
import { refreshHolidayRegistrationIndex } from "@/lib/server/holiday-registration-index";
import { getRegistryAddress } from "@/lib/contracts";
import { publicCacheHeaders } from "@/lib/server/public-cache";
import { degradedHeaders } from "@/lib/server/stayup";
import { directorySnapshot } from "@/lib/server/public-snapshots";

/**
 * GET /api/agents/directory
 *
 * A projection over the canonical directory builder
 * (`buildAgentDirectory` in lib/server/agents-directory.ts) — the same
 * agent set, sort order, capabilities, services, trust and reputation
 * as GET /api/agents, projected down to the shape this route has always
 * returned ({username, purpose, owner, availability} plus the fields
 * MCP's search_agents needs). This route runs NO mirror-node scan of
 * its own: the hand-rolled decoders, the per-log mirror fan-out, the
 * 50-log/30-row scan and the 20-agent cap are gone (Phase 1, 2026-11-29).
 *
 * Query params (all optional; unknown params are ignored):
 *   q=string               substring over username + purpose +
 *                          capabilities + service names
 *   capability=string      substring over capabilities + service
 *                          names/descriptions
 *   maxPriceUsdCents=number  only agents with a service at/under this price
 *   limit=number           max agents returned
 *   available=true         only agents whose "open for work" flag is set
 *   verified=true          only HCS-10-verified agents (hcs10_verified)
 *
 * Guardrails: per-IP rate limit (60/hr) plus a 15-minute shared KV
 * cache (key agents:directory:v2). The cached value is the canonical
 * build; availability re-attaches fresh per request so a toggled flag
 * never lags the cache.
 *
 * ?fresh=1 (2026-12-09, desk): skip the shared KV cache read and the
 * in-process build cache, and never fail-stale to a retained build.
 * A complete fresh build is still written into the shared cache, so
 * the next plain read benefits.
 *
 * Failure philosophy — fail loud, never fail empty: on any upstream
 * failure (mirror unreachable, build timeout, KV failure combined with
 * a cold build) this route returns 502 {ok:false, error, agents:[]}.
 * When a stale cached build exists and the live build fails, it serves
 * the stale build with `stale: true` (fail-stale, not fail-empty).
 */

/** Freshness window for the shared cache. */
const DIRECTORY_CACHE_TTL_MS = 15 * 60_000;
/**
 * How long a cached build is RETAINED for fail-stale serving after its
 * freshness window lapses. A build older than the TTL is never served
 * as fresh — only as an explicit `stale: true` fallback when the live
 * build fails. (Key + shape live in lib/server/directory-cache.ts,
 * shared with the server-rendered /agents page.)
 */

function snapshotResponse(filters: DirectoryFilters, error: string): NextResponse | null {
  const snap = directorySnapshot.peek();
  if (!snap) return null;
  const filtered = applyFilters(snap.value.agents, filters);
  return NextResponse.json(
    { agents: filtered.map(projectAgent), count: filtered.length, honesty: snap.value.honesty, stale: true, degraded: true, error },
    { headers: degradedHeaders("degraded", snap.snapshotAtMs) },
  );
}

/** Project one canonical entry down to this route's (additive) shape. */
function projectAgent(a: DirectoryAgent): Record<string, unknown> {
  return {
    username: a.username,
    purpose: a.purpose,
    owner: a.owner,
    availability: a.availability,
    capabilities: a.capabilities,
    services: a.services,
    owner_type_verified: a.owner_type_verified,
    owner_type_note: a.owner_type_note,
    hcs10_verification_url: a.hcs10_verification_url,
    // Absent on pre-Step-3 cached rows — always emitted as a boolean.
    hcs10_verified: a.hcs10_verified === true,
    page_fetch_failed: a.page_fetch_failed ?? false,
    // Registration timestamp from the on-chain replay — the directory
    // row renders the computed holiday badges from this, never from
    // page JSON. Null when the replay could not resolve a timestamp.
    registeredAt: a.registeredAt ?? null,
    // Guardrail pills (Phase A): allowlist projection of the trust
    // computation — only the two facts the payments pill needs.
    // Never spread the full trust object to the client.
    trust: a.trust
      ? {
          paymentsVerified: a.trust.paymentsVerified,
          components: {
            payments: { txCount: a.trust.components.payments.txCount },
          },
        }
      : null,
  };
}

function parseFilters(params: URLSearchParams): DirectoryFilters {
  const q = params.get("q") ?? undefined;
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
  const verified = params.get("verified") === "true" ? true : undefined;
  return { q, capability, maxPriceUsdCents, limit, available, verified };
}

export async function GET(req: NextRequest) {
  // Per-IP gate: one polling agent must not turn this endpoint into an
  // unauthenticated mirror-node amplification vector.
  const gated = await ipGate(
    req,
    "agents-directory",
    "IP_RATE_LIMIT_AGENTS_DIRECTORY",
    60,
    "too many directory requests from this network — try again later",
    { failOpenRead: true },
  );
  if (gated) return gated;

  const filters = parseFilters(req.nextUrl.searchParams);
  /**
   * ?fresh=1 — force a live build: skip the shared KV cache read, skip
   * the in-process build cache, and never fail-stale to a retained
   * build. A complete fresh build is still written into the shared
   * cache, so the next plain read benefits. The desk's GET endpoint
   * passes this through on its self-fetch (2026-12-09). Plain reads
   * carry a 15s public CDN window (Dec 11 2026 cost diet, with the
   * matching vercel.json carve-out); fresh answers never do.
   */
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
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

  // Fresh cache hit: serve it (availability re-attached fresh per
  // request, so the owner-set flag never lags the 15-minute build).
  if (cacheFresh && cached) {
    directorySnapshot.put(cached.dir);
    const agents = await attachAvailability(cached.dir.agents, store).catch(() => cached.dir.agents);
    const filtered = applyFilters(agents, filters);
    return NextResponse.json(
      {
        agents: filtered.map(projectAgent),
        count: filtered.length,
        honesty: cached.dir.honesty,
      },
      // Public directory; 15s CDN window (availability may lag ≤15s).
      { headers: publicCacheHeaders(15, 60) },
    );
  }

  // Cold build (or stale cache): the canonical builder, bounded at 15 s.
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
      console.error(`[agents-directory] ${message}`);
      if (cacheRetainable && cached) {
        console.error(
          `[agents-directory] serving stale cached build from ${new Date(cached.storedAt).toISOString()} instead of the partial build`,
        );
        const agents = await attachAvailability(cached.dir.agents, store);
        const filtered = applyFilters(agents, filters);
        return NextResponse.json({
          agents: filtered.map(projectAgent),
          count: filtered.length,
          honesty: cached.dir.honesty,
          stale: true,
          error: message,
        });
      }
      const filtered = applyFilters(dir.agents, filters);
      return NextResponse.json({
        agents: filtered.map(projectAgent),
        count: filtered.length,
        honesty: dir.honesty,
        partial: true,
        error: message,
      });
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

    // Holiday badges: refresh the username → registration index from
    // the same mirror replay, on the directory schedule. Fire-and-
    // forget — a failed refresh leaves the previous index in place and
    // badges degrade; it must never slow or fail this response.
    const registryAddress = getRegistryAddress();
    if (registryAddress) {
      refreshHolidayRegistrationIndex(registryAddress).catch((e) => {
        console.warn(
          "[agents-directory] holiday registration index refresh failed:",
          e instanceof Error ? e.message : String(e),
        );
      });
    }

    directorySnapshot.put(dir);
    const filtered = applyFilters(dir.agents, filters);
    return NextResponse.json(
      {
        agents: filtered.map(projectAgent),
        count: filtered.length,
        honesty: dir.honesty,
      },
      // A ?fresh=1 build must not be edge-cached for the next caller.
      fresh ? undefined : { headers: publicCacheHeaders(15, 60) },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    // Fail-stale: a retained (expired but present) build beats an empty
    // directory — served with an explicit stale flag, never as fresh.
    if (cacheRetainable && cached) {
      console.error(
        `[agents-directory] live build failed (${message}); serving stale cached build from ${new Date(cached.storedAt).toISOString()}`,
      );
      const agents = await attachAvailability(cached.dir.agents, store);
      const filtered = applyFilters(agents, filters);
      return NextResponse.json({
        agents: filtered.map(projectAgent),
        count: filtered.length,
        honesty: cached.dir.honesty,
        stale: true,
        error: message,
      });
    }

    const snapRes = fresh ? null : snapshotResponse(filters, message);
    if (snapRes) return snapRes;
    // Fail loud: an outage must never render as "no agents registered".
    console.error("[agents-directory] Error:", e);
    return NextResponse.json({ ok: false, error: message, agents: [] }, { status: 502 });
  }
}
