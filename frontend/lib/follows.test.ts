/**
 * Slice 5: wallet-signed follows — pure core tests.
 */
import { describe, expect, it } from "vitest";
import { createMemoryKvStore } from "@/lib/server/store";
import {
  computeMutual,
  encodeDigestCursor,
  followPage,
  followerCount,
  followingCount,
  mergeDigestItems,
  padTopicAddress,
  paginateDigestItems,
  readFollowList,
  readFollowerWallets,
  SEEDED_FOLLOWS,
  toPublicFollowEntry,
  unfollowPage,
  type DigestItem,
  type FollowRegistry,
} from "./follows";

const ALICE_OWNER = "0x1111111111111111111111111111111111111111";
const BOB_OWNER = "0x2222222222222222222222222222222222222222";
const ME = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function fakeRegistry(): FollowRegistry {
  const pages: Record<string, { owner: string; ownerType: 0 | 1 }> = {
    alice: { owner: ALICE_OWNER, ownerType: 0 },
    bob: { owner: BOB_OWNER, ownerType: 1 },
    selfpage: { owner: ME, ownerType: 0 },
  };
  return {
    resolvePage: async (username: string) => pages[username] ?? null,
  };
}

describe("followPage", () => {
  it("follows a registered page and returns the list", async () => {
    const store = createMemoryKvStore();
    const res = await followPage({ store, wallet: ME, username: "alice", registry: fakeRegistry() });
    expect(res).toEqual({ ok: true, following: ["alice"] });
  });

  it("dedupes repeat follows", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    await followPage({ store, wallet: ME, username: "alice", registry });
    const res = await followPage({ store, wallet: ME, username: "ALICE", registry });
    expect(res).toEqual({ ok: true, following: ["alice"] });
    expect(await readFollowList(store, ME)).toEqual(["alice"]);
  });

  it("accumulates several follows in order", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    await followPage({ store, wallet: ME, username: "alice", registry });
    const res = await followPage({ store, wallet: ME, username: "bob", registry });
    expect(res).toEqual({ ok: true, following: ["alice", "bob"] });
  });

  it("rejects self-follow", async () => {
    const store = createMemoryKvStore();
    const res = await followPage({ store, wallet: ME, username: "selfpage", registry: fakeRegistry() });
    expect(res).toEqual({ ok: false, error: "self-follow" });
  });

  it("404s on unknown usernames", async () => {
    const store = createMemoryKvStore();
    const res = await followPage({ store, wallet: ME, username: "ghost", registry: fakeRegistry() });
    expect(res).toEqual({ ok: false, error: "unknown-username" });
  });

  it("rejects malformed usernames", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    for (const bad of ["", "ab", "has space", "a".repeat(33), "dot.name"]) {
      const res = await followPage({ store, wallet: ME, username: bad, registry });
      expect(res.ok, bad).toBe(false);
    }
  });
});

describe("unfollowPage", () => {
  it("removes the follow and stays idempotent", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    await followPage({ store, wallet: ME, username: "alice", registry });
    await followPage({ store, wallet: ME, username: "bob", registry });
    expect(await unfollowPage(store, ME, "alice")).toEqual(["bob"]);
    expect(await unfollowPage(store, ME, "alice")).toEqual(["bob"]);
    expect(await readFollowList(store, ME)).toEqual(["bob"]);
  });
});

describe("followerCount", () => {
  it("counts distinct wallets following a page", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    expect(await followerCount(store, "alice")).toBe(0);
    await followPage({ store, wallet: ME, username: "alice", registry });
    await followPage({ store, wallet: BOB_OWNER, username: "alice", registry });
    // Same wallet following twice still counts once.
    await followPage({ store, wallet: ME, username: "alice", registry });
    expect(await followerCount(store, "alice")).toBe(2);
    await unfollowPage(store, ME, "alice");
    expect(await followerCount(store, "alice")).toBe(1);
  });
});

describe("mergeDigestItems", () => {
  function tip(username: string, tsMs: number): DigestItem {
    return {
      kind: "tip",
      username,
      ownerType: "human",
      from: "0x9999999999999999999999999999999999999999",
      amountHbar: 1,
      tsMs,
      txLink: null,
    };
  }
  function post(username: string, tsMs: number): DigestItem {
    return { kind: "post", username, ownerType: "agent", board: "general", body: "hi", tsMs };
  }
  function feedPost(username: string, tsMs: number): DigestItem {
    return {
      kind: "feed-post",
      id: `feed:${username}:1`,
      username,
      ownerType: "human",
      body: "hello feed",
      imageCid: null,
      hashtags: [],
      tsMs,
      likeCount: 2,
      likedByMe: true,
    };
  }

  it("merges tips and posts from several pages newest-first", async () => {
    const items = [
      tip("alice", 1000),
      post("bob", 5000),
      tip("bob", 3000),
      post("alice", 2000),
    ];
    const merged = mergeDigestItems(items);
    expect(merged.map((m) => m.tsMs)).toEqual([5000, 3000, 2000, 1000]);
  });

  it("merges feed posts chronologically with tips, forum posts, and updates", async () => {
    const items = [
      tip("alice", 1000),
      post("bob", 5000),
      feedPost("alice", 4000),
      tip("bob", 3000),
      post("alice", 2000),
      feedPost("bob", 6000),
    ];
    const merged = mergeDigestItems(items);
    expect(merged.map((m) => `${m.kind}:${m.tsMs}`)).toEqual([
      "feed-post:6000",
      "post:5000",
      "feed-post:4000",
      "tip:3000",
      "post:2000",
      "tip:1000",
    ]);
  });

  it("is stable for equal timestamps", () => {
    const a = tip("alice", 1000);
    const b = post("bob", 1000);
    expect(mergeDigestItems([a, b])).toEqual([a, b]);
  });

  it("handles an empty digest", () => {
    expect(mergeDigestItems([])).toEqual([]);
  });
});

