/**
 * Vercel read-only API client for the office station feeds (F1/F2/F3).
 *
 * READS ONLY — GETs against api.vercel.com, nothing else. $0 envelope:
 * no paid calls (the deployments + checks list endpoints are free reads),
 * no new storage, no new writes, no new dependencies, no LLM calls —
 * plain `fetch` only, on the same 60s poll cadence as /api/office/live.
 *
 * AUTH: a read-only Vercel token, server-side only, read from the
 * `VERCEL_READ_TOKEN` env var at request time. The token NEVER reaches
 * the browser, NEVER appears in any response, and is NEVER logged.
 * When it is absent, every feed fails soft to the honest quiet state
 * ({ live: false, reason: "token_missing" }) — see the routes.
 *
 * PROJECT: the voicescape Vercel project id (public identifier, same
 * value the ops janitor already uses — `~/workspace/ops/vercel-janitor/
 * janitor.py`). The project is personal-scope, so no teamId is sent.
 * `VERCEL_PROJECT_ID` env may override it; it is not a secret.
 *
 * RUN-RECORD RULE (F2): gate counts come from the run record, never
 * typed in by hand. What Vercel actually records:
 * - GET /v6/deployments — the deployment record: state (READY / ERROR /
 *   BUILDING / QUEUED / CANCELED), target, created, meta.githubCommitSha /
 *   githubCommitMessage / githubCommitRef. The prod-build verdict IS in
 *   here: the build runs as part of the deployment, so READY = build
 *   passed and ERROR = build failed.
 * - GET /v1/deployments/{id}/checks — the checks registered on a
 *   deployment BY INTEGRATIONS (end-to-end tests, Lighthouse-style
 *   audits). This endpoint is DEPRECATED in Vercel's API spec and it
 *   only lists checks an integration registered — tsc and vitest run
 *   inside `next build` / the local gate, and NO integration registers
 *   them, so in practice this list is empty and tsc/vitest report
 *   "unknown" honestly. There is NO GitHub Actions workflow in this
 *   repo (no .github/workflows), so there is no GitHub checks record
 *   either. If an integration ever registers a tsc/vitest check, the
 *   parser below picks it up by name — nothing is hand-typed.
 * Vitest pass/total counts have NO record source anywhere Vercel
 * exposes, so `vitest` is `null` unless a check carries counts.
 */
export type VercelDeploymentState =
  | "READY"
  | "BUILDING"
  | "QUEUED"
  | "ERROR"
  | "CANCELED"
  | "INITIALIZING";

export const VERCEL_API_BASE = "https://api.vercel.com";
export const VERCEL_PROJECT_ID =
  process.env.VERCEL_PROJECT_ID ?? "prj_WGpwKZIHoNDJVXIixaEXEeunVeiF";
/** Upstream fetch timeout — the routes fail soft past this (10s max). */
export const VERCEL_FETCH_TIMEOUT_MS = 10_000;

/**
 * Exact response contracts the station UI wires to (a second worker
 * wires the stations to these shapes — every field optional except
 * `live` and `checkedAt`). Any failure answers 200
 * `{ live: false, reason, checkedAt }` — never a 500, never a fake number.
 */
export interface BuildFeedPayload {
  live: boolean;
  /**
   * True when this is the last good deployment served after a failed
   * refresh (see app/api/office/build/route.ts) — live is false
   * whenever stale is true. Absent/false on fresh reads and quiet states.
   */
  stale?: boolean;
  status?: "queued" | "building" | "ready" | "error";
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
  createdAt?: string;
  deploymentId?: string;
  reason?: "token_missing" | "upstream_error" | "not_found";
  checkedAt: string;
}

export interface GatesFeedPayload {
  live: boolean;
  branch?: string;
  tsc?: "pass" | "fail" | "unknown";
  vitest?: { passed: number; total: number } | null;
  build?: "pass" | "fail" | "unknown";
  failingFiles?: string[];
  runUrl?: string;
  source?: string;
  reason?: string;
  checkedAt: string;
}

export interface DeployFeedPayload {
  live: boolean;
  deploymentId?: string;
  commitSha?: string;
  createdAt?: string;
  state?: "READY" | "BUILDING" | "QUEUED" | "ERROR" | "CANCELED" | "INITIALIZING";
  url?: string;
  reason?: string;
  checkedAt: string;
}

export function quietBuild(reason: BuildFeedPayload["reason"]): BuildFeedPayload {
  return { live: false, stale: false, reason, checkedAt: new Date().toISOString() };
}

export function quietGates(reason: string): GatesFeedPayload {
  return { live: false, reason, checkedAt: new Date().toISOString() };
}

export function quietDeploy(reason: string): DeployFeedPayload {
  return { live: false, reason, checkedAt: new Date().toISOString() };
}

export interface VercelDeployment {
  uid: string;
  state: VercelDeploymentState;
  target?: string;
  url?: string;
  /** Epoch milliseconds (Vercel `created`). */
  created?: number;
  meta?: {
    githubCommitSha?: string;
    githubCommitMessage?: string;
    githubCommitRef?: string;
  };
}

