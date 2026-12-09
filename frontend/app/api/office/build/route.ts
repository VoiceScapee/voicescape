import { NextRequest, NextResponse } from "next/server";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
import {
  deploymentBranch,
  deploymentCommitMessage,
  deploymentCommitSha,
  deploymentCreatedAt,
  getVercelReadToken,
  listDeployments,
  mapDeploymentState,
  quietBuild,
  type BuildFeedPayload,
} from "@/lib/server/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/build — F1, the Build station feed.
 *
 * Latest Vercel deployment for the voicescape project (any branch):
 * status + branch + commit. 60s KV-shared cache (G7, same pattern as
 * /api/office/live and the other office feeds): a cold instance reuses
 * the warm entry instead of re-paying the Vercel read, and the response
 * carries `x-office-cache` (`kv` / `fresh` / `stale`). Fail-soft: ANY
 * failure returns 200 { live: false, reason, checkedAt } — never a
 * 500. When the read-only token is absent, the honest quiet state
 * (reason "token_missing"). The token is server-side only and never
 * appears in any response.
 *
 * Stale, never live (Dec 9 2026 honest-live fix — same shape as
 * /api/office/live): a refresh that throws with a cached entry serves
 * the entry marked { live: false, stale: true } with its original
 * checkedAt, for at most MAX_STALE_MS past the last good fetch; past
 * that the route answers the quiet payload instead of an arbitrarily
 * old snapshot. A failed refresh NEVER returns live: true.
 *
 * Feed polls are unattended, so per-IP floods are bounded (G17): 120/hr
 * per route leaves headroom for the 60s poll across tabs.
 */
const CACHE_TTL_MS = 60_000;
/** Max age of a cached entry served as stale after a failed refresh. */
const MAX_STALE_MS = 10 * 60_000;

async function refresh(): Promise<BuildFeedPayload> {
  const token = getVercelReadToken();
  if (!token) return quietBuild("token_missing");
  // No try/catch here on purpose: an upstream throw (Vercel down,
  // timeout, bad JSON) propagates to GET, which serves the last good
  // deployment marked stale when one exists, or the quiet payload
  // when it does not. Swallowing it here would cache the quiet state
  // and throw away a good deployment the UI could still show (stale).
  const deployments = await listDeployments(fetch, token, { limit: 1 });
  const latest = deployments[0];
  if (!latest) return quietBuild("not_found");
  return {
    live: true,
    stale: false,
    status: mapDeploymentState(latest.state),
    branch: deploymentBranch(latest),
    commitSha: deploymentCommitSha(latest),
    commitMessage: deploymentCommitMessage(latest),
    createdAt: deploymentCreatedAt(latest),
    deploymentId: latest.uid,
    checkedAt: new Date().toISOString(),
  };
}

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "office-build",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed<BuildFeedPayload>({
      key: "office:feed:build",
      ttlMs: CACHE_TTL_MS,
      staleTtlMs: MAX_STALE_MS,
      refresh,
    });
    // A "stale" source means the refresh threw and the last good
    // deployment shipped instead: honestly labeled, never live.
    const body = source === "stale" ? { ...data, live: false, stale: true } : data;
    return NextResponse.json(body, {
      headers: {
        "Cache-Control": "public, max-age=60",
        "x-office-cache": source,
      },
    });
  } catch {
    return NextResponse.json(quietBuild("upstream_error"));
  }
}