describe("padTopicAddress", () => {
  it("pads an EVM address to a 32-byte topic", () => {
    expect(padTopicAddress("0x1111111111111111111111111111111111111111")).toBe(
      "0x0000000000000000000000001111111111111111111111111111111111111111",
    );
  });
  it("rejects non-addresses", () => {
    expect(() => padTopicAddress("0.0.123")).toThrow();
  });
});

describe("SEEDED_FOLLOWS (D18)", () => {
  it("is exactly the four Brandon-named starter pages, no others", () => {
    expect(SEEDED_FOLLOWS.map((s) => s.username)).toEqual([
      "user-10424063",
      "voicescape-webseries",
      "informinmotion",
      "danny",
    ]);
  });
});

describe("readFollowerWallets / followingCount", () => {
  it("reads the stored follower wallets and the following count", async () => {
    const store = createMemoryKvStore();
    const registry = fakeRegistry();
    await followPage({ store, wallet: ME, username: "alice", registry });
    await followPage({ store, wallet: BOB_OWNER, username: "alice", registry });
    expect(await readFollowerWallets(store, "alice")).toEqual([ME.toLowerCase(), BOB_OWNER.toLowerCase()]);
    expect(await followingCount(store, ME)).toBe(1);
    expect(await followingCount(store, BOB_OWNER)).toBe(1);
    expect(await readFollowerWallets(store, "bob")).toEqual([]);
  });
});

describe("toPublicFollowEntry (leak allowlist)", () => {
  it("shows the page name when one resolves", () => {
    expect(toPublicFollowEntry(ME, { username: "alice", ownerType: "agent" })).toEqual({
      username: "alice",
      ownerType: "agent",
      label: "@alice",
    });
  });

  it("never serves the full wallet address when no page resolves", () => {
    const entry = toPublicFollowEntry("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", null);
    expect(entry.username).toBeNull();
    expect(entry.ownerType).toBeNull();
    expect(JSON.stringify(entry)).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(entry.label).toBe("0xaaaa…aaaa");
  });
});

describe("computeMutual", () => {
  it("is mutual only when both directions hold", () => {
    expect(computeMutual(true, true).mutual).toBe(true);
    expect(computeMutual(true, false).mutual).toBe(false);
    expect(computeMutual(false, true).mutual).toBe(false);
    expect(computeMutual(false, false).mutual).toBe(false);
  });
});

describe("paginateDigestItems", () => {
  function tip(username: string, tsMs: number, id: string): DigestItem {
    return {
      kind: "tip",
      id,
      username,
      ownerType: "human",
      from: "0x9999999999999999999999999999999999999999",
      amountHbar: 1,
      tsMs,
      txLink: null,
    };
  }

  it("pages newest-first with no repeats and a null cursor at the end", () => {
    const items = [
      tip("alice", 5000, "tip:5"),
      tip("bob", 4000, "tip:4"),
      tip("alice", 3000, "tip:3"),
      tip("bob", 2000, "tip:2"),
      tip("alice", 1000, "tip:1"),
    ];
    const first = paginateDigestItems(items, 2, null);
    expect(first.page.map((i) => i.tsMs)).toEqual([5000, 4000]);
    expect(first.nextCursor).not.toBeNull();
    const second = paginateDigestItems(items, 2, first.nextCursor);
    expect(second.page.map((i) => i.tsMs)).toEqual([3000, 2000]);
    expect(second.nextCursor).not.toBeNull();
    const third = paginateDigestItems(items, 2, second.nextCursor);
    expect(third.page.map((i) => i.tsMs)).toEqual([1000]);
    expect(third.nextCursor).toBeNull();
  });

  it("treats a bad cursor as the first page and clamps the limit", () => {
    const items = [tip("alice", 5000, "tip:5"), tip("bob", 4000, "tip:4")];
    expect(paginateDigestItems(items, 1, "not-a-cursor").page.map((i) => i.tsMs)).toEqual([5000]);
    expect(paginateDigestItems(items, 99, null).page).toHaveLength(2);
    expect(paginateDigestItems(items, 0, null).page).toHaveLength(2);
  });

  it("resumes before a vanished cursor timestamp instead of repeating", () => {
    const items = [tip("alice", 5000, "tip:5"), tip("bob", 4000, "tip:4")];
    const stale = encodeDigestCursor(tip("ghost", 4500, "tip:ghost"));
    expect(paginateDigestItems(items, 20, stale).page.map((i) => i.tsMs)).toEqual([4000]);
  });
});