export interface VercelCheck {
  id?: string;
  name?: string;
  status?: string;
  conclusion?: string;
}

/** Read-only token, server-side only. Null when not configured. */
export function getVercelReadToken(): string | null {
  const token = process.env.VERCEL_READ_TOKEN;
  return token && token.length > 0 ? token : null;
}

async function fetchVercelJson(
  fetchFn: typeof fetch,
  token: string,
  path: string,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), VERCEL_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(`${VERCEL_API_BASE}${path}`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Vercel GET ${path}: HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Latest deployments for the voicescape project, newest first.
 * `target` narrows to "production" (F3); omit for any branch (F1/F2).
 */
export async function listDeployments(
  fetchFn: typeof fetch,
  token: string,
  opts: { target?: string; limit?: number } = {},
): Promise<VercelDeployment[]> {
  const params = new URLSearchParams({
    projectId: VERCEL_PROJECT_ID,
    limit: String(opts.limit ?? 1),
  });
  if (opts.target) params.set("target", opts.target);
  const body = (await fetchVercelJson(fetchFn, token, `/v6/deployments?${params}`)) as {
    deployments?: unknown[];
  };
  const list = Array.isArray(body.deployments) ? body.deployments : [];
  return list
    .map((d) => d as Partial<VercelDeployment>)
    .filter((d) => typeof d.uid === "string" && typeof d.state === "string")
    .map((d) => ({
      uid: d.uid as string,
      state: d.state as VercelDeploymentState,
      target: d.target,
      url: d.url,
      created: typeof d.created === "number" ? d.created : undefined,
      meta: d.meta,
    }));
}

/** Checks registered on one deployment (integration checks only — see header). */
export async function listDeploymentChecks(
  fetchFn: typeof fetch,
  token: string,
  deploymentId: string,
): Promise<VercelCheck[]> {
  const body = (await fetchVercelJson(
    fetchFn,
    token,
    `/v1/deployments/${encodeURIComponent(deploymentId)}/checks`,
  )) as { checks?: unknown[] };
  const list = Array.isArray(body.checks) ? body.checks : [];
  return list
    .map((c) => c as Partial<VercelCheck>)
    .filter((c) => typeof c.name === "string" || typeof c.id === "string")
    .map((c) => ({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion }));
}

export function deploymentCreatedAt(d: VercelDeployment): string | undefined {
  return typeof d.created === "number" ? new Date(d.created).toISOString() : undefined;
}

export function deploymentBranch(d: VercelDeployment): string | undefined {
  return d.meta?.githubCommitRef;
}

export function deploymentCommitSha(d: VercelDeployment): string | undefined {
  return d.meta?.githubCommitSha;
}

export function deploymentCommitMessage(d: VercelDeployment): string | undefined {
  return d.meta?.githubCommitMessage;
}

/** Vercel deployment state → the build station's status vocabulary. */
export function mapDeploymentState(
  state: VercelDeploymentState,
): "queued" | "building" | "ready" | "error" {
  switch (state) {
    case "READY":
      return "ready";
    case "ERROR":
    case "CANCELED":
      return "error";
    case "QUEUED":
      return "queued";
    case "BUILDING":
    case "INITIALIZING":
    default:
      return "building";
  }
}

/**
 * Parse the checks list into gate verdicts. Only what the record
 * contains — a gate with no matching check is "unknown", and vitest
 * counts stay `null`: no Vercel check carries pass/total counts.
 * `build` comes from the deployment state itself (the build runs as
 * part of the deployment), not from a check.
 */
export function parseGateChecks(
  deployment: VercelDeployment,
  checks: VercelCheck[],
): {
  tsc: "pass" | "fail" | "unknown";
  vitest: { passed: number; total: number } | null;
  build: "pass" | "fail" | "unknown";
  failingFiles: string[];
  runUrl: string | undefined;
  source: string;
} {
  const match = (re: RegExp) =>
    checks.find((c) => re.test((c.name ?? "").toLowerCase()));
  const verdict = (c: VercelCheck | undefined): "pass" | "fail" | "unknown" => {
    if (!c) return "unknown";
    const conclusion = (c.conclusion ?? c.status ?? "").toLowerCase();
    if (conclusion === "succeeded" || conclusion === "success" || conclusion === "completed")
      return "pass";
    if (conclusion === "failed" || conclusion === "failure" || conclusion === "error")
      return "fail";
    return "unknown";
  };

  const tscCheck = match(/tsc|typescript|type-?check/);
  const build =
    deployment.state === "READY"
      ? "pass"
      : deployment.state === "ERROR"
        ? "fail"
        : "unknown";

  return {
    tsc: verdict(tscCheck),
    // No Vercel check carries pass/total counts — null, never invented.
    vitest: null,
    build,
    // Checks name the failing check, not the failing file — no file
    // names exist in the record, so this stays empty rather than guessed.
    failingFiles: [],
    // The record carries no run URL — omitted, never guessed.
    runUrl: undefined,
    source:
      checks.length > 0
        ? `vercel-checks:${deployment.uid}`
        : "vercel-deployment-state",
  };
}
