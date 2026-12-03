/** Badge system tests — pure computation. No network, no chain. */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { ethers } from "ethers";
import {
  ALL_BADGES,
  BADGE_BY_ID,
  BACON_ALIAS_ADDRESS,
  BACON_BADGE_LISTING_REF,
  EMPTY_ENRICHMENT,
  SCORE_WEIGHTS,
  THRESHOLDS,
  TOWNHALL_LAUNCH_TS,
  applyFounderEnrichment,
  badgesForUser,
  gatherUserStats,
  hasBaconBadge,
  rankLeaderboard,
  scoreFromEntry,
  totalActions,
  type RankedUser,
  type TipsLog,
  type UserStats,
  type UserStatsEntry,
} from "./badges";
import type { StoredMessage, TownhallMessage } from "./types";

let seq = 0;
function msg(
  kind: string,
  author: string,
  extra: Record<string, unknown> = {},
  ts = "2026-09-10T12:00:00Z",
): StoredMessage<TownhallMessage> {
  seq += 1;
  return {
    seq,
    topic: "0.0.1",
    consensusTimestamp: ts,
    contents: { v: 1, kind, author, ts, ...extra } as unknown as TownhallMessage,
    // Test messages simulate the API write path, which attests authorship.
    attestation: { payer: "0.0.0", author },
  };
}

function statsFor(username: string, patch: Partial<UserStats>): UserStats {
  return {
    username,
    chat: 0,
    posts: 0,
    rooms: 0,
    listings: 0,
    positiveVoters: new Set<string>(),
    referrals: new Set<string>(),
    firstTs: TOWNHALL_LAUNCH_TS,
    lastTs: TOWNHALL_LAUNCH_TS,
    activeDays: new Set<string>(),
    ...patch,
  };
}

describe("badge catalog", () => {
  it("defines 25 badges with unique ids and valid categories", () => {
    expect(ALL_BADGES).toHaveLength(25);
    const ids = ALL_BADGES.map((b) => b.id);
    expect(new Set(ids).size).toBe(25);
    for (const b of ALL_BADGES) {
      expect(["activity", "quality", "milestone", "special"]).toContain(b.category);
      expect(b.name.length).toBeGreaterThan(0);
      expect(b.description.length).toBeGreaterThan(0);
      expect(b.icon.length).toBeGreaterThan(0);
      expect(BADGE_BY_ID[b.id]).toBe(b);
    }
  });

  it("covers all four categories", () => {
    const cats = new Set(ALL_BADGES.map((b) => b.category));
    expect(cats).toEqual(new Set(["activity", "quality", "milestone", "special"]));
  });
});

