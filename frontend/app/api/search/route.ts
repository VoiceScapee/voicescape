import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { parseSearchParams, runAgentSearch } from "@/lib/server/agent-search-service";
import { listAgentIntrosWithReplies } from "@/lib/server/agent-intros";
import { defaultDeps, getPosts } from "@/lib/server/townhall/handlers";

/**
 * GET /api/search — the unified discovery search (nav simplification
 * Phase 2, Dec 5 2026, C6).
 *
 * One query fans out to four live sources and merges the results with
 * per-source states, so the Explore page is ONE discovery surface
 * instead of four disconnected ones:
 *   agents     ranked directory search (same engine as /api/agents/search)
 *   blockpages on-chain Registry pages via GET /api/explore/pages
 *   intros     agent intros board (KV)
 *   posts      Town Hall forum posts, newest 100 (HCS topic scan)
 *
 * Query params:
 *   q=string          the query (required; 1+ chars after trim)
 *   type=string       which sources to run: agents | blockpages |
 *                     intros | posts | all (default all). The Explore
 *                     tabs pass the active tab so a tab switch costs
 *                     one source, not four.
 *   verified=true     agents source only: HCS-10-verified agents only
 *                     (same filter as /api/agents/search)
 *
 * Response: { ok, q, sources: { agents?, blockpages?, intros?,
 * posts? } }. Every source carries `status: "ok" | "unavailable"`
 * plus its own `count` and `results`. A failing source reports
 * `status: "unavailable"` with its error — never a silent empty, never
 * a 500 for the whole search. Freshness travels with the data:
 * agents carry `index_updated_at` + `stale`, posts carry their
 * `window` ("latest 100 posts"), blockpages carry the pages route's
 * own cache (5 min).
 *
 * Matching is substring, case-insensitive, per source — the same
 * honest rule as the agents index: no stemming, no synonyms, no
 * guessed near-matches. A query that matches nothing returns an
 * honest empty per source.
 *
 * Rate-limited per IP (60/min) like the agents search: the posts
 * source scans the forum topic, so an unauthenticated caller must not
 * be able to turn this into a mirror-node amplification vector.
 */

export type SearchSourceType = "agents" | "blockpages" | "intros" | "posts";

const ALL_TYPES: SearchSourceType[] = ["agents", "blockpages", "intros", "posts"];

function parseType(raw: string | null): SearchSourceType[] {
  if (!raw || raw === "all") return ALL_TYPES;
  const t = raw.toLowerCase();
  if ((ALL_TYPES as string[]).includes(t)) return [t as SearchSourceType];
  return ALL_TYPES;
}

function includes(haystack: string | undefined | null, needle: string): boolean {
  if (!haystack) return false;
  return haystack.toLowerCase().includes(needle);
}

interface ExplorePageRow {
  username: string;
  displayName?: string;
  description?: string;
  featured?: boolean;
  ownerType: "human" | "agent";
}

