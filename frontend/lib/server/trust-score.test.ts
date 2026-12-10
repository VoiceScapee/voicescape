/**
 * Trust-score unit tests. The scoring formula is pure and deterministic —
 * these tests pin it. Network is never touched: fetchPaymentStats takes an
 * injected fetch implementation, and computeTrustScore's payment leg is
 * exercised through a mocked fetch.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ethers } from "ethers";
import { getKvStore } from "./store";
import { recordX402Sale, refreshX402ForwardStatus } from "./x402-sales";
import { tradeReceiptsHbarToKey, TRADE_RECEIPT_TTL_MS } from "./trade-receipts";
import {
  paymentComponentScore,
  reviewComponentScore,
  voteComponentScore,
  tenureComponentScore,
  tenureDays,
  combineTrustScore,
  fetchPaymentStats,
  fetchPaymentStatsDetailed,
  computeTrustScore,
  clearTrustCache,
  TRUST_WEIGHTS,
} from "./trust-score";

beforeEach(() => {
  clearTrustCache();
  vi.unstubAllGlobals();
});

describe("paymentComponentScore", () => {
  it("sybil-awareness: many unique payers outrank many txs from one payer", () => {
    const concentrated = paymentComponentScore(10, 1);
    const distributed = paymentComponentScore(3, 3);
    expect(distributed).toBeGreaterThan(concentrated);
  });

  it("saturates at 1 for large volume", () => {
    expect(paymentComponentScore(1000, 1000)).toBe(1);
  });

  it("is 0 with no activity", () => {
    expect(paymentComponentScore(0, 0)).toBe(0);
  });

  it("unique payers dominate raw count", () => {
    // 10 unique payers, 10 txs vs 1 payer, 10 txs
    const wide = paymentComponentScore(10, 10);
    const narrow = paymentComponentScore(10, 1);
    expect(wide).toBeGreaterThan(narrow);
    // wide = 0.7*1 + 0.3*0.4 = 0.82 ; narrow = 0.7*0.1 + 0.3*0.4 = 0.19
    expect(wide).toBeCloseTo(0.82, 6);
    expect(narrow).toBeCloseTo(0.19, 6);
  });
});

describe("reviewComponentScore", () => {
  it("is 0 with no reviews or null avg", () => {
    expect(reviewComponentScore(0, null)).toBe(0);
    expect(reviewComponentScore(0, 4.5)).toBe(0);
    expect(reviewComponentScore(5, null)).toBe(0);
  });

  it("perfect score needs 5 stars and 10+ reviews", () => {
    expect(reviewComponentScore(10, 5)).toBe(1);
  });

  it("blends rating and count", () => {
    // 1 five-star review: 0.6*1 + 0.4*0.1 = 0.64
    expect(reviewComponentScore(1, 5)).toBeCloseTo(0.64, 6);
    // 10 three-star reviews: 0.6*0.6 + 0.4*1 = 0.76
    expect(reviewComponentScore(10, 3)).toBeCloseTo(0.76, 6);
  });
});

describe("voteComponentScore", () => {
  it("is 0 with no votes", () => {
    expect(voteComponentScore(0, 0)).toBe(0);
  });

  it("scales with vote volume", () => {
    // 10 up, 0 down: ratio 1.0 * min(1, 10/20) = 0.5
    expect(voteComponentScore(10, 0)).toBeCloseTo(0.5, 6);
    // 18 up, 2 down: 0.9 * 1 = 0.9
    expect(voteComponentScore(18, 2)).toBeCloseTo(0.9, 6);
  });

  it("downvotes drag the ratio", () => {
    expect(voteComponentScore(5, 5)).toBeCloseTo(0.5 * 0.5, 6);
  });
});

describe("tenureComponentScore / tenureDays", () => {
  const NOW = 1_790_000_000_000; // fixed "now" for determinism

  it("is 0 with no registration timestamp", () => {
    expect(tenureComponentScore(null, NOW)).toBe(0);
    expect(tenureDays(null, NOW)).toBeNull();
  });

  it("caps at one year", () => {
    const twoYearsAgo = `${Math.floor((NOW - 730 * 86_400_000) / 1000)}.000000000`;
    expect(tenureComponentScore(twoYearsAgo, NOW)).toBe(1);
    expect(tenureDays(twoYearsAgo, NOW)).toBe(730);
  });

  it("scales linearly within the first year", () => {
    const hundredDaysAgo = `${Math.floor((NOW - 100 * 86_400_000) / 1000)}.000000000`;
    expect(tenureComponentScore(hundredDaysAgo, NOW)).toBeCloseTo(100 / 365, 6);
  });

  it("rejects garbage timestamps", () => {
    expect(tenureComponentScore("not-a-time", NOW)).toBe(0);
    expect(tenureComponentScore("0.0", NOW)).toBe(0);
  });
});

describe("combineTrustScore", () => {
  it("weights sum to 1", () => {
    const sum =
      TRUST_WEIGHTS.payments + TRUST_WEIGHTS.reviews + TRUST_WEIGHTS.votes + TRUST_WEIGHTS.tenure;
    expect(sum).toBeCloseTo(1, 10);
  });

  it("all-zero components give 0", () => {
    expect(
      combineTrustScore({ paymentScore: 0, reviewScore: 0, voteScore: 0, tenureScore: 0 }),
    ).toBe(0);
  });

  it("all-max components give 100", () => {
    expect(
      combineTrustScore({ paymentScore: 1, reviewScore: 1, voteScore: 1, tenureScore: 1 }),
    ).toBe(100);
  });

  it("clamps out-of-range inputs", () => {
    expect(
      combineTrustScore({ paymentScore: 2, reviewScore: 2, voteScore: 2, tenureScore: 2 }),
    ).toBe(100);
    expect(
      combineTrustScore({ paymentScore: -1, reviewScore: -1, voteScore: -1, tenureScore: -1 }),
    ).toBe(0);
  });

  it("documented example: solid agent lands in the 80s", () => {
    // 8 unique payers / 20 txs, 6 reviews avg 4.5, 15 up / 1 down, 200 days
    const score = combineTrustScore({
      paymentScore: paymentComponentScore(20, 8),
      reviewScore: reviewComponentScore(6, 4.5),
      voteScore: voteComponentScore(15, 1),
      tenureScore: 200 / 365,
    });
    // 0.4*0.80 + 0.3*0.78 + 0.2*0.75 + 0.1*0.548 = 0.32+0.234+0.15+0.0548 = 0.7588 -> 76
    expect(score).toBe(76);
  });
});

describe("fetchPaymentStats", () => {
  const payerA = "0x" + "11".repeat(20);
  const payerB = "0x" + "22".repeat(20);
  const topicFor = (addr: string) => "0x" + "00".repeat(12) + addr.slice(2);

  function mockFetch(pages: Array<{ logs: Array<{ topics: string[]; data: string }>; next?: string | null }>) {
    let calls = 0;
    const impl = vi.fn(async () => {
      const page = pages[Math.min(calls, pages.length - 1)];
      calls += 1;
      return {
        ok: true,
        json: async () => ({ logs: page.logs, links: { next: page.next ?? null } }),
      } as unknown as Response;
    });
    return { impl, calls: () => calls };
  }

  const logFor = (payer: string, username = "someagent") => ({
    topics: [
      ethers.id("TipSent(string,address,address,uint256,uint256)"),
      ethers.keccak256(ethers.toUtf8Bytes(username)),
      topicFor(payer),
    ],
    data: "0x" + "00".repeat(64), // amount + fee (not needed for counting)
  });

  it("counts txs and unique payers across pages", async () => {
    const { impl } = mockFetch([
      { logs: [logFor(payerA), logFor(payerB), logFor(payerA)], next: "/page2" },
      { logs: [logFor(payerB)], next: null },
    ]);
    const stats = await fetchPaymentStats("someagent", impl as unknown as typeof fetch);
    expect(stats.txCount).toBe(4);
    expect(stats.uniquePayers).toBe(2);
  });

  it("returns zeros when there are no logs", async () => {
    const { impl } = mockFetch([{ logs: [], next: null }]);
    const stats = await fetchPaymentStats("newagent", impl as unknown as typeof fetch);
    expect(stats).toEqual({ txCount: 0, uniquePayers: 0 });
  });

  it("skips malformed logs instead of crashing", async () => {
    const { impl } = mockFetch([{ logs: [{ topics: ["0x1234"], data: "0x" }], next: null }]);
    const stats = await fetchPaymentStats("someagent", impl as unknown as typeof fetch);
    expect(stats).toEqual({ txCount: 0, uniquePayers: 0 });
  });

  it("filters by event signature and username topic in code", async () => {
    const otherUserTopic = ethers.keccak256(ethers.toUtf8Bytes("otheragent"));
    const otherEventLog = {
      topics: ["0x" + "cc".repeat(32), "0x" + "bb".repeat(32), topicFor(payerA)],
      data: "0x" + "00".repeat(64),
    };
    const otherUserLog = {
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        otherUserTopic,
        topicFor(payerA),
      ],
      data: "0x" + "00".repeat(64),
    };
    const { impl } = mockFetch([
      { logs: [logFor(payerA), otherEventLog, otherUserLog], next: null },
    ]);
    const stats = await fetchPaymentStats("someagent", impl as unknown as typeof fetch);
    // only the one genuine TipSent-for-someagent log counts
    expect(stats).toEqual({ txCount: 1, uniquePayers: 1 });
  });

  it("excludes self-tips from the counts but keeps them in the detail", async () => {
    // Brandon, Dec 9 2026: a self-tip is not signal. Two self-tips + one
    // genuine tip -> txCount 1, one payer, selfTips 2, share 2/3.
    const self = payerA;
    const recipient = "0x" + "33".repeat(20);
    const tipLog = (payer: string, to: string) => ({
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes("someagent")),
        topicFor(payer),
        topicFor(to),
      ],
      data: "0x" + "00".repeat(64),
    });
    const { impl } = mockFetch([
      { logs: [tipLog(self, self), tipLog(self, self), tipLog(payerB, recipient)], next: null },
    ]);
    const detailed = await fetchPaymentStatsDetailed("someagent", impl as unknown as typeof fetch);
    expect(detailed.txCount).toBe(1);
    expect(detailed.uniquePayers).toBe(1);
    expect(detailed.payerAddresses).toEqual([payerB]);
    expect(detailed.selfTips).toBe(2);
    expect(detailed.selfTipShare).toBeCloseTo(2 / 3, 6);
  });

  it("shares one feed fetch across agents instead of re-paging per agent", async () => {
    // Directory-build-timeout fix (2026-11-29): the logs feed is global
    // (one feed, filtered per username in code), but every agent used
    // to page it separately — measured 3.9–6.9 s per agent, 8x redundant
    // work on a cold build. Two agents now cost one paging sequence.
    const { impl, calls } = mockFetch([
      { logs: [logFor(payerA, "someagent"), logFor(payerB, "otheragent")], next: "/page2" },
      { logs: [logFor(payerA, "someagent")], next: null },
    ]);
    const first = await fetchPaymentStats("someagent", impl as unknown as typeof fetch);
    expect(first).toEqual({ txCount: 2, uniquePayers: 1 });
    expect(calls()).toBe(2); // both pages, once
    const second = await fetchPaymentStats("otheragent", impl as unknown as typeof fetch);
    expect(second).toEqual({ txCount: 1, uniquePayers: 1 });
    expect(calls()).toBe(2); // still 2 — the second agent reused the feed
  });

  it("concurrent callers share one in-flight feed fetch", async () => {
    const { impl, calls } = mockFetch([
      { logs: [logFor(payerA, "someagent")], next: null },
    ]);
    const [a, b] = await Promise.all([
      fetchPaymentStats("someagent", impl as unknown as typeof fetch),
      fetchPaymentStats("someagent", impl as unknown as typeof fetch),
    ]);
    expect(a).toEqual({ txCount: 1, uniquePayers: 1 });
    expect(b).toEqual({ txCount: 1, uniquePayers: 1 });
    expect(calls()).toBe(1);
  });
});

describe("computeTrustScore", () => {
  const emptyFetch = async () =>
    ({ ok: true, json: async () => ({ logs: [], links: { next: null } }) }) as unknown as Response;

  it("returns null score with honest note when there is no signal at all", async () => {
    vi.stubGlobal("fetch", emptyFetch);
    const t = await computeTrustScore({
      username: "ghost",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.score).toBeNull();
    expect(t.basis).toBe("on-chain");
    expect(t.note).toMatch(/not enough data/i);
  });

  it("returns a null score with a payments-unverified marker instead of a deflated number when the mirror node is down", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    const t = await computeTrustScore({
      username: "ghost",
      registeredAt: null,
      up: 3,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    // Votes alone are a signal, but the payments leg could not be
    // checked — a number built on payments-at-0 would be a guess
    // presented as verified, so there is no score at all.
    expect(t.score).toBeNull();
    expect(t.components.payments.txCount).toBe(0);
    // ...but the outage is marked, never read as "no payments".
    expect(t.paymentsVerified).toBe(false);
    expect(t.note).toMatch(/payments could not be verified/i);
    expect(t.note).toMatch(/no score is shown/i);
  });

  it("marks payments verified when the mirror node answers", async () => {
    vi.stubGlobal("fetch", emptyFetch);
    const t = await computeTrustScore({
      username: "ghost",
      registeredAt: null,
      up: 3,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.paymentsVerified).toBe(true);
    expect(t.washFlag).toBe(false);
    expect(t.selfTips).toBe(0);
    expect(t.selfTipShare).toBeNull();
    expect(t.note).toMatch(/beta/i);
  });

  it('basis is "on-chain" when only payments and tenure contribute', async () => {
    const payer = "0x" + "11".repeat(20);
    const tipLog = {
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes("purechain")),
        "0x" + "00".repeat(12) + payer.slice(2),
        "0x" + "00".repeat(12) + "33".repeat(20),
      ],
      data: "0x" + "00".repeat(64),
    };
    vi.stubGlobal(
      "fetch",
      (async () => ({
        ok: true,
        json: async () => ({ logs: [tipLog], links: { next: null } }),
      })) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: "purechain",
      registeredAt: "1700000000.000000000",
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.basis).toBe("on-chain");
  });

  it('basis is "mixed" the moment a review or a vote contributes', async () => {
    vi.stubGlobal("fetch", emptyFetch);
    const withReview = await computeTrustScore({
      username: "mixedreview",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 1,
      reviewAvg: 5,
    });
    expect(withReview.basis).toBe("mixed");
    const withVote = await computeTrustScore({
      username: "mixedvote",
      registeredAt: null,
      up: 1,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(withVote.basis).toBe("mixed");
  });

  it("flags a wash pattern (>= 50% self-tips)", async () => {
    const self = "0x" + "11".repeat(20);
    const tipLog = (payer: string, to: string, username: string) => ({
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(username)),
        "0x" + "00".repeat(12) + payer.slice(2),
        "0x" + "00".repeat(12) + to.slice(2),
      ],
      data: "0x" + "00".repeat(64),
    });
    const stubWith = (logs: Array<ReturnType<typeof tipLog>>) =>
      (async () => ({
        ok: true,
        json: async () => ({ logs, links: { next: null } }),
      })) as unknown as typeof fetch;
    // 2 of 2 tips are self-tips -> flagged, share 1, and zero payment
    // signal: self-tips are excluded from the score (Brandon, Dec 9
    // 2026), so a page with only self-tips has no signal at all.
    vi.stubGlobal(
      "fetch",
      stubWith([tipLog(self, self, "washy"), tipLog(self, self, "washy")]),
    );
    const flagged = await computeTrustScore({
      username: "washy",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(flagged.washFlag).toBe(true);
    expect(flagged.selfTips).toBe(2);
    expect(flagged.selfTipShare).toBe(1);
    expect(flagged.components.payments.txCount).toBe(0);
    expect(flagged.components.payments.uniquePayers).toBe(0);
    expect(flagged.score).toBeNull();
  });

  it("does not flag below the 50% self-tip threshold", async () => {
    const self = "0x" + "11".repeat(20);
    const other = "0x" + "22".repeat(20);
    const recipient = "0x" + "33".repeat(20);
    const tipLog = (payer: string, to: string, username: string) => ({
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(username)),
        "0x" + "00".repeat(12) + payer.slice(2),
        "0x" + "00".repeat(12) + to.slice(2),
      ],
      data: "0x" + "00".repeat(64),
    });
    // 1 of 4 tips is a self-tip -> not flagged, share 0.25. The
    // self-tip is excluded from the scored counts (3 txs, 2 payers:
    // `other` twice + `self` paying the recipient once).
    vi.stubGlobal(
      "fetch",
      (async () => ({
        ok: true,
        json: async () => ({
          logs: [
            tipLog(self, self, "cleanish"),
            tipLog(other, recipient, "cleanish"),
            tipLog(other, recipient, "cleanish"),
            tipLog(self, recipient, "cleanish"),
          ],
          links: { next: null },
        }),
      })) as unknown as typeof fetch,
    );
    const clean = await computeTrustScore({
      username: "cleanish",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(clean.washFlag).toBe(false);
    expect(clean.selfTips).toBe(1);
    expect(clean.selfTipShare).toBe(0.25);
    expect(clean.components.payments.txCount).toBe(3);
    expect(clean.components.payments.uniquePayers).toBe(2);
  });

  it("self-tips are excluded from the score", async () => {
    // Brandon, Dec 9 2026: a self-tip is not signal. The same counts
    // (2 txs, 1 payer) score differently depending on whether the tips
    // are self-tips — the old "flag never changes the score" behavior
    // is retired with the flag-only design.
    const self = "0x" + "11".repeat(20);
    const recipient = "0x" + "33".repeat(20);
    const tipLog = (payer: string, to: string, username: string) => ({
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(username)),
        "0x" + "00".repeat(12) + payer.slice(2),
        "0x" + "00".repeat(12) + to.slice(2),
      ],
      data: "0x" + "00".repeat(64),
    });
    const stubWith = (logs: Array<ReturnType<typeof tipLog>>) =>
      (async () => ({
        ok: true,
        json: async () => ({ logs, links: { next: null } }),
      })) as unknown as typeof fetch;
    vi.stubGlobal(
      "fetch",
      stubWith([tipLog(self, self, "washy"), tipLog(self, self, "washy")]),
    );
    const flagged = await computeTrustScore({
      username: "washy",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(flagged.washFlag).toBe(true);
    expect(flagged.components.payments.txCount).toBe(0);
    expect(flagged.score).toBeNull();
    // Fresh feed for the second username (the shared feed cache is
    // cleared between tests by beforeEach).
    clearTrustCache();
    vi.stubGlobal(
      "fetch",
      stubWith([tipLog(self, recipient, "samecounts"), tipLog(self, recipient, "samecounts")]),
    );
    const sameCounts = await computeTrustScore({
      username: "samecounts",
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(sameCounts.washFlag).toBe(false);
    expect(sameCounts.components.payments.txCount).toBe(2);
    expect(sameCounts.score).toBe(4);
    expect(flagged.score).not.toBe(sameCounts.score);
  });

  it("founder shape: 13 self-tips of 17 score as 4 txs from 2 payers", async () => {
    // Live founder shape, Dec 9 2026 (mirror-node verified): 17 tips,
    // 13 self-tips, 4 non-self txs from 2 payers. Excluding the
    // self-tips drops the payments component to 0.7*(2/10)+0.3*(4/25)
    // = 0.188, and the total to 10 at ~88 days tenure (was 19).
    const self = "0x" + "11".repeat(20);
    const otherA = "0x" + "22".repeat(20);
    const otherB = "0x" + "44".repeat(20);
    const recipient = "0x" + "33".repeat(20);
    const tipLog = (payer: string, to: string, username: string) => ({
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(username)),
        "0x" + "00".repeat(12) + payer.slice(2),
        "0x" + "00".repeat(12) + to.slice(2),
      ],
      data: "0x" + "00".repeat(64),
    });
    const logs = [
      ...Array.from({ length: 13 }, () => tipLog(self, self, "founderish")),
      tipLog(otherA, recipient, "founderish"),
      tipLog(otherA, recipient, "founderish"),
      tipLog(otherB, recipient, "founderish"),
      tipLog(otherB, recipient, "founderish"),
    ];
    vi.stubGlobal(
      "fetch",
      (async () => ({
        ok: true,
        json: async () => ({ logs, links: { next: null } }),
      })) as unknown as typeof fetch,
    );
    const registeredAt = `${Math.floor((Date.now() - 88 * 86_400_000) / 1000)}.000000000`;
    const t = await computeTrustScore({
      username: "founderish",
      registeredAt,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(4);
    expect(t.components.payments.uniquePayers).toBe(2);
    expect(t.components.payments.score).toBeCloseTo(0.188, 6);
    expect(t.selfTips).toBe(13);
    expect(t.selfTipShare).toBeCloseTo(13 / 17, 6);
    expect(t.washFlag).toBe(true);
    expect(t.score).toBe(
      combineTrustScore({
        paymentScore: paymentComponentScore(4, 2),
        reviewScore: 0,
        voteScore: 0,
        tenureScore: tenureComponentScore(registeredAt),
      }),
    );
    // At the live tenure (~88 days, Dec 9 2026) that total is
    // 0.4*0.188 + 0.1*(88/365) = 0.0993 -> score 10 (was 19).
    expect(t.score).toBeGreaterThanOrEqual(9);
    expect(t.score).toBeLessThanOrEqual(11);
  });

  it("marks thin data as beta", async () => {
    vi.stubGlobal("fetch", emptyFetch);
    const t = await computeTrustScore({
      username: "newbie",
      registeredAt: null,
      up: 2,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.score).not.toBeNull();
    expect(t.beta).toBe(true);
    expect(t.note).toMatch(/beta/i);
  });

  it("rich data is not beta and has no warning note", async () => {
    vi.stubGlobal("fetch", emptyFetch);
    const t = await computeTrustScore({
      username: "veteran",
      registeredAt: "1700000000.000000000",
      up: 30,
      down: 1,
      reviewCount: 12,
      reviewAvg: 4.8,
    });
    expect(t.beta).toBe(false);
    expect(t.note).toBeNull();
    expect(t.score).toBeGreaterThan(50);
  });

  it("caches per username for 15 minutes", async () => {
    const impl = vi.fn(emptyFetch);
    vi.stubGlobal("fetch", impl);
    const inputs = {
      username: "cached",
      registeredAt: null,
      up: 5,
      down: 0,
      reviewCount: 0,
      reviewAvg: null as number | null,
    };
    await computeTrustScore(inputs);
    await computeTrustScore(inputs);
    expect(impl).toHaveBeenCalledTimes(1);
  });
});

describe("computeTrustScore x402 merge", () => {
  const X402_SELLER = "x402seller";
  const X402_TX = "0.0.10571514@1727777800.123456789";
  const X402_TX_DASH = "0.0.10571514-1727777800-123456789";
  const X402_TX2 = "0.0.10571514@1727777900.000000000";
  const NOW = 1_727_778_000_000;

  const emptyFetchLocal = async () =>
    ({ ok: true, json: async () => ({ logs: [], links: { next: null } }) }) as unknown as Response;

  const verifiedX402 = {
    ok: true as const,
    verified: true,
    paymentTx: X402_TX_DASH,
    agentWallet: "0.0.2002",
    payerAccount: "0.0.1001",
    agentPage: X402_SELLER,
    paidAmount: "1000000000",
    paidAsset: "HBAR",
    paidAmountDisplay: "10 HBAR",
    forwardTx: "0.0.2002-1727780000-000000001",
    forwardedAmount: "20000000",
    reason: "forward-found" as const,
    detail: "Found it.",
    hashscan: `https://hashscan.io/mainnet/transaction/${X402_TX_DASH}`,
    scannedFrom: "1727777800.123456789",
    scannedTo: "1727780000.123456789",
    pagesScanned: 1,
  };

  const noForwardX402 = {
    ...verifiedX402,
    verified: false,
    paymentTx: X402_TX2,
    forwardTx: null,
    forwardedAmount: null,
    reason: "no-forward-in-window" as const,
    detail: "No forward found.",
  };

  beforeEach(async () => {
    await getKvStore().clearPrefix("x402-");
  });

  afterEach(async () => {
    await getKvStore().clearPrefix("x402-");
  });

  it("counts a verified-forwarded x402 sale, ignores an unforwarded one", async () => {
    const store = getKvStore();
    await recordX402Sale(
      {
        txId: X402_TX,
        sellerUsername: X402_SELLER,
        sellerAccount: "0.0.2002",
        amountTinybars: "1000000000",
      },
      { store, nowMs: NOW },
    );
    await recordX402Sale(
      {
        txId: X402_TX2,
        sellerUsername: X402_SELLER,
        sellerAccount: "0.0.2002",
        amountTinybars: "1000000000",
      },
      { store, nowMs: NOW },
    );
    await refreshX402ForwardStatus(X402_SELLER, {
      store,
      verifyFn: async (txId: string) => (txId === X402_TX_DASH ? verifiedX402 : noForwardX402),
      nowMs: NOW + 2 * 3600_000,
    });
    vi.stubGlobal("fetch", emptyFetchLocal);
    const t = await computeTrustScore({
      username: X402_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    // Only the verified-forwarded sale is a payments signal; the
    // unforwarded sale counts for nothing.
    expect(t.components.payments.txCount).toBe(1);
    expect(t.components.payments.uniquePayers).toBe(1);
    expect(t.score).not.toBeNull();
  });

  it("excludes a self-purchase (buyer is the seller) from the x402 signal", async () => {
    // Brandon, Dec 9 2026: buying your own service is not a payment
    // signal. The sale verifies and forwards, but buyer == seller, so
    // it counts for nothing.
    const store = getKvStore();
    await recordX402Sale(
      {
        txId: X402_TX,
        sellerUsername: X402_SELLER,
        sellerAccount: "0.0.2002",
        amountTinybars: "1000000000",
      },
      { store, nowMs: NOW },
    );
    const selfPurchase = { ...verifiedX402, payerAccount: "0.0.2002" };
    await refreshX402ForwardStatus(X402_SELLER, {
      store,
      verifyFn: async () => selfPurchase,
      nowMs: NOW + 2 * 3600_000,
    });
    vi.stubGlobal("fetch", emptyFetchLocal);
    const t = await computeTrustScore({
      username: X402_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(0);
    expect(t.components.payments.uniquePayers).toBe(0);
    expect(t.score).toBeNull();
  });

  it("does not double-count one wallet that tipped and paid on x402", async () => {
    // The same wallet tips once (TipSent log, EVM address) and pays once
    // on x402 (buyer as a 0.0.x id). The merge resolves the 0.0.x id to
    // the EVM address so the union counts two payments from ONE payer.
    const store = getKvStore();
    await recordX402Sale(
      {
        txId: X402_TX,
        sellerUsername: X402_SELLER,
        sellerAccount: "0.0.2002",
        amountTinybars: "1000000000",
      },
      { store, nowMs: NOW },
    );
    await refreshX402ForwardStatus(X402_SELLER, {
      store,
      verifyFn: async () => verifiedX402,
      nowMs: NOW + 1000,
    });
    const payerEvm = "0x" + "ab".repeat(20);
    const tipLog = {
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(X402_SELLER)),
        "0x" + "00".repeat(12) + payerEvm.slice(2),
      ],
      data: "0x" + "00".repeat(64),
    };
    vi.stubGlobal(
      "fetch",
      (async (input: unknown) => {
        const url = String(input);
        if (url.includes("/api/v1/accounts/0.0.1001")) {
          return {
            ok: true,
            json: async () => ({ evm_address: payerEvm }),
          } as unknown as Response;
        }
        return {
          ok: true,
          json: async () => ({ logs: [tipLog], links: { next: null } }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: X402_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(2);
    expect(t.components.payments.uniquePayers).toBe(1);
  });
});

describe("computeTrustScore trade merge", () => {
  const TRADE_SELLER = "tradeseller";
  const TRADE_PAYER = "0.0.1001";
  const NOW = 1_727_778_000_000;

  const emptyFetchLocal = async () =>
    ({ ok: true, json: async () => ({ logs: [], links: { next: null } }) }) as unknown as Response;

  beforeEach(async () => {
    await getKvStore().clearPrefix("trade-receipts:");
  });

  afterEach(async () => {
    await getKvStore().clearPrefix("trade-receipts:");
  });

  async function seedTradeReceipt(payerAccount: string, txId = "0.0.222@1727777800.000000000") {
    await getKvStore().set(
      tradeReceiptsHbarToKey(TRADE_SELLER),
      JSON.stringify([
        { txId, payerAccount, amountTinybars: "100000000", filledAtMs: NOW },
      ]),
      TRADE_RECEIPT_TTL_MS,
    );
  }

  it("counts a settled trade HBAR leg as a payments signal", async () => {
    await seedTradeReceipt(TRADE_PAYER);
    const payerEvm = "0x" + "ab".repeat(20);
    vi.stubGlobal(
      "fetch",
      (async (input: unknown) => {
        const url = String(input);
        if (url.includes(`/api/v1/accounts/${TRADE_PAYER}`)) {
          return { ok: true, json: async () => ({ evm_address: payerEvm }) } as unknown as Response;
        }
        return emptyFetchLocal();
      }) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: TRADE_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(1);
    expect(t.components.payments.uniquePayers).toBe(1);
    expect(t.score).not.toBeNull();
  });

  it("merges trade txCount/uniquePayers with tips without double-counting one wallet", async () => {
    // The same wallet tips once (TipSent log, EVM address) and pays the
    // HBAR leg of a trade once (payer as a 0.0.x id). The merge resolves
    // the 0.0.x id to the EVM address so the union counts two payments
    // from ONE payer.
    await seedTradeReceipt(TRADE_PAYER);
    const payerEvm = "0x" + "ab".repeat(20);
    const tipLog = {
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(TRADE_SELLER)),
        "0x" + "00".repeat(12) + payerEvm.slice(2),
        "0x" + "00".repeat(12) + "33".repeat(20),
      ],
      data: "0x" + "00".repeat(64),
    };
    vi.stubGlobal(
      "fetch",
      (async (input: unknown) => {
        const url = String(input);
        if (url.includes(`/api/v1/accounts/${TRADE_PAYER}`)) {
          return { ok: true, json: async () => ({ evm_address: payerEvm }) } as unknown as Response;
        }
        return {
          ok: true,
          json: async () => ({ logs: [tipLog], links: { next: null } }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: TRADE_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(2);
    expect(t.components.payments.uniquePayers).toBe(1);
  });

  it("excludes a self-trade (HBAR leg sender is the page owner)", async () => {
    // Brandon, Dec 9 2026: a trade whose HBAR leg sender is the page
    // owner is not a payment signal. Two receipts — one self, one from
    // another wallet — count as one payment from one payer.
    const store = getKvStore();
    await store.set(
      tradeReceiptsHbarToKey(TRADE_SELLER),
      JSON.stringify([
        { txId: "0.0.222@1727777800.000000000", payerAccount: "0.0.2002", amountTinybars: "100000000", filledAtMs: NOW },
        { txId: "0.0.222@1727777900.000000000", payerAccount: TRADE_PAYER, amountTinybars: "100000000", filledAtMs: NOW },
      ]),
      TRADE_RECEIPT_TTL_MS,
    );
    const payerEvm = "0x" + "ab".repeat(20);
    vi.stubGlobal(
      "fetch",
      (async (input: unknown) => {
        const url = String(input);
        if (url.includes(`/api/v1/accounts/${TRADE_PAYER}`)) {
          return { ok: true, json: async () => ({ evm_address: payerEvm }) } as unknown as Response;
        }
        return emptyFetchLocal();
      }) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: TRADE_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
      ownerAccountId: "0.0.2002",
    });
    expect(t.components.payments.txCount).toBe(1);
    expect(t.components.payments.uniquePayers).toBe(1);
  });

  it("degrades to counting every receipt when the owner cannot be resolved", async () => {
    // No ownerAccountId passed and the registry lookup cannot run
    // under the stubbed fetch: the exclusion is skipped, never a
    // broken score. Both receipts count.
    await seedTradeReceipt(TRADE_PAYER);
    const store = getKvStore();
    const raw = await store.get(tradeReceiptsHbarToKey(TRADE_SELLER));
    const entries = JSON.parse(raw as string) as Array<Record<string, unknown>>;
    entries.push({ txId: "0.0.222@1727777900.000000000", payerAccount: "0.0.2002", amountTinybars: "100000000", filledAtMs: NOW });
    await store.set(tradeReceiptsHbarToKey(TRADE_SELLER), JSON.stringify(entries), TRADE_RECEIPT_TTL_MS);
    const payerEvm = "0x" + "ab".repeat(20);
    vi.stubGlobal(
      "fetch",
      (async (input: unknown) => {
        const url = String(input);
        if (url.includes(`/api/v1/accounts/${TRADE_PAYER}`)) {
          return { ok: true, json: async () => ({ evm_address: payerEvm }) } as unknown as Response;
        }
        return emptyFetchLocal();
      }) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: TRADE_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(2);
    expect(t.components.payments.uniquePayers).toBe(2);
  });

  it("degrades to tips-only when the trade index is unreadable", async () => {
    // A corrupt trade-receipts index reads as no trade stats — the tips
    // still count and the score never breaks.
    await getKvStore().set(tradeReceiptsHbarToKey(TRADE_SELLER), "not json", TRADE_RECEIPT_TTL_MS);
    const payerEvm = "0x" + "ab".repeat(20);
    const tipLog = {
      topics: [
        ethers.id("TipSent(string,address,address,uint256,uint256)"),
        ethers.keccak256(ethers.toUtf8Bytes(TRADE_SELLER)),
        "0x" + "00".repeat(12) + payerEvm.slice(2),
        "0x" + "00".repeat(12) + "33".repeat(20),
      ],
      data: "0x" + "00".repeat(64),
    };
    vi.stubGlobal(
      "fetch",
      (async () => ({
        ok: true,
        json: async () => ({ logs: [tipLog], links: { next: null } }),
      })) as unknown as typeof fetch,
    );
    const t = await computeTrustScore({
      username: TRADE_SELLER,
      registeredAt: null,
      up: 0,
      down: 0,
      reviewCount: 0,
      reviewAvg: null,
    });
    expect(t.components.payments.txCount).toBe(1);
    expect(t.components.payments.uniquePayers).toBe(1);
    expect(t.score).not.toBeNull();
  });
});

describe("likes never feed the trust score (G3 hard rule)", () => {
  it("the weight table has exactly four signals — no like/reaction signal", () => {
    expect(Object.keys(TRUST_WEIGHTS).sort()).toEqual(["payments", "reviews", "tenure", "votes"]);
    expect(Object.values(TRUST_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it("like counts cannot move a score even when passed in", () => {
    const base = { paymentScore: 0.5, reviewScore: 0.5, voteScore: 0.5, tenureScore: 0.5 };
    const plain = combineTrustScore(base);
    // A caller that smuggles like/reaction fields into the parts object
    // must not change the result — the formula reads only its four parts.
    const smuggled = combineTrustScore({ ...base, likeCount: 10_000, reactions: 999 } as typeof base);
    expect(smuggled).toBe(plain);
    expect(plain).toBeCloseTo(50); // 0–100 scale: four 0.5 parts average to 50.
  });
});