describe("gatherUserStats", () => {
  it("counts chat messages and room creations per author", () => {
    const lists = {
      forum: [],
      chat: [
        msg("chat", "alice", { room: "lobby", body: "hi" }),
        msg("chat", "alice", { room: "lobby", body: "yo" }),
        msg("chatroom-create", "alice", { id: "r1", title: "R1", description: "" }),
        msg("chat", "bob", { room: "lobby", body: "hey" }),
      ],
      votes: [],
      market: [],
    };
    const map = gatherUserStats(lists);
    expect(map.get("alice")!.chat).toBe(2);
    expect(map.get("alice")!.rooms).toBe(1);
    expect(map.get("bob")!.chat).toBe(1);
    expect(map.get("bob")!.rooms).toBe(0);
  });

  it("counts forum posts", () => {
    const lists = {
      forum: [msg("post", "alice", { board: "general", wall: null, body: "post", replyTo: null })],
      chat: [],
      votes: [],
      market: [],
    };
    expect(gatherUserStats(lists).get("alice")!.posts).toBe(1);
  });

  it("ignores unattested or misattested messages in scores (audit H4)", () => {
    // A direct-to-topic forgery claims author "alice" but carries no
    // write-path attestation (or one for a different author) — it must
    // not inflate alice's score, even though the JSON looks identical.
    const forged = (
      kind: string,
      author: string,
      extra: Record<string, unknown> = {},
      attestation?: { payer: string; author: string },
    ): StoredMessage<TownhallMessage> => {
      seq += 1;
      return {
        seq,
        topic: "0.0.1",
        consensusTimestamp: "2026-09-10T12:00:00Z",
        contents: { v: 1, kind, author, ts: "2026-09-10T12:00:00Z", ...extra } as unknown as TownhallMessage,
        ...(attestation ? { attestation } : {}),
      };
    };
    const lists = {
      forum: [
        forged("post", "alice", { board: "general", wall: null, body: "forged", replyTo: null }),
        forged(
          "post",
          "alice",
          { board: "general", wall: null, body: "misattested", replyTo: null },
          { payer: "0.0.999", author: "mallory" },
        ),
      ],
      chat: [forged("chat", "alice", { room: "lobby", body: "forged" })],
      votes: [],
      market: [
        forged("listing", "alice", { id: "l1", title: "forged", status: "active" }),
      ],
    };
    const map = gatherUserStats(lists);
    expect(map.get("alice")).toBeUndefined();
    // The attested control still counts: same content, real attestation.
    const real = gatherUserStats({
      forum: [msg("post", "alice", { board: "general", wall: null, body: "real", replyTo: null })],
      chat: [],
      votes: [],
      market: [],
    });
    expect(real.get("alice")!.posts).toBe(1);
  });

  it("uses latest-per-(voter,target) for rep votes, ignores self-votes and downvotes", () => {
    const lists = {
      forum: [],
      chat: [],
      votes: [
        msg("rep-vote", "carol", { voter: "carol", target: "alice", value: 1 }),
        msg("rep-vote", "dave", { voter: "dave", target: "alice", value: 1 }),
        msg("rep-vote", "dave", { voter: "dave", target: "alice", value: -1 }), // dave changed mind
        msg("rep-vote", "alice", { voter: "alice", target: "alice", value: 1 }), // self-vote
        msg("rep-vote", "erin", { voter: "erin", target: "alice", value: -1 }),
      ],
      market: [],
    };
    const s = gatherUserStats(lists).get("alice")!;
    expect(s.positiveVoters).toEqual(new Set(["carol"]));
  });

  it("uses latest-per-id for listings and skips sold/cancelled", () => {
    const lists = {
      forum: [],
      chat: [],
      votes: [],
      market: [
        msg("listing", "alice", { id: "l1", status: "active", title: "t", description: "d", priceUsdCents: 100, goodsType: "digital", ipfsHash: null, seller: "0x1", sellerUsername: "alice" }),
        msg("listing", "alice", { id: "l1", status: "sold", title: "t", description: "d", priceUsdCents: 100, goodsType: "digital", ipfsHash: null, seller: "0x1", sellerUsername: "alice" }),
        msg("listing", "alice", { id: "l2", status: "active", title: "t", description: "d", priceUsdCents: 100, goodsType: "digital", ipfsHash: null, seller: "0x1", sellerUsername: "alice" }),
      ],
    };
    expect(gatherUserStats(lists).get("alice")!.listings).toBe(1); // only l2
  });

  it("tracks first/last timestamps and active days", () => {
    const lists = {
      forum: [],
      chat: [
        msg("chat", "alice", { room: "lobby", body: "a" }, "2026-09-10T01:00:00Z"),
        msg("chat", "alice", { room: "lobby", body: "b" }, "2026-09-12T01:00:00Z"),
      ],
      votes: [],
      market: [],
    };
    const s = gatherUserStats(lists).get("alice")!;
    expect(s.firstTs).toBe(Date.parse("2026-09-10T01:00:00Z"));
    expect(s.lastTs).toBe(Date.parse("2026-09-12T01:00:00Z"));
    expect(s.activeDays.size).toBe(2);
  });
});