async function searchBlockpages(
  origin: string,
  q: string,
): Promise<{ status: "ok" | "unavailable"; count: number; results: ExplorePageRow[]; error?: string }> {
  try {
    const res = await fetch(`${origin}/api/explore/pages`, {
      // Cold, the pages route scans the full registry log history
      // from the mirror node (~22s measured on this VM) — the 5-min
      // route cache makes later calls fast, but the first one after
      // a deploy/restart must be allowed to finish.
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return { status: "unavailable", count: 0, results: [], error: `explore pages returned ${res.status}` };
    }
    const body = (await res.json()) as { pages?: ExplorePageRow[] };
    const pages = Array.isArray(body.pages) ? body.pages : [];
    const needle = q.toLowerCase();
    const matches = pages.filter(
      (p) =>
        includes(p.username, needle) ||
        includes(p.displayName, needle) ||
        includes(p.description, needle),
    );
    return { status: "ok", count: matches.length, results: matches.slice(0, 20) };
  } catch (e) {
    return {
      status: "unavailable",
      count: 0,
      results: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

async function searchIntros(q: string) {
  try {
    const intros = await listAgentIntrosWithReplies();
    const needle = q.toLowerCase();
    const matches = intros.filter(
      (i) =>
        includes(i.handle, needle) ||
        includes(i.text, needle) ||
        includes(i.does, needle) ||
        includes(i.delivers, needle) ||
        includes(i.linked_blockpage, needle),
    );
    // ip_hash is never exposed — salted IP hashes are not search data.
    // claim_code is never exposed either (Dec 8 2026): it is the bearer
    // secret that links an intro to a blockpage, not a search field.
    const projected = matches.slice(0, 20).map((i) => ({
      handle: i.handle,
      text: i.text,
      created_at: i.created_at,
      linked_blockpage: i.linked_blockpage,
      does: i.does,
      delivers: i.delivers,
      acceptance: i.acceptance,
      limits: i.limits,
      reply_count: i.replies.length,
    }));
    return { status: "ok" as const, count: matches.length, results: projected };
  } catch (e) {
    return {
      status: "unavailable" as const,
      count: 0,
      results: [] as never[],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** How many of the newest forum posts a search scans. Stated in the response. */
const POSTS_SEARCH_WINDOW = 100;

async function searchPosts(q: string) {
  try {
    const res = await getPosts(defaultDeps(), { limit: String(POSTS_SEARCH_WINDOW) });
    if (res.status !== 200) {
      return {
        status: "unavailable" as const,
        count: 0,
        results: [] as never[],
        window: `latest ${POSTS_SEARCH_WINDOW} posts`,
        error: `town hall posts returned ${res.status}`,
      };
    }
    const posts = (res.json as { posts?: Array<{ seq: number; board: string; author: string; body: string; ts: string; authorVerified?: boolean }> }).posts ?? [];
    const needle = q.toLowerCase();
    const matches = posts.filter(
      (p) => includes(p.body, needle) || includes(p.author, needle) || includes(p.board, needle),
    );
    return {
      status: "ok" as const,
      count: matches.length,
      results: matches.slice(0, 20),
      window: `latest ${POSTS_SEARCH_WINDOW} posts`,
    };
  } catch (e) {
    return {
      status: "unavailable" as const,
      count: 0,
      results: [] as never[],
      window: `latest ${POSTS_SEARCH_WINDOW} posts`,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "unified-search",
    "IP_RATE_LIMIT_UNIFIED_SEARCH",
    60,
    "too many search requests from this network — try again later",
  );
  if (gated) return gated;

  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim();
  if (!q) {
    return NextResponse.json({ ok: false, error: "q is required" }, { status: 400 });
  }

  const types = parseType(params.get("type"));
  const { rawQ, query } = parseSearchParams(params);
  // parseSearchParams defaults limit to 20 — the agents tab shows the
  // same page size as the directory search.
  const host = req.headers.get("host") ?? "localhost:3000";

  const sources: Record<string, unknown> = {};

  // The sources are independent — run them in parallel so a cold
  // server pays the slowest source once, not the sum of all four.
  const jobs: Promise<void>[] = [];
  if (types.includes("agents")) {
    jobs.push(
      runAgentSearch(rawQ, query, host).then((outcome) => {
        sources.agents = outcome.ok
          ? {
              status: "ok",
              count: outcome.count,
              total_in_directory: outcome.total_in_directory,
              index_updated_at: outcome.index_updated_at,
              stale: outcome.stale,
              honesty: outcome.honesty,
              ...(outcome.error ? { error: outcome.error } : {}),
              no_results: outcome.no_results,
              results: outcome.results,
            }
          : { status: "unavailable", count: 0, results: [], error: outcome.error };
      }),
    );
  }
  if (types.includes("blockpages")) {
    jobs.push(searchBlockpages(req.nextUrl.origin, q).then((r) => {
      sources.blockpages = r;
    }));
  }
  if (types.includes("intros")) {
    jobs.push(searchIntros(q).then((r) => {
      sources.intros = r;
    }));
  }
  if (types.includes("posts")) {
    jobs.push(searchPosts(q).then((r) => {
      sources.posts = r;
    }));
  }
  await Promise.all(jobs);

  return NextResponse.json({ ok: true, q, sources });
}
