import { NextResponse } from "next/server";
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
 * status + branch + commit. 60s module-level cache + in-flight dedupe,
 * same pattern as /api/office/live. Fail-soft: ANY failure returns 200
 * { live: false, reason, checkedAt } — never a 500. When the read-only
 * token is absent, the honest quiet state (reason "token_missing").
 * The token is server-side only and never appears in any response.
 *
 * Stale, never live (Dec 9 2026 honest-live fix — same shape as
 * /api/office/live): a refresh that throws with a cached entry serves
 * the entry marked { live: false, stale: true } with its original
 * checkedAt, for at most MAX_STALE_MS past the last good fetch; past
 * that the route answers the quiet payload instead of an arbitrarily
 * old snapshot. A failed refresh NEVER returns live: true.
 */
const CACHE_TTL_MS = 60_000;
/** Max age of a cached entry served as stale after a failed refresh. */
const MAX_STALE_MS = 10 * 60_000;

let cache: { at: number; data: BuildFeedPayload } | null = null;
let inFlight: Promise<BuildFeedPayload> | null = null;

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
    if (cache && Date.now() - cache.at < MAX_STALE_MS) {
      // Last good deployment, honestly labeled: live is false, stale
      // is true, checkedAt is when it was actually read.
      return NextResponse.json({ ...cache.data, live: false, stale: true });
    }
    return NextResponse.json(quietBuild("upstream_error"));
  }
}
