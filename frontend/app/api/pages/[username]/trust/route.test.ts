/**
 * GET /api/pages/:username/trust route tests.
 *
 * The route is a projection of the directory's trust formula onto one page:
 * it gathers registeredAt (Registry scan), reviews, and votes, then calls
 * the same computeTrustScore the directory uses — one formula, one cache.
 * The mirror-node fetch is never hit here: the server modules are stubbed.
 * A failed gather degrades to an honest null score, never a fabricated one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { computeTrustScore } from "@/lib/server/trust-score";
import { getReviewSummary } from "@/lib/server/agents/reviews";
import { scanRegisteredUsernames } from "@/lib/server/agents-directory";
import { aggregateRepVotes } from "@/lib/server/townhall/votes";
import { getTopicId } from "@/lib/server/townhall/topics";
import { defaultHcsPort } from "@/lib/server/townhall/hcs";

vi.mock("@/lib/server/trust-score", () => ({ computeTrustScore: vi.fn() }));
vi.mock("@/lib/server/agents/reviews", () => ({ getReviewSummary: vi.fn() }));
vi.mock("@/lib/server/agents-directory", () => ({
  scanRegisteredUsernames: vi.fn(),
}));
vi.mock("@/lib/server/townhall/votes", () => ({ aggregateRepVotes: vi.fn() }));
vi.mock("@/lib/server/townhall/topics", () => ({ getTopicId: vi.fn() }));
vi.mock("@/lib/server/townhall/hcs", () => ({ defaultHcsPort: vi.fn() }));

import { GET, toIsoRegisteredAt } from "./route";

const USERNAME = "user-10424063";
const REGISTERED_AT = "2026-09-11T19:34:00.000Z";

const SCORE = {
  score: 42,
  beta: true,
  basis: "on-chain" as const,
  components: {
    payments: { txCount: 17, uniquePayers: 3, score: 12 },
    reviews: { count: 0, avg: null, score: 0 },
    votes: { up: 0, down: 0, score: 0 },
    tenure: { days: 86, score: 2 },
  },
  note: null,
  computedAt: "2026-12-06T12:00:00.000Z",
};

function call(username: string) {
  return GET(new NextRequest(`http://localhost/api/pages/${username}/trust`), {
    params: Promise.resolve({ username }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(scanRegisteredUsernames).mockResolvedValue([
    { username: USERNAME, registeredAt: REGISTERED_AT },
  ]);
  vi.mocked(getReviewSummary).mockResolvedValue(null);
  vi.mocked(getTopicId).mockReturnValue("0.0.10977494");
  const queryAll = vi.fn().mockResolvedValue([]);
  vi.mocked(defaultHcsPort).mockReturnValue({ queryAll } as unknown as ReturnType<
    typeof defaultHcsPort
  >);
  vi.mocked(aggregateRepVotes).mockReturnValue({
    up: 0,
    down: 0,
    score: 0,
    myVote: null,
  });
  vi.mocked(computeTrustScore).mockResolvedValue(SCORE);
});

describe("GET /api/pages/:username/trust", () => {
  it("returns the directory's score for the page, with its registration date", async () => {
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      username: USERNAME,
      registeredAt: REGISTERED_AT,
      score: 42,
      beta: true,
    });
    expect(vi.mocked(computeTrustScore)).toHaveBeenCalledWith({
      username: USERNAME,
      registeredAt: REGISTERED_AT,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
  });

  it("degrades to an honest null when the score cannot be computed", async () => {
    vi.mocked(computeTrustScore).mockRejectedValue(new Error("mirror down"));
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.score).toBeNull();
    expect(typeof body.note).toBe("string");
    expect(body.components.payments.txCount).toBe(0);
  });

  it("counts zero votes when the votes topic is unconfigured", async () => {
    vi.mocked(getTopicId).mockReturnValue(null);
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    expect(vi.mocked(aggregateRepVotes)).not.toHaveBeenCalled();
    expect(vi.mocked(computeTrustScore)).toHaveBeenCalledWith(
      expect.objectContaining({ up: 0, down: 0 }),
    );
  });

  it("rejects a malformed username with 404", async () => {
    const res = await call("!!");
    expect(res.status).toBe(404);
    expect(vi.mocked(computeTrustScore)).not.toHaveBeenCalled();
  });
});

describe("toIsoRegisteredAt", () => {
  it("converts a Hedera consensus timestamp (seconds) to ISO", () => {
    expect(toIsoRegisteredAt("1789155251.346772104")).toBe("2026-09-11T19:34:11.000Z");
  });

  it("passes an ISO value through unchanged", () => {
    expect(toIsoRegisteredAt("2026-09-11T19:34:00.000Z")).toBe("2026-09-11T19:34:00.000Z");
  });

  it("returns null for null and garbage", () => {
    expect(toIsoRegisteredAt(null)).toBeNull();
    expect(toIsoRegisteredAt("not-a-date")).toBeNull();
  });
});
