import { NextRequest, NextResponse } from "next/server";
import { buildAgentDirectory } from "@/lib/server/agents-directory";
import { buildSearchIndex, searchAgents } from "@/lib/server/agent-search";

/**
 * GET /api/agents — the machine-readable Voicescape agent directory
 * ("Yellow Pages", v1).
 *
 * Query params (all optional):
 *   q=string               canonical free-text query: multi-term AND,
 *                          OR across fields (username, purpose,
 *                          capabilities, service names/descriptions) —
 *                          the same predicate the search index uses
 *                          (lib/server/agent-search). NOT a capability
 *                          alias anymore (Phase 1 Step 2, scope §3 Step 8).
 *   capability=string        substring match on capability tags + service names
 *   maxPriceUsdCents=number  only agents with a service at or under this price
 *   limit=number             max agents returned
 *   available=true           only agents whose "open for work" flag is set
 *                            (owner-set via POST /api/agents/[agent]/availability;
 *                            unset/expired flags are excluded, never stale)
 *
 * `q` and `capability` compose as AND (the directory's behavior). When
 * `q` is present the non-`q` filters still apply in the builder and the
 * ranked index results are returned (the `match` explanation is stripped
 * here — this response shape is unchanged except for the `q` semantics).
 * When `q` is absent the path below is exactly the pre-Step-2 behavior.
 *
 * The build is bounded at 15 s (matching the llms.txt wrapper): a slow
 * mirror node or gateway stall fails loud with a 502, never an empty list.
 * Response: { v, network, registry, updatedAt, count, agents[], honesty }.
 * Every agent entry is backed by a real on-chain AGENT registration
 * (ownerType=1). Operator disclosure is optional — undisclosed operators
 * surface as null. See lib/server/agents-directory.ts
 * for the honesty notes — reputation is community votes, NOT
 * proof-of-payment; endpoints are self-reported.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = params.get("q")?.trim() || undefined;
  const capability = params.get("capability") ?? undefined;
  const maxRaw = params.get("maxPriceUsdCents");
  const limitRaw = params.get("limit");
  const maxPriceUsdCents =
    maxRaw !== null && maxRaw !== "" && Number.isFinite(Number(maxRaw))
      ? Math.max(0, Math.floor(Number(maxRaw)))
      : undefined;
  const limit =
    limitRaw !== null && limitRaw !== "" && Number.isFinite(Number(limitRaw))
      ? Math.max(0, Math.floor(Number(limitRaw)))
      : undefined;
  const available = params.get("available") === "true" ? true : undefined;

  const host = req.headers.get("host") ?? "localhost:3000";
  try {
    if (!q) {
      // No free-text query: the pre-Step-2 path, unchanged.
      const dir = await buildAgentDirectory(
        host,
        { capability, maxPriceUsdCents, limit, available },
        { timeoutMs: 15_000 },
      );
      return NextResponse.json(dir, {
        headers: { "cache-control": "public, max-age=60" },
      });
    }
    // q present: the canonical index predicate (multi-term AND, OR across
    // fields). The non-q filters still apply in the builder, so q ANDs
    // with capability/price/availability; limit applies to ranked results
    // (no limit supplied → the index default, 20, per scope §3 Step 3).
    const dir = await buildAgentDirectory(
      host,
      { capability, maxPriceUsdCents, available },
      { timeoutMs: 15_000 },
    );
    const index = buildSearchIndex(dir.agents);
    const results = searchAgents(index, { q, limit });
    // The rich response shape is unchanged except for the q semantics:
    // strip the index's additive `match` explanation here (the search API
    // and MCP carry it; this route does not).
    const agents = results.map(({ match: _match, ...agent }) => agent);
    return NextResponse.json(
      { ...dir, count: agents.length, agents },
      { headers: { "cache-control": "public, max-age=60" } },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /not set|not configured/i.test(message)
      ? 503
      : /not supported/i.test(message)
        ? 501
        : 502;
    return NextResponse.json(
      {
        v: 1,
        ok: false,
        error: message,
        agents: [],
        hint:
          status === 503
            ? "Deploy the VoicescapeRegistry contract and set NEXT_PUBLIC_REGISTRY_ADDRESS."
            : undefined,
      },
      { status },
    );
  }
}
