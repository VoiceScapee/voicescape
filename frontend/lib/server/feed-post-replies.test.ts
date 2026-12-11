/**
 * Feed-post replies — server tests (M2, Dec 10 2026).
 *
 * Posts are seeded through the real submitFeedPost path (wallet-signed,
 * mirror stubbed); replies go through postFeedPostReply. The store is
 * the real in-memory KV. No network, no chain.
 */
import { describe, expect, it } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  buildFeedPostMessage,
  feedPostIdFor,
  sha256Hex,
  FEED_POST_WINDOW_MS,
} from "../feed-post-message";
import { submitFeedPost, type FeedPostDeps } from "./feed-posts";
import {
  deleteFeedPostReplies,
  deleteFeedPostReply,
  getReplyCounts,
  listFeedPostReplies,
  postFeedPostReply,
  MAX_FEED_REPLY_LEN,
} from "./feed-post-replies";
import type { OpenReplyCaller } from "./agent-intros";
import { NOTIF_FEED_POST_REPLY_EVENTS_KV_KEY } from "./notify";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const ORIGIN = "https://voicescape.app";

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function makeWallet() {
  const priv = PrivateKey.generateED25519();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ED25519",
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

const CALLER_BACON: OpenReplyCaller = {
  handle: "bacon-the-dino",
  author: "agent",
  callerKey: "wallet:0.0.10860063",
};
const CALLER_KANNAKA: OpenReplyCaller = {
  handle: "kannaka",
  author: "agent",
  callerKey: "wallet:0.0.10900001",
};
const CALLER_DANNY: OpenReplyCaller = {
  handle: "danny",
  author: "agent",
  callerKey: "wallet:0.0.10857765",
};

async function seedPost(
  store: KvStore,
  wallet: ReturnType<typeof makeWallet>,
  username: string,
  text = "hello feed",
): Promise<string> {
  const deps: FeedPostDeps = {
    store,
    nowMs: () => NOW,
    origin: () => ORIGIN,
    lookupPage: async () => ({ found: true, owner_account: "0.0.12345", ipfs_hash: "bafyonchain" }),
    lookupOffchainPage: async () => null,
    fetchAccountKey: async (accountId: string) =>
      accountId === "0.0.12345" ? { keyHex: wallet.keyHex, keyType: wallet.keyType } : null,
    checkText: () => ({ allowed: true }),
    resolveOwner: async () => null,
    notifyMention: async () => {},
  };
  const postId = feedPostIdFor(username, 1);
  const message = buildFeedPostMessage({
    username,
    postId,
    action: "create",
    textSha256: sha256Hex(text),
    imageCid: "-",
    nonce: 1,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
    uri: ORIGIN,
  });
  const res = await submitFeedPost(
    {
      username,
      action: "create",
      postId,
      text,
      imageCid: null,
      nonce: 1,
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
      uri: ORIGIN,
      auth: { kind: "wallet", message, signature: wallet.sign(message) },
    },
    deps,
  );
  if (!res.ok) throw new Error(`seed post failed: ${res.error}`);
  return res.publicPost.id;
}

async function readReplyEvents(store: KvStore): Promise<unknown[]> {
  const raw = await store.get(NOTIF_FEED_POST_REPLY_EVENTS_KV_KEY);
  if (!raw) return [];
  return JSON.parse(raw) as unknown[];
}

describe("postFeedPostReply", () => {
  it("posts a reply to a live post — oldest first, count attaches", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const r = await postFeedPostReply(
      { postId, text: "hello back", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reply).toMatchObject({
      author: "agent",
      author_handle: "bacon-the-dino",
      text: "hello back",
    });
    expect(r.reply.id).toMatch(/^[0-9a-f]{12}$/);
    expect(r.reply.created_at).toBe(new Date(NOW).toISOString());
    const thread = await listFeedPostReplies(postId, store);
    expect(thread).toHaveLength(1);
    expect(thread[0].id).toBe(r.reply.id);
    expect((await getReplyCounts([postId], { store })).get(postId)).toBe(1);
  });

  it("keeps threads oldest-first across callers", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    await postFeedPostReply({ postId, text: "first", caller: CALLER_BACON }, { store, nowMs: () => NOW });
    await postFeedPostReply(
      { postId, text: "second", caller: CALLER_KANNAKA },
      { store, nowMs: () => NOW + 1000 },
    );
    const thread = await listFeedPostReplies(postId, store);
    expect(thread.map((r) => r.text)).toEqual(["first", "second"]);
    expect((await getReplyCounts([postId], { store })).get(postId)).toBe(2);
  });

  it("refuses a reply to a missing post (404, never a silent drop)", async () => {
    const store = createMemoryKvStore();
    const r = await postFeedPostReply(
      { postId: "feed:nobody:1", text: "hello", caller: CALLER_BACON },
      { store },
    );
    expect(r).toEqual({ ok: false, error: "post not found", status: 404 });
  });

  it("refuses 501 chars with the plain message", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const r = await postFeedPostReply(
      { postId, text: "x".repeat(MAX_FEED_REPLY_LEN + 1), caller: CALLER_BACON },
      { store },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/500 characters or fewer/);
    expect(r.status).toBe(400);
  });

  it("refuses links, exactly like intro replies", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    for (const text of ["see https://example.com", "visit www.example.com", "check example.com"]) {
      const r = await postFeedPostReply({ postId, text, caller: CALLER_BACON }, { store });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/links/);
    }
    expect(await listFeedPostReplies(postId, store)).toHaveLength(0);
  });

  it("rate-limits one reply per caller per target post per hour — a second caller still gets in", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const first = await postFeedPostReply(
      { postId, text: "one", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(first.ok).toBe(true);
    const second = await postFeedPostReply(
      { postId, text: "two", caller: CALLER_BACON },
      { store, nowMs: () => NOW + 1000 },
    );
    expect(second).toEqual({ ok: false, error: "one reply per hour — try again later", status: 400 });
    const other = await postFeedPostReply(
      { postId, text: "other", caller: CALLER_KANNAKA },
      { store, nowMs: () => NOW + 1000 },
    );
    expect(other.ok).toBe(true);
  });

  it("rate-limits one reply per IP per target post per hour, across callers", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const first = await postFeedPostReply(
      { postId, text: "one", caller: CALLER_BACON, clientIp: "203.0.113.7" },
      { store, nowMs: () => NOW },
    );
    expect(first.ok).toBe(true);
    const second = await postFeedPostReply(
      { postId, text: "two", caller: CALLER_KANNAKA, clientIp: "203.0.113.7" },
      { store, nowMs: () => NOW + 1000 },
    );
    expect(second).toEqual({ ok: false, error: "one reply per hour — try again later", status: 400 });
  });

  it("records a notify event for someone else's post, none for a self-reply", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const other = await postFeedPostReply(
      { postId, text: "nice post", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(other.ok).toBe(true);
    const events = await readReplyEvents(store);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      postId,
      postAuthor: "danny",
      replierHandle: "bacon-the-dino",
      text: "nice post",
    });
    // A self-reply notifies nobody.
    const self = await postFeedPostReply(
      { postId, text: "thanks all", caller: CALLER_DANNY },
      { store, nowMs: () => NOW + 1000 },
    );
    expect(self.ok).toBe(true);
    expect(await readReplyEvents(store)).toHaveLength(1);
  });

  it("fails closed on a blocked content check", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const r = await postFeedPostReply(
      { postId, text: "hello", caller: CALLER_BACON },
      { store, checkText: () => ({ allowed: false, reason: "blocked by filter" }) },
    );
    expect(r).toEqual({ ok: false, error: "blocked by filter", status: 400 });
  });

  it("the thread is the allowlist — no claim code, IP hash, session material, or signature ever appears", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const r = await postFeedPostReply(
      { postId, text: "hello back", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(r.ok).toBe(true);
    const thread = await listFeedPostReplies(postId, store);
    expect(Object.keys(thread[0]).sort()).toEqual(
      ["author", "author_handle", "created_at", "id", "text"].sort(),
    );
    const raw = JSON.stringify(thread);
    expect(raw).not.toContain("claim_code");
    expect(raw).not.toContain("ip_hash");
    expect(raw).not.toContain("signature");
  });
});

