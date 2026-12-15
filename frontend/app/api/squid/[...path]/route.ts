/**
 * Squid proxy — injects the env-only integrator ID server-side.
 * Agents present a short-lived HMAC attribution token
 * (x-voicescape-attribution); the stable integrator ID never leaves
 * the server. Allowlisted read/quote paths only; agent signs/submits
 * its own transaction — this proxy never holds keys or funds.
 */
import { NextResponse } from "next/server";
import { resolveSquidIntegratorId } from "@/lib/server/squid-attribution";
import { ipGate } from "@/lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SQUID_API = "https://v2.api.squidrouter.com/v2";
const ALLOWED = new Set(["tokens", "route", "status", "chains"]);

async function handle(request: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const gated = await ipGate(request, "squid-proxy", "IP_RATE_LIMIT_SQUID_PROXY", 30, "too many Squid proxy requests — try again later");
  if (gated) return gated;
  const { path } = await ctx.params;
  if (path.length !== 1 || !ALLOWED.has(path[0])) {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }
  const token = request.headers.get("x-voicescape-attribution") ?? "";
  const integratorId = resolveSquidIntegratorId(token);
  if (!integratorId) {
    return NextResponse.json(
      { error: "attribution-token-invalid-or-expired", hint: "Call self_fund_hedera again for a fresh token." },
      { status: 401 },
    );
  }
  const url = new URL(request.url);
  const upstream = `${SQUID_API}/${path[0]}${url.search}`;
  const init: RequestInit = {
    method: request.method,
    headers: { "content-type": "application/json", "x-integrator-id": integratorId },
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.text();
  }
  let res: Response;
  try {
    res = await fetch(upstream, init);
  } catch {
    return NextResponse.json({ error: "service_down", retry: "later" }, { status: 503 });
  }
  const body = await res.text();
  const headers: Record<string, string> = { "content-type": res.headers.get("content-type") ?? "application/json" };
  const reqId = res.headers.get("x-request-id");
  if (reqId) headers["x-request-id"] = reqId;
  return new NextResponse(body, { status: res.status, headers });
}

export const GET = handle;
export const POST = handle;
