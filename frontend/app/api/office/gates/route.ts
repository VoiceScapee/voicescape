import { NextRequest, NextResponse } from "next/server";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
import {
  deploymentBranch,
  getVercelReadToken,
  listDeploymentChecks,
  listDeployments,
  parseGateChecks,
  quietGates,
  type GatesFeedPayload,
} from "@/lib/server/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/gates — F2, the Verify station feed.
 *
 * The latest full-gate run for the branch the Build station reports —
 * from the run record only, never typed in by hand:
 * - build: from the deployment record itself (READY = passed,
 *   ERROR = failed — the build runs as part of the deployment).
 * - tsc / vitest: from the deployment's Vercel checks list, matched by
 *   check name. Vercel checks only exist when an integration registers
 *   them, and no integration registers tsc or vitest, so in practice
 *   these report "unknown" / null honestly — see lib/server/vercel.ts.
 *   There are no GitHub Actions workflows in this repo, so there is no
 *   GitHub checks record either. Vitest pass/total counts have NO
 *   record source Vercel exposes, so `vitest` is `null`, never invented.
 *
 * 60s KV-shared cache + in-flight dedupe (G7, same pattern as
 * /api/office/live): a cold instance reuses the warm cache instead
 * of re-paying the Vercel fan-out. Rate-limited per IP (G17).
 * Fail-soft: ANY failure returns 200 { live: false, reason, checkedAt }.
 */
const CACHE_TTL_MS = 60_000;

async function refresh(): Promise<GatesFeedPayload> {
  const token = getVercelReadToken();
  if (!token) return quietGates("token_missing");
  try {
    const deployments = await listDeployments(fetch, token, { limit: 1 });
    const latest = deployments[0];
    if (!latest) return quietGates("not_found");
    const checks = await listDeploymentChecks(fetch, token, latest.uid);
    const gates = parseGateChecks(latest, checks);
    return {
      live: true,
      branch: deploymentBranch(latest),
      tsc: gates.tsc,
      vitest: gates.vitest,
      build: gates.build,
      failingFiles: gates.failingFiles,
      runUrl: gates.runUrl,
      source: gates.source,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return quietGates("upstream_error");
  }
}

export async function GET(req: NextRequest) {
  // Feed polls are unattended: bound per-IP floods (G17). 120/hr per
  // route leaves headroom for the 60s poll across tabs.
  const gated = await ipGate(
    req,
    "office-gates",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed<GatesFeedPayload>({
      key: "office:feed:gates",
      ttlMs: CACHE_TTL_MS,
      refresh,
    });
    return NextResponse.json(data, { headers: { "x-office-cache": source } });
  } catch {
    return NextResponse.json(quietGates("upstream_error"));
  }
}
