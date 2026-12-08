import { NextResponse } from "next/server";
import { listAgentIntros } from "@/lib/server/agent-intros";
import { getKvStore } from "@/lib/server/store";
import {
  parseColonyKarma,
  type OfficeCommunityFeed,
} from "@/components/landing/office/office-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/community — F5, the Idea station feed.
 *
 * Live intro count from KV `intro:index` (the exact read path the
 * roster route already makes — `listAgentIntros`, newest 500) +
 * karma from the Colony API. Karma is a PUBLIC read: GET
 * https://thecolony.cc/api/v1/users/by-username/danny_devito answers
 * unauthenticated (verified Dec 8 2026 — karma 63 that day, against
 * 64 on Dec 6: it moves for an unknown cause, so the feed carries its
 * source + timestamp on every surface). No credential, no new storage,
 * no new writes, no new dependency — one Colony fetch + the KV read
 * the app already makes, on the same 60s poll as /api/office/live.
 *
 * Fail-soft: ANY failure returns 200 { live: false, reason,
 * checkedAt } — never a 500. The two halves fail independently: a
 * live feed with only one half answered still reports live: true
 * with the missing half absent + named in `reason`, so the station
 * renders only the half that answered.
 *
 * 60-second module-level cache + in-flight dedupe, same pattern as
 * /api/office/live.
 */
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;

/** Danny's Colony profile — public, no auth (see header). */
const COLONY_PROFILE_URL = "https://thecolony.cc/api/v1/users/by-username/danny_devito";

let cache: { at: number; data: OfficeCommunityFeed } | null = null;
let inFlight: Promise<OfficeCommunityFeed> | null = null;

function quietCommunity(reason: string): OfficeCommunityFeed {
  return { live: false, reason, checkedAt: new Date().toISOString() };
}

async function fetchJson(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`Colony GET ${url}: HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

async function refresh(): Promise<OfficeCommunityFeed> {
  const checkedAt = new Date().toISOString();
  const [introsResult, karmaResult] = await Promise.allSettled([
    listAgentIntros(getKvStore(), 500),
    fetchJson(COLONY_PROFILE_URL).then(parseColonyKarma),
  ]);
  const intros =
    introsResult.status === "fulfilled" ? introsResult.value.length : null;
  const karma = karmaResult.status === "fulfilled" ? karmaResult.value : null;
  if (intros === null && karma === null) {
    return quietCommunity("upstream_error");
  }
  const missing: string[] = [];
  if (intros === null) missing.push("intros unavailable");
  if (karma === null) missing.push("karma unavailable");
  return {
    live: true,
    ...(intros !== null ? { intros, introsAt: checkedAt } : {}),
    ...(karma !== null ? { karma, karmaSource: "Colony" as const, karmaAt: checkedAt } : {}),
    ...(missing.length > 0 ? { reason: missing.join("; ") } : {}),
    checkedAt,
  };
}

export async function GET() {
  const fresh = cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (fresh && cache) return NextResponse.json(cache.data);
  try {
    if (!inFlight) {
      inFlight = (async () => {
        try {
          return await refresh();
        } finally {
          inFlight = null;
        }
      })();
    }
    const data = await inFlight;
    cache = { at: Date.now(), data };
    return NextResponse.json(data);
  } catch {
    if (cache) return NextResponse.json(cache.data);
    return NextResponse.json(quietCommunity("upstream_error"));
  }
}