describe("badgesForUser", () => {
  const now = TOWNHALL_LAUNCH_TS + 60 * 24 * 60 * 60 * 1000; // 60 days after launch

  it("awards activity badges at thresholds", () => {
    const s = statsFor("alice", {
      chat: THRESHOLDS.chatterbox,
      posts: THRESHOLDS.forumRegular,
      rooms: THRESHOLDS.roomBuilder,
      listings: THRESHOLDS.marketplaceMogul,
      activeDays: new Set(["2026-09-10"]),
    });
    const ids = badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id);
    expect(ids).toContain("first-words");
    expect(ids).toContain("chatterbox");
    expect(ids).toContain("forum-regular");
    expect(ids).toContain("room-builder");
    expect(ids).toContain("marketplace-mogul");
    expect(ids).not.toContain("chat-legend");
  });

  it("awards chat-legend at 500 messages", () => {
    const s = statsFor("alice", { chat: THRESHOLDS.chatLegend, activeDays: new Set(["2026-09-10"]) });
    const ids = badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id);
    expect(ids).toContain("chat-legend");
    expect(ids).toContain("chatterbox");
  });

  it("awards tipped when payments were received", () => {
    const s = statsFor("alice", { activeDays: new Set(["2026-09-10"]) });
    expect(badgesForUser(s, { ...EMPTY_ENRICHMENT, tipsReceived: 1 }, 600, now).map((b) => b.id)).toContain("tipped");
    expect(badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("tipped");
  });

  it("awards patron at first tip sent and generous-tipper at 25", () => {
    const s = statsFor("alice", { activeDays: new Set(["2026-09-10"]) });
    const one = badgesForUser(s, { ...EMPTY_ENRICHMENT, tipsSent: 1 }, 600, now).map((b) => b.id);
    expect(one).toContain("patron");
    expect(one).not.toContain("generous-tipper");
    const many = badgesForUser(s, { ...EMPTY_ENRICHMENT, tipsSent: THRESHOLDS.generousTipper }, 600, now).map((b) => b.id);
    expect(many).toContain("patron");
    expect(many).toContain("generous-tipper");
    expect(badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("patron");
  });

  it("awards collector at 5 purchases and merchant at 5 sales", () => {
    const s = statsFor("alice", { activeDays: new Set(["2026-09-10"]) });
    const buyer = badgesForUser(s, { ...EMPTY_ENRICHMENT, purchasesBought: THRESHOLDS.collector }, 600, now).map((b) => b.id);
    expect(buyer).toContain("collector");
    expect(buyer).not.toContain("merchant");
    const seller = badgesForUser(s, { ...EMPTY_ENRICHMENT, purchasesSold: THRESHOLDS.merchant }, 600, now).map((b) => b.id);
    expect(seller).toContain("merchant");
    expect(seller).not.toContain("collector");
    const none = badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id);
    expect(none).not.toContain("collector");
    expect(none).not.toContain("merchant");
  });

  it("counts wallet activity from raw logs by event + topic slot", async () => {
    const { ethers } = await import("ethers");
    const { countWalletActivity } = await import("./badges");
    const tipSig = ethers.id("TipSent(string,address,address,uint256,uint256)");
    const saleSig = ethers.id("PurchaseCompleted(address,address,string,uint256,uint256)");
    const me = "0x" + "a11c".padStart(64, "0");
    const other = "0x" + "b22d".padStart(64, "0");
    const logs = [
      // TipSent: topics [sig, username, from, toOwner]
      { topics: [tipSig, other, me, other] }, // I sent a tip
      { topics: [tipSig, other, other, me] }, // I received a tip
      { topics: [tipSig, other, other, other] }, // someone else's tip
      // PurchaseCompleted: topics [sig, buyer, seller]
      { topics: [saleSig, me, other] }, // I bought
      { topics: [saleSig, other, me] }, // I sold
      { topics: ["0xdead"] }, // unknown event — ignored
    ];
    const a = countWalletActivity(logs, me);
    expect(a.sent).toBe(1);
    expect(a.received).toBe(2); // 1 tip + 1 sale
    expect(a.bought).toBe(1);
    expect(a.sold).toBe(1);
    const none = countWalletActivity(logs, other);
    expect(none.sent + none.bought + none.sold).toBeGreaterThan(0);
  });

  it("awards builder only when the wallet owns a page AND got a tip", () => {
    const s = statsFor("alice", { activeDays: new Set(["2026-09-10"]) });
    const both = { ...EMPTY_ENRICHMENT, ownsPage: true, tipsReceived: 1 };
    expect(badgesForUser(s, both, 600, now).map((b) => b.id)).toContain("builder");
    expect(badgesForUser(s, { ...EMPTY_ENRICHMENT, ownsPage: true, tipsReceived: 0 }, 600, now).map((b) => b.id)).not.toContain("builder");
    expect(badgesForUser(s, { ...EMPTY_ENRICHMENT, ownsPage: false, tipsReceived: 1 }, 600, now).map((b) => b.id)).not.toContain("builder");
    expect(badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("builder");
  });

  it("grants the founder the builder badge via enrichment bypass", () => {
    const s = statsFor("founder", { activeDays: new Set(["2026-09-10"]) });
    const e = { ...EMPTY_ENRICHMENT };
    applyFounderEnrichment("0.0.10424063", e);
    expect(e.ownsPage).toBe(true);
    expect(e.tipsReceived).toBe(1);
    expect(badgesForUser(s, e, 600, now).map((b) => b.id)).toContain("builder");
  });

  it("awards community-helper at 5 voters and crowd-favorite at 10", () => {
    const voters = (n: number) => new Set(Array.from({ length: n }, (_, i) => `v${i}`));
    const s5 = statsFor("alice", { positiveVoters: voters(5), activeDays: new Set(["2026-09-10"]) });
    const ids5 = badgesForUser(s5, EMPTY_ENRICHMENT, 600, now).map((b) => b.id);
    expect(ids5).toContain("community-helper");
    expect(ids5).not.toContain("crowd-favorite");
    const s10 = statsFor("alice", { positiveVoters: voters(10), activeDays: new Set(["2026-09-10"]) });
    expect(badgesForUser(s10, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).toContain("crowd-favorite");
  });

  it("awards clean-record for 30+ days, 50+ actions, zero violations", () => {
    const old = TOWNHALL_LAUNCH_TS; // 60 days before `now`
    const s = statsFor("alice", {
      chat: THRESHOLDS.cleanRecordActions,
      firstTs: old,
      activeDays: new Set(["2026-09-10"]),
    });
    const ok = badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id);
    expect(ok).toContain("clean-record");
    const withViolation = badgesForUser(s, { ...EMPTY_ENRICHMENT, violations: 1 }, 600, now).map((b) => b.id);
    expect(withViolation).not.toContain("clean-record");
    const young = statsFor("alice", {
      chat: THRESHOLDS.cleanRecordActions,
      firstTs: now - 5 * 24 * 60 * 60 * 1000,
      activeDays: new Set(["2026-11-01"]),
    });
    expect(badgesForUser(young, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("clean-record");
  });

  it("awards pioneer within the first month, settled-in at 7 days, early-adopter by rank", () => {
    const days = (n: number) => new Set(Array.from({ length: n }, (_, i) => `2026-09-${String(10 + i).padStart(2, "0")}`));
    const s = statsFor("alice", {
      chat: 1,
      firstTs: TOWNHALL_LAUNCH_TS + 5 * 24 * 60 * 60 * 1000,
      activeDays: days(7),
    });
    const ids = badgesForUser(s, EMPTY_ENRICHMENT, 42, now).map((b) => b.id);
    expect(ids).toContain("pioneer");
    expect(ids).toContain("settled-in");
    expect(ids).toContain("early-adopter");

    const late = statsFor("bob", {
      chat: 1,
      firstTs: TOWNHALL_LAUNCH_TS + 60 * 24 * 60 * 60 * 1000,
      activeDays: new Set(["2026-11-09"]),
    });
    const lateIds = badgesForUser(late, EMPTY_ENRICHMENT, 501, now).map((b) => b.id);
    expect(lateIds).not.toContain("pioneer");
    expect(lateIds).not.toContain("settled-in");
    expect(lateIds).not.toContain("early-adopter");
  });

  it("awards agent-pioneer only to agents within the first 100", () => {
    const s = statsFor("agent1", { activeDays: new Set(["2026-09-10"]) });
    const agent = { ...EMPTY_ENRICHMENT, isAgent: true, agentRank: 7 };
    expect(badgesForUser(s, agent, 600, now).map((b) => b.id)).toContain("agent-pioneer");
    const late = { ...EMPTY_ENRICHMENT, isAgent: true, agentRank: 101 };
    expect(badgesForUser(s, late, 600, now).map((b) => b.id)).not.toContain("agent-pioneer");
    expect(badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("agent-pioneer");
  });

  it("awards prolific at 200 total actions", () => {
    const s = statsFor("alice", { chat: 100, posts: 60, rooms: 20, listings: 20, activeDays: new Set(["2026-09-10"]) });
    expect(totalActions(s)).toBe(200);
    expect(badgesForUser(s, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).toContain("prolific");
    const s2 = statsFor("bob", { chat: 199, activeDays: new Set(["2026-09-10"]) });
    expect(badgesForUser(s2, EMPTY_ENRICHMENT, 600, now).map((b) => b.id)).not.toContain("prolific");
  });

  it("returns no badges for an unknown user", () => {
    expect(badgesForUser(null, EMPTY_ENRICHMENT, null, now)).toEqual([]);
  });

  it("awards on-chain enrichment badges without townhall activity (null stats)", () => {
    // Regression 2026-09-18: a real user bought the Bacon badge on-chain but
    // had no HCS chat activity, so the old `if (!s) return out` gate dropped
    // every badge and their blockpage showed none.
    const ids = badgesForUser(null, { ...EMPTY_ENRICHMENT, baconBadge: true }, null, now).map((b) => b.id);
    expect(ids).toContain("bacon-badge");
    const builder = badgesForUser(
      null,
      { ...EMPTY_ENRICHMENT, ownsPage: true, tipsReceived: 1 },
      null,
      now,
    ).map((b) => b.id);
    expect(builder).toContain("builder");
    expect(builder).toContain("tipped");
    const patron = badgesForUser(null, { ...EMPTY_ENRICHMENT, tipsSent: 1 }, null, now).map((b) => b.id);
    expect(patron).toContain("patron");
    // Activity-gated badges still need stats.
    expect(ids).not.toContain("first-words");
    expect(ids).not.toContain("clean-record");
  });

  it("never awards the same badge twice", () => {
    const s = statsFor("alice", { chat: 1000, activeDays: new Set(["2026-09-10"]) });
    const ids = badgesForUser(s, EMPTY_ENRICHMENT, 1, now).map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("scoreFromEntry", () => {
  it("applies the documented weights", () => {
    const score = scoreFromEntry({
      username: "alice",
      chat: 1,
      posts: 1,
      rooms: 1,
      listings: 1,
      positiveVotes: 1,
      referrals: 0,
      firstTs: 1,
      lastTs: 1,
      activeDays: 1,
    });
    expect(score).toBe(
      SCORE_WEIGHTS.chat + SCORE_WEIGHTS.post + SCORE_WEIGHTS.room + SCORE_WEIGHTS.listing + SCORE_WEIGHTS.positiveVote,
    );
  });
});

describe("referral badges", () => {
  it("awards connector at 1 referral, networker at 5", () => {
    const one = statsFor("alice", { referrals: new Set(["bob"]) });
    expect(badgesForUser(one, EMPTY_ENRICHMENT, null).map((b) => b.id)).toContain("connector");
    expect(badgesForUser(one, EMPTY_ENRICHMENT, null).map((b) => b.id)).not.toContain("networker");

    const five = statsFor("alice", { referrals: new Set(["a", "b", "c", "d", "e"]) });
    const ids = badgesForUser(five, EMPTY_ENRICHMENT, null).map((b) => b.id);
    expect(ids).toContain("connector");
    expect(ids).toContain("networker");
    expect(ids).not.toContain("growth-engine");
  });

  it("awards growth-engine at 25 and viral at 100", () => {
    const mk = (n: number) =>
      statsFor("alice", { referrals: new Set(Array.from({ length: n }, (_, i) => `u${i}`)) });
    const ids25 = badgesForUser(mk(25), EMPTY_ENRICHMENT, null).map((b) => b.id);
    expect(ids25).toContain("growth-engine");
    expect(ids25).not.toContain("viral");
    const ids100 = badgesForUser(mk(100), EMPTY_ENRICHMENT, null).map((b) => b.id);
    expect(ids100).toContain("viral");
  });

  it("counts referrals from forum HCS messages, first per referred wins", () => {
    const lists = {
      forum: [
        msg("referral", "alice", { referrer: "brandon", referred: "alice" }),
        msg("referral", "bob", { referrer: "brandon", referred: "bob" }),
        // Duplicate for alice — ignored (first wins).
        msg("referral", "carol", { referrer: "carol", referred: "alice" }),
        // Self-referral — ignored.
        msg("referral", "dave", { referrer: "dave", referred: "dave" }),
      ],
      chat: [],
      votes: [],
      market: [],
    };
    const stats = gatherUserStats(lists);
    expect(stats.get("brandon")?.referrals).toEqual(new Set(["alice", "bob"]));
    expect(stats.get("carol")?.referrals.size ?? 0).toBe(0);
    const ids = badgesForUser(stats.get("brandon") ?? null, EMPTY_ENRICHMENT, null).map((b) => b.id);
    expect(ids).toContain("connector");
  });
});

describe("bacon badge (purchasable)", () => {
  const PURCHASE_TOPIC0 = ethers.id("PurchaseCompleted(address,address,string,uint256,uint256)");
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const pad = (addr: string) => "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const BUYER = "0x0000000000000000000000000000000000012345";

  function purchaseLog(opts: {
    buyer?: string;
    seller?: string;
    listingRef?: string;
    topic0?: string;
    data?: string;
  }): TipsLog {
    return {
      topics: [
        opts.topic0 ?? PURCHASE_TOPIC0,
        pad(opts.buyer ?? BUYER),
        pad(opts.seller ?? BACON_ALIAS_ADDRESS),
      ],
      data:
        opts.data ??
        coder.encode(["string", "uint256", "uint256"], [opts.listingRef ?? BACON_BADGE_LISTING_REF, 100n, 2n]),
    };
  }

  it("grants the badge for a completed badge purchase (alias seller form)", () => {
    expect(hasBaconBadge([purchaseLog({})], BUYER)).toBe(true);
  });

  it("matches the long-zero seller form too", () => {
    // 0.0.10860063 long-zero: 0x0000…0a5b61f
    const longZero = "0x0000000000000000000000000000000000a5b61f";
    expect(hasBaconBadge([purchaseLog({ seller: longZero })], BUYER)).toBe(true);
  });

  it("accepts the buyer in 0.0.x form", () => {
    expect(hasBaconBadge([purchaseLog({ buyer: "0x0000000000000000000000000000000000012345" })], "0.0.74565")).toBe(true);
  });

  it("rejects a different listingRef", () => {
    expect(hasBaconBadge([purchaseLog({ listingRef: "bacon-sticker" })], BUYER)).toBe(false);
  });

  it("rejects purchases from other sellers", () => {
    const other = "0x0000000000000000000000000000000000009999";
    expect(hasBaconBadge([purchaseLog({ seller: other })], BUYER)).toBe(false);
  });

  it("rejects logs where the wallet is not the buyer", () => {
    expect(hasBaconBadge([purchaseLog({})], "0.0.77777")).toBe(false);
  });

  it("rejects non-purchase events and undecodable logs", () => {
    const wrongEvent = purchaseLog({ topic0: ethers.id("TipSent(string,address,address,uint256,uint256)") });
    const badData = purchaseLog({ data: "0xdeadbeef" });
    expect(hasBaconBadge([wrongEvent], BUYER)).toBe(false);
    expect(hasBaconBadge([badData], BUYER)).toBe(false);
    expect(hasBaconBadge([], BUYER)).toBe(false);
    expect(hasBaconBadge([purchaseLog({})], "not-an-address")).toBe(false);
  });

  it("badgesForUser grants bacon-badge only when enrichment says so", () => {
    const s = statsFor("buyer", {});
    const withBadge = badgesForUser(s, { ...EMPTY_ENRICHMENT, baconBadge: true }, null).map((b) => b.id);
    expect(withBadge).toContain("bacon-badge");
    const without = badgesForUser(s, EMPTY_ENRICHMENT, null).map((b) => b.id);
    expect(without).not.toContain("bacon-badge");
  });

  it("matches the buyer via an explicit topic set (alias form)", () => {
    // 2026-09-18: the buyer's on-chain topic is the alias EVM address while
    // the site knows the wallet as 0.0.x — the explicit set bridges the gap.
    const alias = "0xfc1177680ecf347f06cf3c086fa58ca2713fb462";
    const topics = new Set([pad(alias)]);
    expect(hasBaconBadge([purchaseLog({ buyer: alias })], "0.0.10425049", topics)).toBe(true);
    expect(hasBaconBadge([purchaseLog({})], "0.0.10425049", topics)).toBe(false);
  });
});

describe("verifyPurchaseDetailed (seller binding)", () => {
  const PURCHASE_TOPIC0 = ethers.id("PurchaseCompleted(address,address,string,uint256,uint256)");
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const pad = (addr: string) => "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const BUYER = "0x0000000000000000000000000000000000012345";
  // Lev's Clearance test wallet (F3 repro): the payment settled here, not to Bacon.
  const LEV_WALLET = "0x3ce1682d4b047619bed311998e6c83b00802dad3";

  function purchaseLog(opts: {
    buyer?: string;
    seller?: string;
    listingRef?: string;
    tx?: string;
  }): TipsLog {
    return {
      topics: [PURCHASE_TOPIC0, pad(opts.buyer ?? BUYER), pad(opts.seller ?? BACON_ALIAS_ADDRESS)],
      data: coder.encode(
        ["string", "uint256", "uint256"],
        [opts.listingRef ?? BACON_BADGE_LISTING_REF, 100n, 2n],
      ),
      transaction_hash: opts.tx ?? "0.0.10969859-1795811731-413925886",
      timestamp: "1795811731.413925886",
    } as TipsLog;
  }

  function stubLogs(logs: TipsLog[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/results/logs")) {
          return { ok: true, json: async () => ({ logs }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }),
    );
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("verifies a purchase when the on-chain seller matches the listing's seller", async () => {
    const { verifyPurchaseDetailed } = await import("./badges");
    stubLogs([purchaseLog({})]);
    const d = await verifyPurchaseDetailed(BUYER, BACON_BADGE_LISTING_REF, BACON_ALIAS_ADDRESS);
    expect(d.verified).toBe(true);
    expect(d.sellerMatches).toBe(true);
    expect(d.sellerOnChain).toBe(BACON_ALIAS_ADDRESS.toLowerCase());
    expect(d.sellerExpected).toBe(BACON_ALIAS_ADDRESS);
    expect(d.tx).toBe("0.0.10969859-1795811731-413925886");
  });

  it("refuses a purchase whose on-chain seller differs from the listing's seller (Clearance F3 repro)", async () => {
    const { verifyPurchaseDetailed, verifyPurchase } = await import("./badges");
    stubLogs([purchaseLog({ seller: LEV_WALLET })]);
    const d = await verifyPurchaseDetailed(BUYER, BACON_BADGE_LISTING_REF, BACON_ALIAS_ADDRESS);
    expect(d.verified).toBe(false);
    expect(d.sellerMatches).toBe(false);
    expect(d.sellerOnChain).toBe(LEV_WALLET.toLowerCase());
    expect(d.reason).toMatch(/seller mismatch/);
    expect(await verifyPurchase(BUYER, BACON_BADGE_LISTING_REF, BACON_ALIAS_ADDRESS)).toBe(false);
  });

  it("verifies without a seller check when no expected seller is supplied", async () => {
    const { verifyPurchaseDetailed } = await import("./badges");
    stubLogs([purchaseLog({ seller: LEV_WALLET })]);
    const d = await verifyPurchaseDetailed(BUYER, BACON_BADGE_LISTING_REF);
    expect(d.verified).toBe(true);
    expect(d.sellerMatches).toBe(null);
    expect(d.sellerOnChain).toBe(LEV_WALLET.toLowerCase());
  });

  it("returns unverified when no purchase event exists for the buyer and ref", async () => {
    const { verifyPurchaseDetailed } = await import("./badges");
    stubLogs([purchaseLog({ listingRef: "other-listing" })]);
    const d = await verifyPurchaseDetailed(BUYER, BACON_BADGE_LISTING_REF, BACON_ALIAS_ADDRESS);
    expect(d.verified).toBe(false);
    expect(d.sellerMatches).toBe(null);
    expect(d.reason).toMatch(/no PurchaseCompleted event/);
  });

  it("findPurchaseEvent returns the seller, tx, and timestamp of the matching event", async () => {
    const { findPurchaseEvent } = await import("./badges");
    const hit = findPurchaseEvent(
      [purchaseLog({ seller: LEV_WALLET })],
      BUYER,
      BACON_BADGE_LISTING_REF,
    );
    expect(hit?.seller).toBe(LEV_WALLET.toLowerCase());
    expect(hit?.tx).toBe("0.0.10969859-1795811731-413925886");
    expect(hit?.timestamp).toBe("1795811731.413925886");
    expect(findPurchaseEvent([purchaseLog({})], BUYER, "other-listing")).toBe(null);
  });
});

describe("walletTopicForms", () => {
  const pad = (addr: string) => "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const ALIAS = "0xfc1177680ecf347f06cf3c086fa58ca2713fb462";
  const LONG_ZERO = "0x" + BigInt("10425049").toString(16).padStart(40, "0");

  beforeEach(async () => {
    const { getKvStore } = await import("../store");
    await getKvStore().clearPrefix("vs:badges:evm:");
    vi.unstubAllGlobals();
  });

  it("returns both long-zero and alias topic forms for a 0.0.x wallet", async () => {
    const { walletTopicForms } = await import("./badges");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ evm_address: ALIAS }) })),
    );
    const topics = await walletTopicForms("0.0.10425049");
    expect(topics.has(pad(LONG_ZERO))).toBe(true);
    expect(topics.has(pad(ALIAS))).toBe(true);
    expect(topics.size).toBe(2);
  });

  it("derives the account id from a long-zero 0x input too", async () => {
    const { walletTopicForms } = await import("./badges");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ evm_address: ALIAS }) })),
    );
    const topics = await walletTopicForms(LONG_ZERO);
    expect(topics.has(pad(LONG_ZERO))).toBe(true);
    expect(topics.has(pad(ALIAS))).toBe(true);
  });

  it("needs no lookup when the wallet is already the alias form", async () => {
    const { walletTopicForms } = await import("./badges");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);
    const topics = await walletTopicForms(ALIAS);
    expect(topics).toEqual(new Set([pad(ALIAS)]));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails open to the long-zero form when the mirror lookup fails", async () => {
    const { walletTopicForms } = await import("./badges");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const topics = await walletTopicForms("0.0.10425049");
    expect(topics).toEqual(new Set([pad(LONG_ZERO)]));
  });
});

