import { NextRequest, NextResponse } from "next/server";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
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
 * 60s KV-shared cache + in-flight dedupe (G7, same pattern as
 * /api/office/live): a cold instance reuses the warm cache instead
 * of re-paying the Vercel fan-out. Rate-limited per IP (G17).
 * Fail-soft: ANY failure returns 200
 * { live: false, reason, checkedAt } — never a 500. Token absent →
 * the honest quiet state (reason "token_missing").
 */
const CACHE_TTL_MS = 60_000;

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

export async function GET(req: NextRequest) {
  // Feed polls are unattended: bound per-IP floods (G17). 120/hr per
  // route leaves headroom for the 60s poll across tabs.
  const gated = await ipGate(
    req,
    "office-deploy",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed<DeployFeedPayload>({
      key: "office:feed:deploy",
      ttlMs: CACHE_TTL_MS,
      refresh,
    });
    return NextResponse.json(data, { headers: { "x-office-cache": source } });
  } catch {
    return NextResponse.json(quietDeploy("upstream_error"));
  }
}
