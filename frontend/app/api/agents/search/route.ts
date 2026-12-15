import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { parseSearchParams, runAgentSearch } from "@/lib/server/agent-search-service";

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
 *
 * The engine lives in `lib/server/agent-search-service.ts` — the
 * unified GET /api/search fans out to the same function, so the two
 * routes can never drift apart.
 */

export async function GET(req: NextRequest) {
  // Per-IP gate: one polling agent must not turn this endpoint into an
  // unauthenticated mirror-node amplification vector.
  const gated = await ipGate(
    req,
    "agents-search",
    "IP_RATE_LIMIT_AGENTS_SEARCH",
    60,
    "too many search requests from this network — try again later",
    { failOpenRead: true },
  );
  if (gated) return gated;

  const { rawQ, query } = parseSearchParams(req.nextUrl.searchParams);
  const host = req.headers.get("host") ?? "localhost:3000";

  const outcome = await runAgentSearch(rawQ, query, host);
  if (!outcome.ok) {
    return NextResponse.json({ ok: false, error: outcome.error }, { status: 502 });
  }
  return NextResponse.json(outcome);
}
