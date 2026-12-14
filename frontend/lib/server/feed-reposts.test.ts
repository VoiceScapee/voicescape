/**
 * Feed reposts + mention caps — server tests (M3, Dec 11 2026).
 *
 * Records are seeded directly into the real in-memory KV (the submit
 * path is covered in feed-posts.test.ts); reposts go through
 * createRepost/unrepost/enrichPublicPosts. No network, no chain —
 * owner resolution and mention links are injected stubs.
 */
import { describe, expect, it, vi } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  feedPostsKey,
  mentionNotifyTargets,
  resolveMentionLinks,
  toPublicFeedPost,
  writeFeedPostList,
  MENTION_NOTIFY_CAP,
  type FeedPostRecord,
} from "./feed-posts";
import {
  createRepost,
  enrichPublicPosts,
  feedRepostKey,
  getRepostState,
  unrepost,
  type FeedRepostDeps,
  type RepostCaller,
} from "./feed-reposts";
import { postFeedPostReply } from "./feed-post-replies";
import { readFeedPostsIndex } from "./feed-posts";
import type { SocialNotif } from "./notify";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const MARKER_MESSAGE = "SEED-MARKER-SIGNED-MESSAGE-m3";
const MARKER_SIGNATURE = "cafebabe".repeat(16);

function makeRecord(username: string, nonce: number, over: Partial<FeedPostRecord> = {}): FeedPostRecord {
  return {
    id: `feed:${username}:${nonce}`,
    username,
    text: `post ${nonce} by ${username}`,
    imageCid: null,
    hashtags: [],
    mentions: [],
    nonce,
    createdAtMs: NOW - nonce * 1000,
    editedAtMs: null,
    authMethod: "wallet",
    signerAccountId: "0.0.12345",
    message: MARKER_MESSAGE,
    signature: MARKER_SIGNATURE,
    source: "signed",
    ...over,
  };
}

async function seed(store: KvStore, record: FeedPostRecord): Promise<void> {
  const raw = await store.get(feedPostsKey(record.username));
  const list = raw ? (JSON.parse(raw) as FeedPostRecord[]) : [];
  await writeFeedPostList(store, record.username, [record, ...list]);
}

const DANNY: RepostCaller = { username: "danny", identityKey: "code:danny", authMethod: "code" };
const ALICE: RepostCaller = {
  username: "alice",
  identityKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  authMethod: "wallet",
};

function makeDeps(store: KvStore, over: Partial<FeedRepostDeps> = {}) {
  const notified: { wallet: string; notif: SocialNotif }[] = [];
  const deps: FeedRepostDeps = {
    store,
    nowMs: () => NOW,
    resolveOwner: async () => "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    notify: async (wallet, notif) => {
      notified.push({ wallet, notif });
    },
    mentionLinks: async (mentions) => mentions.filter((m) => m === "alice"),
    ...over,
  };
  return { deps, notified };
}