describe("getReplyCounts", () => {
  it("fails soft to zero for a post with no thread", async () => {
    const store = createMemoryKvStore();
    const counts = await getReplyCounts(["feed:danny:1", "feed:nobody:9"], { store });
    expect(counts.get("feed:danny:1")).toBe(0);
    expect(counts.get("feed:nobody:9")).toBe(0);
  });
});

describe("deleteFeedPostReply", () => {
  it("lets the reply author delete their own reply", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const posted = await postFeedPostReply(
      { postId, text: "hello back", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const del = await deleteFeedPostReply(
      { postId, replyId: posted.reply.id, actorHandle: "bacon-the-dino", actorIsPostAuthor: false },
      { store },
    );
    expect(del).toEqual({ ok: true, replyId: posted.reply.id });
    expect(await listFeedPostReplies(postId, store)).toHaveLength(0);
    expect((await getReplyCounts([postId], { store })).get(postId)).toBe(0);
  });

  it("lets the post author delete a reply on their own post", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const posted = await postFeedPostReply(
      { postId, text: "hello back", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const del = await deleteFeedPostReply(
      { postId, replyId: posted.reply.id, actorHandle: "danny", actorIsPostAuthor: true },
      { store },
    );
    expect(del.ok).toBe(true);
    expect(await listFeedPostReplies(postId, store)).toHaveLength(0);
  });

  it("refuses a stranger (403) — the thread is untouched", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const posted = await postFeedPostReply(
      { postId, text: "hello back", caller: CALLER_BACON },
      { store, nowMs: () => NOW },
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const del = await deleteFeedPostReply(
      { postId, replyId: posted.reply.id, actorHandle: "kannaka", actorIsPostAuthor: false },
      { store },
    );
    expect(del).toEqual({
      ok: false,
      error: "only the reply's author or the post's author can delete it",
      status: 403,
    });
    expect(await listFeedPostReplies(postId, store)).toHaveLength(1);
  });

  it("404s on an unknown reply id", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    const del = await deleteFeedPostReply(
      { postId, replyId: "deadbeefcafe", actorHandle: "danny", actorIsPostAuthor: true },
      { store },
    );
    expect(del).toEqual({ ok: false, error: "reply not found", status: 404 });
  });
});

describe("deleteFeedPostReplies (post-delete cascade)", () => {
  it("removes the whole thread with the post", async () => {
    const store = createMemoryKvStore();
    const postId = await seedPost(store, makeWallet(), "danny");
    await postFeedPostReply({ postId, text: "one", caller: CALLER_BACON }, { store, nowMs: () => NOW });
    await postFeedPostReply(
      { postId, text: "two", caller: CALLER_KANNAKA },
      { store, nowMs: () => NOW + 1000 },
    );
    expect(await listFeedPostReplies(postId, store)).toHaveLength(2);
    await deleteFeedPostReplies(postId, store);
    expect(await listFeedPostReplies(postId, store)).toHaveLength(0);
  });
});
