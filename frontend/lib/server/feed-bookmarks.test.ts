/**
 * Feed bookmarks — server tests (M3, Dec 11 2026).
 *
 * Real in-memory KV; posts seeded as records. Bookmarks are private
 * by construction — the privacy test reads another identity's list
 * and must see only their own (empty) list.
 */
import { describe, expect, it } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  writeFeedPostList,
  type FeedPostRecord,
} from "./feed-posts";
import {
  feedBookmarksKey,
  listBookmarks,
  setBookmark,
  BOOKMARKS_CAP,
  type BookmarkRef,
} from "./feed-bookmarks";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const ME = "code:danny";
const OTHER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function makeRecord(username: string, nonce: number): FeedPostRecord {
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
    authMethod: "code",
    signerAccountId: null,
    message: null,
    signature: null,
    source: "signed",
  };
}

function deps(store: KvStore) {
  return { store, nowMs: () => NOW, mentionLinks: async () => [] as string[] };
}

describe("setBookmark / listBookmarks", () => {
  it("saves, lists resolved, idempotent, unsaves", async () => {
    const store = createMemoryKvStore();
    await writeFeedPostList(store, "alice", [makeRecord("alice", 1)]);

    const add = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    expect(add).toMatchObject({ ok: true, bookmarked: true, changed: true });
    const again = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    expect(again).toMatchObject({ ok: true, bookmarked: true, changed: false });

    const list = await listBookmarks(ME, 0, deps(store));
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ author: "alice", id: "feed:alice:1", savedAtMs: NOW });
    expect(list.items[0].post?.text).toBe("post 1 by alice");
    expect(list.nextOffset).toBeNull();

    const remove = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: false },
      deps(store),
    );
    expect(remove).toMatchObject({ ok: true, bookmarked: false, changed: true });
    expect((await listBookmarks(ME, 0, deps(store))).total).toBe(0);
  });

  it("privacy: another identity sees only their own list", async () => {
    const store = createMemoryKvStore();
    await writeFeedPostList(store, "alice", [makeRecord("alice", 1)]);
    await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    const other = await listBookmarks(OTHER, 0, deps(store));
    expect(other.total).toBe(0);
    expect(other.items).toEqual([]);
  });

  it("deleted post resolves to a tombstone and can still be unsaved", async () => {
    const store = createMemoryKvStore();
    await writeFeedPostList(store, "alice", [makeRecord("alice", 1)]);
    await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    await writeFeedPostList(store, "alice", []);
    const list = await listBookmarks(ME, 0, deps(store));
    expect(list.items[0].post).toBeNull();
    const remove = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: false },
      deps(store),
    );
    expect(remove).toMatchObject({ ok: true, changed: true });
  });

  it("adding a missing post 404s; bad target 400s", async () => {
    const store = createMemoryKvStore();
    expect(
      await setBookmark(
        { identityKey: ME, author: "alice", postId: "feed:alice:9", bookmarked: true },
        deps(store),
      ),
    ).toMatchObject({ ok: false, status: 404 });
    expect(
      await setBookmark(
        { identityKey: ME, author: "alice", postId: "feed:bob:1", bookmarked: true },
        deps(store),
      ),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("cap 200: oldest evicted on add", async () => {
    const store = createMemoryKvStore();
    await writeFeedPostList(store, "alice", [makeRecord("alice", 1)]);
    const seeded: BookmarkRef[] = Array.from({ length: BOOKMARKS_CAP }, (_, i) => ({
      author: "bob",
      id: `feed:bob:${BOOKMARKS_CAP - i}`,
      savedAtMs: NOW - i * 1000,
    }));
    await store.set(feedBookmarksKey(ME), JSON.stringify(seeded), 1000);
    const add = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    expect(add.ok).toBe(true);
    const list = await listBookmarks(ME, 0, deps(store));
    expect(list.total).toBe(BOOKMARKS_CAP);
    expect(list.items[0].id).toBe("feed:alice:1");
    const raw = JSON.parse((await store.get(feedBookmarksKey(ME))) ?? "[]") as BookmarkRef[];
    expect(raw.map((r) => r.id)).not.toContain("feed:bob:1"); // oldest gone
    expect(raw.map((r) => r.id)).toContain("feed:bob:2");
  });

  it("paginates 20 per page with nextOffset", async () => {
    const store = createMemoryKvStore();
    const seeded: BookmarkRef[] = Array.from({ length: 25 }, (_, i) => ({
      author: "bob",
      id: `feed:bob:${25 - i}`,
      savedAtMs: NOW - i * 1000,
    }));
    await store.set(feedBookmarksKey(ME), JSON.stringify(seeded), 1000);
    const first = await listBookmarks(ME, 0, deps(store));
    expect(first.items).toHaveLength(20);
    expect(first.nextOffset).toBe(20);
    const second = await listBookmarks(ME, 20, deps(store));
    expect(second.items).toHaveLength(5);
    expect(second.nextOffset).toBeNull();
    expect(second.total).toBe(25);
  });

  it("quota: 100 toggle writes/day, 101st is 429; no-ops are free", async () => {
    const store = createMemoryKvStore();
    await writeFeedPostList(store, "alice", [makeRecord("alice", 1)]);
    for (let i = 0; i < 100; i++) {
      const res = await setBookmark(
        { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: i % 2 === 0 },
        deps(store),
      );
      expect(res.ok).toBe(true);
    }
    // Currently unsaved (last toggle i=99 removed it). Next change 429s.
    const over = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: true },
      deps(store),
    );
    expect(over).toMatchObject({ ok: false, status: 429, code: "rate-limited" });
    // A no-op (already in the requested state) still succeeds.
    const noop = await setBookmark(
      { identityKey: ME, author: "alice", postId: "feed:alice:1", bookmarked: false },
      deps(store),
    );
    expect(noop).toMatchObject({ ok: true, changed: false });
  });
});
