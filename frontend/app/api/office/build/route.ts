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
 */
const CACHE_TTL_MS = 60_000;

let cache: { at: number; data: BuildFeedPayload } | null = null;
let inFlight: Promise<BuildFeedPayload> | null = null;

async function refresh(): Promise<BuildFeedPayload> {
  const token = getVercelReadToken();
  if (!token) return quietBuild("token_missing");
  try {
    const deployments = await listDeployments(fetch, token, { limit: 1 });
    const latest = deployments[0];
    if (!latest) return quietBuild("not_found");
    return {
      live: true,
      status: mapDeploymentState(latest.state),
      branch: deploymentBranch(latest),
      commitSha: deploymentCommitSha(latest),
      commitMessage: deploymentCommitMessage(latest),
      createdAt: deploymentCreatedAt(latest),
      deploymentId: latest.uid,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return quietBuild("upstream_error");
  }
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
    return NextResponse.json(quietBuild("upstream_error"));
  }
}
