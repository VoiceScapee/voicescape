import { NextRequest, NextResponse } from "next/server";
import { getActiveChain } from "@/lib/chains";
import { getRegistryAddress } from "@/lib/contracts";
import {
  buildDomainRegistrationFile,
  formatAgentRegistry,
} from "@/lib/erc8004";
import { siteUrl } from "@/lib/seo";
import { buildAgentDirectoryDetailed } from "@/lib/server/agents-directory";
import {
  DIRECTORY_CACHE_RETAIN_MS,
  readCachedDirectory,
} from "@/lib/server/directory-cache";
import { ipGate } from "@/lib/server/rate-limit";

/**
 * GET /.well-known/agent-registration.json — endpoint-domain verification
 * file (EIP-8004 §Endpoint Domain Verification, optional).
 *
 * An agent MAY prove control of an HTTPS endpoint-domain by publishing
 * this file containing at least a `registrations` list; a reader MAY
 * treat the endpoint-domain as verified when the file is reachable over
 * HTTPS and includes a `registrations` entry whose agentRegistry and
 * agentId match the on-chain agent. This file lists every AGENT
 * registration on the domain (ownerType AGENT, from the canonical agent
 * directory), each entry bound to its full per-agent registration file
 * at /<username>/agent-registration.json.
 *
 * Human blockpages are NOT listed here — the domain file lists the
 * domain's agents. Each registered page still serves its own
 * per-agent file, human or agent.
 *
 * Source + honesty, mirroring GET /api/agents/directory:
 *  - Shared KV cache (`agents:directory:v2`, <15 min fresh, <24 h
 *    served as explicit `stale: true`) first — the same build the
 *    directory serves, so the two can never drift apart.
 *  - No usable cache: a live directory build, bounded at 15 s. A
 *    complete build serves; an incomplete one serves flagged
 *    `partial: true` with its error; a failed build with no cache is a
 *    loud 502, never an empty list. This route never writes the shared
 *    cache — that stays the directory route's job.
 *  - Public, unauthenticated, cacheable. No secrets, no chain writes,
 *    no credential issuance, no feedback registry.
 */
export const runtime = "nodejs";

/** Freshness window for the shared directory cache (same as /api/agents). */
const DIRECTORY_CACHE_TTL_MS = 15 * 60_000;

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "well-known-agent-registration",
    "IP_RATE_LIMIT_AGENT_REGISTRATION",
    60,
    "too many directory requests from this network — try again later",
  );
  if (gated) return gated;

  const registryEvm = getRegistryAddress();
  if (!registryEvm) {
    return NextResponse.json(
      { ok: false, error: "registry unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  const agentRegistry = formatAgentRegistry(
    getActiveChain().chainId,
    registryEvm,
  );
  const origin = siteUrl();
  const jsonHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=3600",
  };

  const cached = await readCachedDirectory();
  const cachedAgeMs = cached ? Date.now() - cached.storedAt : Number.POSITIVE_INFINITY;
  if (cached && cachedAgeMs < DIRECTORY_CACHE_TTL_MS) {
    return NextResponse.json(
      buildDomainRegistrationFile(
        cached.dir.agents.map((a) => ({
          username: a.username,
          agentRegistry,
          origin,
        })),
        { origin, stale: false, partial: false },
      ),
      { headers: jsonHeaders },
    );
  }
  const cacheRetainable = cached !== null && cachedAgeMs < DIRECTORY_CACHE_RETAIN_MS;

  const host = req.headers.get("host") ?? "localhost:3000";
  try {
    const { dir, complete, resolveErrors } = await buildAgentDirectoryDetailed(
      host,
      {},
      { timeoutMs: 15_000 },
    );
    if (!complete) {
      const message = `agent directory build incomplete: ${resolveErrors
        .map((e) => `${e.username} (${e.reason})`)
        .join("; ")}`;
      console.error(`[well-known/agent-registration] ${message}`);
      if (cacheRetainable && cached) {
        return NextResponse.json(
          buildDomainRegistrationFile(
            cached.dir.agents.map((a) => ({
              username: a.username,
              agentRegistry,
              origin,
            })),
            { origin, stale: true, partial: false, error: message },
          ),
          { headers: jsonHeaders },
        );
      }
      return NextResponse.json(
        buildDomainRegistrationFile(
          dir.agents.map((a) => ({
            username: a.username,
            agentRegistry,
            origin,
          })),
          { origin, stale: false, partial: true, error: message },
        ),
        { headers: jsonHeaders },
      );
    }
    return NextResponse.json(
      buildDomainRegistrationFile(
        dir.agents.map((a) => ({
          username: a.username,
          agentRegistry,
          origin,
        })),
        { origin, stale: false, partial: false },
      ),
      { headers: jsonHeaders },
    );
  } catch (e) {
    console.error("[well-known/agent-registration] directory build failed", e);
    if (cacheRetainable && cached) {
      return NextResponse.json(
        buildDomainRegistrationFile(
          cached.dir.agents.map((a) => ({
            username: a.username,
            agentRegistry,
            origin,
          })),
          {
            origin,
            stale: true,
            partial: false,
            error: "live directory build failed — serving retained cached build",
          },
        ),
        { headers: jsonHeaders },
      );
    }
    return NextResponse.json(
      { ok: false, error: "agent directory unavailable — try again in a moment", registrations: [] },
      { status: 502 },
    );
  }
}