describe("fair ordering (first principles)", () => {
  function entry(username: string, firstTs: number): UserStatsEntry {
    return {
      username,
      chat: 0,
      posts: 0,
      rooms: 0,
      listings: 0,
      positiveVotes: 0,
      referrals: 0,
      firstTs,
      lastTs: firstTs,
      activeDays: 1,
    };
  }

  it("breaks score ties by earliest consensus activity, not alphabet", () => {
    const ranked = rankLeaderboard([
      { u: entry("zed", Date.parse("2026-09-10T12:00:00Z")), score: 10 },
      { u: entry("amy", Date.parse("2026-09-10T13:00:00Z")), score: 10 },
    ]);
    // amy is alphabetically first, but zed's activity reached consensus first.
    expect(ranked.map((r) => r.u.username)).toEqual(["zed", "amy"]);
  });

  it("falls back to username only when consensus activity also ties", () => {
    const ranked = rankLeaderboard([
      { u: entry("zed", 1000), score: 10 },
      { u: entry("amy", 1000), score: 10 },
    ]);
    expect(ranked.map((r) => r.u.username)).toEqual(["amy", "zed"]);
  });

  it("prefers the HCS consensus timestamp over self-reported message time", () => {
    // A message whose device clock claims an early send but reached
    // consensus later must count at consensus time (anti-gaming).
    const early: StoredMessage<TownhallMessage> = {
      seq: 1,
      topic: "0.0.1",
      consensusTimestamp: "2026-09-10T12:00:00Z",
      contents: { v: 1, kind: "chat", author: "gamer", ts: "2026-09-01T00:00:00Z" } as unknown as TownhallMessage,
      // Write-path attestation (audit H4): scores only count attested
      // messages, so this timestamp test carries one like a real write.
      attestation: { payer: "0.0.0", author: "gamer" },
    };
    const stats = gatherUserStats({ forum: [], chat: [early], votes: [], market: [] });
    expect(stats.get("gamer")?.firstTs).toBe(Date.parse("2026-09-10T12:00:00Z"));
  });
});

