import { NextResponse } from "next/server";
import {
  deploymentCommitSha,
  deploymentCreatedAt,
  getVercelReadToken,
  listDeployments,
  quietDeploy,
  type DeployFeedPayload,
} from "@/lib/server/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/deploy — F3, the Ship station feed.
 *
 * The production deployment currently live on voicescape.app: the
 * latest production deployment (any state — BUILDING while a deploy
 * is in flight, READY once it is live) + its commit sha + time.
 * 60s module-level cache + in-flight dedupe, same pattern as
 * /api/office/live. Fail-soft: ANY failure returns 200
 * { live: false, reason, checkedAt } — never a 500. Token absent →
 * the honest quiet state (reason "token_missing").
 */
const CACHE_TTL_MS = 60_000;

let cache: { at: number; data: DeployFeedPayload } | null = null;
let inFlight: Promise<DeployFeedPayload> | null = null;

async function refresh(): Promise<DeployFeedPayload> {
  const token = getVercelReadToken();
  if (!token) return quietDeploy("token_missing");
  try {
    const deployments = await listDeployments(fetch, token, {
      target: "production",
      limit: 1,
    });
    const latest = deployments[0];
    if (!latest) return quietDeploy("not_found");
    return {
      live: true,
      deploymentId: latest.uid,
      commitSha: deploymentCommitSha(latest),
      createdAt: deploymentCreatedAt(latest),
      state: latest.state,
      url: latest.url ? `https://${latest.url}` : undefined,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return quietDeploy("upstream_error");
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
    return NextResponse.json(quietDeploy("upstream_error"));
  }
}
