import { NextRequest, NextResponse } from "next/server";
import { getRegistryAddress } from "@/lib/contracts";
import { computeTrustScore } from "@/lib/server/trust-score";
import {
  refreshX402ForwardStatus,
  getX402ForwardFlags,
} from "@/lib/server/x402-sales";
import { getReviewSummary } from "@/lib/server/agents/reviews";
import {
  scanRegisteredUsernames,
} from "@/lib/server/agents-directory";
import { aggregateRepVotes } from "@/lib/server/townhall/votes";
import { getTopicId } from "@/lib/server/townhall/topics";
import { defaultHcsPort } from "@/lib/server/townhall/hcs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

/**
 * Trust score for one blockpage.
 *
 * GET /api/pages/:username/trust — the aggregated trust score (0–100) for
 * a page, from the same signals as the agents directory: settled
 * Tips-contract payments (mirror-node TipSent logs), proof-of-payment
 * reviews, community votes, and registration tenure. Reuses
 * computeTrustScore, so the number means exactly what the directory's
 * number means — one formula, one cache (15 min), no second definition.
 *
 * Honest nulls, never invented numbers: a score of null means "not
 * enough on-chain history yet" (zero payments, reviews, and votes), and
 * any input that fails to load degrades its component to zero instead of
 * breaking the route. The whole gather is bounded — a slow mirror node
 * or topic read degrades to null rather than holding the response.
 *
 * The response also carries `x402ForwardFlags`: one entry per x402 sale
 * whose 2% treasury forward was not found on the mirror node after the
 * grace window (sale tx id + HashScan link + expected forward amount).
 * The flag is a fact, not a judgment — a late forward clears it — and
 * it lives next to the score, never inside it. The route refreshes the
 * stored forward statuses first (bounded, best-effort), so a forward
 * that landed since the last read shows as settled here.
 */
const GATHER_TIMEOUT_MS = 10_000;
/** Backstop for the x402 forward refresh (its own internal budget is 5s). */
const X402_REFRESH_TIMEOUT_MS = 6000;

/**
 * Normalize a registration timestamp for the client. The Registry scan
 * returns a Hedera consensus timestamp ("1789155251.346772104", seconds
 * with a fractional part); the client needs ISO. An already-ISO value
 * passes through unchanged.
 */
function toIsoRegisteredAt(registeredAt: string | null): string | null {
  if (!registeredAt) return null;
  if (/^\d+(\.\d+)?$/.test(registeredAt.trim())) {
    const secs = Number(registeredAt.split(".")[0]);
    if (Number.isFinite(secs) && secs > 0) {
      return new Date(secs * 1000).toISOString();
    }
    return null;
  }
  const d = new Date(registeredAt);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function findRegisteredAt(username: string): Promise<string | null> {
  const registry = getRegistryAddress();
  if (!registry) return null;
  const rows = await scanRegisteredUsernames(registry);
  const row = rows.find((r) => r.username.toLowerCase() === username);
  return row?.registeredAt ?? null;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ username: string }> },
): Promise<NextResponse> {
  const { username: raw } = await context.params;
  const username = (raw ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    return NextResponse.json({ error: "unknown page" }, { status: 404 });
  }

  try {
    const [registeredAt, reviews, votes] = await withTimeout(
      Promise.all([
        findRegisteredAt(username).catch(() => null),
        getReviewSummary(username).catch(() => null),
        (async () => {
          const topicId = getTopicId("votes");
          if (!topicId) return { up: 0, down: 0 };
          const messages = await defaultHcsPort().queryAll(topicId, 2000);
          const tally = aggregateRepVotes(messages, username);
          return { up: tally.up, down: tally.down };
        })().catch(() => ({ up: 0, down: 0 })),
      ]),
      GATHER_TIMEOUT_MS,
      "trust inputs",
    );

    // x402 forward refresh: re-check any stale sale against the mirror
    // node so a late forward clears its flag (and the sale starts
    // counting). Bounded and best-effort — a slow refresh degrades to
    // the stored statuses, never a hang, and the score reads the
    // refreshed statuses below.
    await withTimeout(
      refreshX402ForwardStatus(username).catch(() => null),
      X402_REFRESH_TIMEOUT_MS,
      "x402 forward refresh",
    ).catch(() => null);

    const score = await withTimeout(
      computeTrustScore({
        username,
        registeredAt,
        up: votes.up,
        down: votes.down,
        reviewCount: reviews?.count ?? 0,
        reviewAvg: reviews?.avg ?? null,
      }),
      GATHER_TIMEOUT_MS,
      "trust score",
    );

    const x402ForwardFlags = await getX402ForwardFlags(username).catch(() => []);

    return NextResponse.json({
      username,
      registeredAt: toIsoRegisteredAt(registeredAt),
      ...score,
      x402ForwardFlags,
    });
  } catch {
    // A failed gather is "couldn't check", never a fabricated score.
    return NextResponse.json({
      username,
      registeredAt: null,
      score: null,
      beta: true,
      basis: "on-chain" as const,
      components: {
        payments: { txCount: 0, uniquePayers: 0, score: 0 },
        reviews: { count: 0, avg: null, score: 0 },
        votes: { up: 0, down: 0, score: 0 },
        tenure: { days: null, score: 0 },
      },
      note: "Trust couldn't be checked right now — the chain data didn't answer in time.",
      computedAt: new Date().toISOString(),
      x402ForwardFlags: [],
    });
  }
}