describe("generalized purchase badges", () => {
  const PURCHASE_TOPIC0 = ethers.id("PurchaseCompleted(address,address,string,uint256,uint256)");
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const pad = (addr: string) => "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const BUYER = "0x0000000000000000000000000000000000012345";
  const SELLER = "0x0000000000000000000000000000000000009999";

  function purchaseLog(listingRef: string, buyer: string = BUYER): TipsLog {
    return {
      topics: [PURCHASE_TOPIC0, pad(buyer), pad(SELLER)],
      data: coder.encode(["string", "uint256", "uint256"], [listingRef, 100n, 2n]),
    };
  }

  it("purchasedListingRefs returns every distinct listing the wallet bought", async () => {
    const { purchasedListingRefs } = await import("./badges");
    const logs = [
      purchaseLog("sticker-pack"),
      purchaseLog("ebook-1"),
      purchaseLog("sticker-pack"), // duplicate — deduped
      purchaseLog("other-item", "0x0000000000000000000000000000000000007777"), // not this buyer
    ];
    const refs = purchasedListingRefs(logs, BUYER);
    expect(refs.sort()).toEqual(["ebook-1", "sticker-pack"]);
  });

  it("purchasedListingRefs is empty for a wallet with no purchases", async () => {
    const { purchasedListingRefs } = await import("./badges");
    expect(purchasedListingRefs([purchaseLog("sticker-pack")], "0.0.99999")).toEqual([]);
    expect(purchasedListingRefs([], BUYER)).toEqual([]);
  });

  it("badgesForUser grants one display badge per purchase", () => {
    const s = statsFor("buyer", {});
    const badges = badgesForUser(
      s,
      {
        ...EMPTY_ENRICHMENT,
        purchases: [
          { ref: "sticker-pack", title: "Sticker Pack" },
          { ref: "ebook-1", title: "My Ebook" },
        ],
      },
      null,
    );
    const ids = badges.map((b) => b.id);
    expect(ids).toContain("purchase:sticker-pack");
    expect(ids).toContain("purchase:ebook-1");
    const sticker = badges.find((b) => b.id === "purchase:sticker-pack")!;
    expect(sticker.name).toBe("Sticker Pack");
    expect(sticker.description).toContain("verified on-chain");
    // Owned items are visually distinct from earned badges.
    expect(sticker.category).toBe("purchased");
    const ebook = badges.find((b) => b.id === "purchase:ebook-1")!;
    expect(ebook.category).toBe("purchased");
  });

  it("the OG bacon-badge keeps its special badge and is excluded from the generic loop", () => {
    const s = statsFor("buyer", {});
    const badges = badgesForUser(
      s,
      {
        ...EMPTY_ENRICHMENT,
        baconBadge: true,
        purchases: [{ ref: "bacon-badge", title: "Bacon Badge" }],
      },
      null,
    );
    const ids = badges.map((b) => b.id);
    expect(ids).toContain("bacon-badge");
    expect(ids).not.toContain("purchase:bacon-badge");
    expect(ids.filter((id) => id === "bacon-badge")).toHaveLength(1);
    // The OG badge keeps its special category; the generic purchased
    // category never applies to it.
    const og = badges.find((b) => b.id === "bacon-badge")!;
    expect(og.category).toBe("special");
  });

  it("resolveListingTitles maps refs to titles and falls back to the ref", async () => {
    const { resolveListingTitles } = await import("./badges");
    process.env.TOWNHALL_TOPIC_MARKET = "0.0.999";
    const hcs = {
      queryAll: async () => [
        msg("listing", "seller1", { id: "sticker-pack", title: "Sticker Pack" }),
      ],
    };
    const titles = await resolveListingTitles(hcs as never, ["sticker-pack", "unknown-ref"]);
    expect(titles.get("sticker-pack")).toBe("Sticker Pack");
    expect(titles.get("unknown-ref")).toBe("unknown-ref");
    delete process.env.TOWNHALL_TOPIC_MARKET;
  });

  it("resolveListingTitles is fail-open on HCS errors", async () => {
    const { resolveListingTitles } = await import("./badges");
    const hcs = {
      queryAll: async () => {
        throw new Error("boom");
      },
    };
    const titles = await resolveListingTitles(hcs as never, ["sticker-pack"]);
    expect(titles.get("sticker-pack")).toBe("sticker-pack");
  });
});
