import { NextResponse } from "next/server";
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
 * 60s cache + in-flight dedupe, same pattern as /api/office/live.
 * Fail-soft: ANY failure returns 200 { live: false, reason, checkedAt }.
 */
const CACHE_TTL_MS = 60_000;

let cache: { at: number; data: GatesFeedPayload } | null = null;
let inFlight: Promise<GatesFeedPayload> | null = null;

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
    return NextResponse.json(quietGates("upstream_error"));
  }
}
