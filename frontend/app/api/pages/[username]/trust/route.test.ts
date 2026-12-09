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
import {
  refreshX402ForwardStatus,
  getX402ForwardFlags,
} from "@/lib/server/x402-sales";
import { getReviewSummary } from "@/lib/server/agents/reviews";
import { scanRegisteredUsernames } from "@/lib/server/agents-directory";
import { aggregateRepVotes } from "@/lib/server/townhall/votes";
import { getTopicId } from "@/lib/server/townhall/topics";
import { defaultHcsPort } from "@/lib/server/townhall/hcs";

vi.mock("@/lib/server/trust-score", () => ({ computeTrustScore: vi.fn() }));
vi.mock("@/lib/server/x402-sales", () => ({
  refreshX402ForwardStatus: vi.fn(),
  getX402ForwardFlags: vi.fn(),
}));
vi.mock("@/lib/server/agents/reviews", () => ({ getReviewSummary: vi.fn() }));
vi.mock("@/lib/server/agents-directory", () => ({
  scanRegisteredUsernames: vi.fn(),
}));
vi.mock("@/lib/server/townhall/votes", () => ({ aggregateRepVotes: vi.fn() }));
vi.mock("@/lib/server/townhall/topics", () => ({ getTopicId: vi.fn() }));
vi.mock("@/lib/server/townhall/hcs", () => ({ defaultHcsPort: vi.fn() }));

import { GET } from "./route";

const USERNAME = "user-10424063";
const REGISTERED_AT = "1789155251.346772104";
const REGISTERED_AT_ISO = "2026-09-11T19:34:11.000Z";

const SCORE = {
  score: 42,
  beta: true,
  basis: "on-chain" as const,
  paymentsVerified: true,
  washFlag: false,
  selfTips: 0,
  selfTipShare: null,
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
  vi.mocked(refreshX402ForwardStatus).mockResolvedValue([]);
  vi.mocked(getX402ForwardFlags).mockResolvedValue([]);
});

describe("GET /api/pages/:username/trust", () => {
  it("returns the directory's score for the page, with its registration date", async () => {
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      username: USERNAME,
      registeredAt: REGISTERED_AT_ISO,
      score: 42,
      beta: true,
      paymentsVerified: true,
      washFlag: false,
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

  it("404s an unregistered username instead of a 200 false zero", async () => {
    // The Registry scan succeeded and this page is not on it — there is
    // no page to score, so "founder" (the founder page is
    // user-10424063) must not come back as score null / payments 0/0.
    vi.mocked(scanRegisteredUsernames).mockResolvedValue([]);
    const res = await call("founder");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/unknown page/i);
    expect(vi.mocked(computeTrustScore)).not.toHaveBeenCalled();
  });

  it("degrades instead of 404ing when the Registry scan itself fails", async () => {
    // Unknown, not unregistered: a mirror outage must not 404 every page.
    vi.mocked(scanRegisteredUsernames).mockRejectedValue(new Error("mirror down"));
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.registeredAt).toBeNull();
    expect(body.score).toBe(42);
    expect(vi.mocked(computeTrustScore)).toHaveBeenCalledWith(
      expect.objectContaining({ registeredAt: null }),
    );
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

  it("carries the missing-forward flags next to the score, never inside it", async () => {
    const flag = {
      saleTx: "0.0.10571514@1727777800.123456789",
      saleHashscan: "https://hashscan.io/mainnet/transaction/0.0.10571514@1727777800.123456789",
      paidAmountDisplay: "10 HBAR",
      expectedForwardDisplay: "0.2 HBAR",
      saleAtMs: 1_727_778_000_000,
      verifyUrl: "/api/x402/verify-forward?paymentTx=0.0.10571514%401727777800.123456789",
    };
    vi.mocked(getX402ForwardFlags).mockResolvedValue([flag]);
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.x402ForwardFlags).toEqual([flag]);
    // The score itself is untouched by the flags.
    expect(body.score).toBe(42);
    expect(vi.mocked(refreshX402ForwardStatus)).toHaveBeenCalledWith(USERNAME);
  });

  it("degrades missing-forward flags to [] when the flags read fails", async () => {
    vi.mocked(getX402ForwardFlags).mockRejectedValue(new Error("store down"));
    const res = await call(USERNAME);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.x402ForwardFlags).toEqual([]);
    expect(body.score).toBe(42);
  });
});
