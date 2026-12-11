import { NextRequest, NextResponse } from "next/server";
import { listAgentIntros } from "@/lib/server/agent-intros";
import { getKvStore } from "@/lib/server/store";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
import { publicCacheHeaders } from "@/lib/server/public-cache";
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
 * 60-second KV-shared cache + in-flight dedupe (G7, same pattern as
 * /api/office/live): a cold instance reuses the warm cache instead of
 * re-paying the Colony + KV fan-out. Rate-limited per IP (G17).
 */
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;

/** Danny's Colony profile — public, no auth (see header). */
const COLONY_PROFILE_URL = "https://thecolony.cc/api/v1/users/by-username/danny_devito";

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

export async function GET(req: NextRequest) {
  // Feed polls are unattended: bound per-IP floods (G17). 120/hr per
  // route leaves headroom for the 60s poll across tabs.
  const gated = await ipGate(
    req,
    "office-community",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed<OfficeCommunityFeed>({
      key: "office:feed:community",
      ttlMs: CACHE_TTL_MS,
      refresh,
    });
    return NextResponse.json(data, {
      headers: { ...publicCacheHeaders(30, 120), "x-office-cache": source },
    });
  } catch {
    return NextResponse.json(quietCommunity("upstream_error"));
  }
}