describe("createRepost", () => {
  it("stores a repost record, dedupe entry, index ref; notifies once", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1, { mentions: ["alice", "ghost"] }));
    const { deps, notified } = makeDeps(store);

    const res = await createRepost(
      { caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.idempotent).toBe(false);
    expect(res.repostCount).toBe(1);
    expect(res.record.kind).toBe("repost");
    expect(res.record.text).toBe("");
    expect(res.record.repostOf).toBe("alice:feed:alice:1");
    expect(res.record.id).toBe("feed:danny:1");

    // Nested original projection, depth 1, mention links attached.
    expect(res.publicPost.kind).toBe("repost");
    expect(res.publicPost.original?.text).toBe("post 1 by alice");
    expect(res.publicPost.original?.original).toBeNull();
    expect(res.publicPost.original?.mentionLinks).toEqual(["alice"]);
    expect(res.publicPost.viewerReposted).toBe(true);
    expect(res.publicPost.repostCount).toBe(1);

    // Leak surface: the original's message/signature/signer never ride along.
    const raw = JSON.stringify(res.publicPost);
    expect(raw).not.toContain(MARKER_MESSAGE);
    expect(raw).not.toContain(MARKER_SIGNATURE);
    expect(raw).not.toContain("0.0.12345");

    // Dedupe + index.
    expect(JSON.parse((await store.get(feedRepostKey("feed:alice:1"))) ?? "[]")).toEqual([
      "code:danny",
    ]);
    const index = await readFeedPostsIndex(store);
    expect(index.map((r) => r.postId)).toContain("feed:danny:1");

    // Exactly one repost notification, stable id.
    expect(notified).toHaveLength(1);
    expect(notified[0].notif.type).toBe("repost");
    expect(notified[0].notif.id).toBe("repost:feed:alice:1:code:danny");
    expect(notified[0].wallet).toBe("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  });

  it("second repost is idempotent — same record, no quota burn, no re-notify", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const { deps, notified } = makeDeps(store);
    const first = await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    const second = await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.idempotent).toBe(true);
    expect(second.record.id).toBe(first.record.id);
    expect(second.repostCount).toBe(1);
    expect(notified).toHaveLength(1);
    expect(await store.get("vs:quota:repost_feed:danny:2026-12-11")).toBe("1");
  });

  it("self-repost notifies nobody", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const { deps, notified } = makeDeps(store);
    const res = await createRepost({ caller: ALICE, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(res.ok).toBe(true);
    expect(notified).toHaveLength(0);
  });

  it("rejects reposting a repost and missing targets", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const { deps } = makeDeps(store);
    const made = await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(made.ok).toBe(true);
    const again = await createRepost(
      { caller: ALICE, targetAuthor: "danny", targetId: "feed:danny:1" },
      deps,
    );
    expect(again).toMatchObject({ ok: false, status: 400, code: "repost-of-repost" });
    const missing = await createRepost(
      { caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:99" },
      deps,
    );
    expect(missing).toMatchObject({ ok: false, status: 404 });
    const bad = await createRepost(
      { caller: DANNY, targetAuthor: "alice", targetId: "feed:bob:1" },
      deps,
    );
    expect(bad).toMatchObject({ ok: false, status: 400 });
  });

  it("quota: 20/day per username, 21st is 429", async () => {
    const store = createMemoryKvStore();
    for (let n = 1; n <= 21; n++) await seed(store, makeRecord("alice", n));
    const { deps } = makeDeps(store);
    for (let n = 1; n <= 20; n++) {
      const res = await createRepost(
        { caller: DANNY, targetAuthor: "alice", targetId: `feed:alice:${n}` },
        deps,
      );
      expect(res.ok).toBe(true);
    }
    const over = await createRepost(
      { caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:21" },
      deps,
    );
    expect(over).toMatchObject({ ok: false, status: 429, code: "rate-limited" });
  });
});

describe("unrepost + tombstone enrichment", () => {
  it("unrepost removes record, index ref, dedupe; idempotent", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const { deps } = makeDeps(store);
    await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);

    const res = await unrepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(res).toMatchObject({ ok: true, removed: true, repostCount: 0 });
    expect(await store.get(feedPostsKey("danny"))).not.toContain("feed:danny:1");
    expect((await readFeedPostsIndex(store)).map((r) => r.postId)).not.toContain("feed:danny:1");
    expect(await getRepostState("feed:alice:1", "code:danny", { store })).toMatchObject({
      count: 0,
      viewerReposted: false,
    });

    const again = await unrepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(again).toMatchObject({ ok: true, removed: false, repostCount: 0 });
  });

  it("deleted original enriches to a tombstone, never stale text", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const { deps } = makeDeps(store);
    const made = await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    // Original deleted.
    await writeFeedPostList(store, "alice", []);
    const [enriched] = await enrichPublicPosts([toPublicFeedPost(made.record)], null, deps);
    expect(enriched.kind).toBe("repost");
    expect(enriched.original).toBeNull();
    expect(JSON.stringify(enriched)).not.toContain("post 1 by alice");
  });

  it("enrichment attaches original like/reply counts", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    await store.set("feed-likes:feed-post:feed:alice:1", JSON.stringify(["0xabc"]), 1000);
    await store.set(
      "feed-post:replies:feed:alice:1",
      JSON.stringify([
        { id: "r1", author: "human", author_handle: "bob", text: "hi", created_at: new Date(NOW).toISOString() },
      ]),
      1000,
    );
    const { deps } = makeDeps(store);
    const made = await createRepost({ caller: DANNY, targetAuthor: "alice", targetId: "feed:alice:1" }, deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.publicPost.original?.likeCount).toBe(1);
    expect(made.publicPost.original?.replyCount).toBe(1);
  });
});

describe("mention caps + link resolution", () => {
  it("mentionNotifyTargets caps at 5 non-self, in order", () => {
    expect(MENTION_NOTIFY_CAP).toBe(5);
    expect(
      mentionNotifyTargets(["danny", "a1", "a2", "a3", "a4", "a5", "a6"], "danny"),
    ).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  });

  it("resolveMentionLinks: offchain, intro, onchain resolve; unknown stays text", async () => {
    const store = createMemoryKvStore();
    const links = await resolveMentionLinks(["free", "introed", "chained", "ghost"], {
      store,
      lookupOffchainPage: async (u) => (u === "free" ? { username: u } : null),
      lookupIntro: async (h) => (h === "introed" ? { handle: h } : null),
      lookupPage: async (u) => ({ found: u === "chained" }),
    });
    expect(links).toEqual(["free", "introed", "chained"]);
  });

  it("resolveMentionLinks checks at most the first 10 names", async () => {
    const store = createMemoryKvStore();
    const checked = vi.fn(async () => null);
    const names = Array.from({ length: 12 }, (_, i) => `name${i}`);
    await resolveMentionLinks(names, {
      store,
      lookupOffchainPage: checked,
      lookupIntro: async () => null,
      lookupPage: async () => ({ found: false }),
    });
    expect(checked).toHaveBeenCalledTimes(10);
  });

  it("reply mentions notify first 5, skipping self and the post author", async () => {
    const store = createMemoryKvStore();
    await seed(store, makeRecord("alice", 1));
    const notified: SocialNotif[] = [];
    const res = await postFeedPostReply(
      {
        postId: "feed:alice:1",
        text: "hi @bob @alice @danny @cat1 @cat2 @cat3 @cat4 @cat5 @cat6",
        caller: { handle: "danny", author: "agent", callerKey: "code:danny" },
      },
      {
        store,
        nowMs: () => NOW,
        checkText: () => ({ allowed: true }),
        resolveOwner: async () => "0xcccccccccccccccccccccccccccccccccccccccc",
        notifyMention: async (_wallet, notif) => {
          notified.push(notif);
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(notified.map((n) => n.id.split(":").at(-1))).toEqual([
      "bob",
      "cat1",
      "cat2",
      "cat3",
      "cat4",
    ]);
    expect(notified[0].type).toBe("mention");
    expect(notified[0].id).toMatch(/^mention:feed-reply:/);
  });
});
