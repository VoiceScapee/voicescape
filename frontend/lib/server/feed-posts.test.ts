/**
 * Feed posts — server submit/list tests.
 *
 * Mirror node is stubbed (no network); the owner key comes from a
 * throwaway Hiero keypair, exactly like the signed-page-update tests.
 * The KV store is the real in-memory store.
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
import {
  addFeedPostIndexRef,
  getNextFeedPostNonce,
  listFeedPosts,
  readFeedPostsIndex,
  removeFeedPostIndexRef,
  submitFeedPost,
  FEED_POSTS_DAILY_LIMIT,
  FEED_POSTS_INDEX_CAP,
  FEED_POSTS_INDEX_KEY,
  FEED_POSTS_TTL_MS,
  type FeedPostDeps,
  type SubmitFeedPostInput,
} from "./feed-posts";
import type { SocialNotif } from "./notify";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function makeWalletEd25519() {
  const priv = PrivateKey.generateED25519();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ED25519",
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

function makeWalletEcdsa() {
  const priv = PrivateKey.generateECDSA();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ECDSA_SECP256K1",
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

interface Fixture {
  deps: FeedPostDeps;
  store: KvStore;
  sign: (message: string) => string;
  keyType: string;
  mentions: SocialNotif[];
  mentionedWallets: string[];
}

function makeFixture(wallet: ReturnType<typeof makeWalletEd25519>): Fixture {
  const store = createMemoryKvStore();
  const ownerAccount = "0.0.12345";
  const mentions: SocialNotif[] = [];
  const mentionedWallets: string[] = [];
  return {
    store,
    sign: wallet.sign,
    keyType: wallet.keyType,
    mentions,
    mentionedWallets,
    deps: {
      store,
      nowMs: () => NOW,
      origin: () => ORIGIN,
      lookupPage: async () => ({ found: true, owner_account: ownerAccount, ipfs_hash: "bafyonchain" }),
      lookupOffchainPage: async () => null,
      fetchAccountKey: async (accountId: string) =>
        accountId === ownerAccount ? { keyHex: wallet.keyHex, keyType: wallet.keyType } : null,
      checkText: () => ({ allowed: true }),
      resolveOwner: async (username: string) =>
        username === "alice" ? "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : null,
      notifyMention: async (w, notif) => {
        mentionedWallets.push(w);
        mentions.push(notif);
      },
    },
  };
}

function buildInput(
  f: Fixture,
  over: Partial<SubmitFeedPostInput> & { text?: string; imageCid?: string | null } = {},
): SubmitFeedPostInput {
  const nonce = over.nonce ?? 1;
  const text = over.text ?? "hello feed";
  const imageCid = over.imageCid ?? null;
  const action = over.action ?? "create";
  const postId =
    action === "create" ? feedPostIdFor("danny", nonce) : (over.postId ?? feedPostIdFor("danny", 1));
  const message = buildFeedPostMessage({
    username: "danny",
    postId,
    action,
    textSha256: sha256Hex(action === "delete" ? "" : text),
    imageCid: action === "delete" ? "-" : (imageCid ?? "-"),
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
    uri: ORIGIN,
  });
  return {
    username: "danny",
    action,
    postId,
    text,
    imageCid,
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    auth: { kind: "wallet", message, signature: f.sign(message) },
    ...over,
  };
}

describe("submitFeedPost — wallet path", () => {
  it("creates a post, stores the signature, serves only the public shape", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(buildInput(f, { text: "hello #voicescape @alice" }), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.id).toBe("feed:danny:1");
    expect(res.record.hashtags).toEqual(["voicescape"]);
    expect(res.record.mentions).toEqual(["alice"]);
    expect(res.record.source).toBe("signed");
    expect(res.record.authMethod).toBe("wallet");
    expect(res.nextNonce).toBe(2);
    // The public shape carries no message, signature, or signer account.
    expect(res.publicPost).toEqual({
      id: "feed:danny:1",
      username: "danny",
      text: "hello #voicescape @alice",
      imageCid: null,
      hashtags: ["voicescape"],
      mentions: ["alice"],
      nonce: 1,
      createdAtMs: NOW,
      editedAtMs: null,
      source: "signed",
      likeCount: 0,
      likedByMe: false,
      replyCount: 0,
    kind: "post",
      repostOf: null,
      original: null,
      repostCount: 0,
      viewerReposted: false,
      mentionLinks: [],
      room: "general",
      postType: "post",
      safe_text: "hello #voicescape @alice",
      content_warnings: [],
    });
    expect(JSON.stringify(res.publicPost)).not.toContain("SEED");
    expect("message" in res.publicPost).toBe(false);
    expect("signature" in res.publicPost).toBe(false);
    expect("signerAccountId" in res.publicPost).toBe(false);
    // …and the stored list serves the same allowlist.
    const listed = await listFeedPosts("danny", f.deps);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEqual(res.publicPost);
    expect(JSON.stringify(listed)).not.toContain(res.record.signature);
    // The mention reached alice's inbox as the existing `mention` type.
    expect(f.mentionedWallets).toEqual(["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    expect(f.mentions[0].type).toBe("mention");
    expect(f.mentions[0].id).toBe("mention:feed:feed:danny:1:alice");
    expect(f.mentions[0].url).toBe("/danny");
  });

  it("creates a post with an image CID", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(buildInput(f, { imageCid: "bafyimagecid1" }), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.publicPost.imageCid).toBe("bafyimagecid1");
  });

  it("accepts an ECDSA wallet signature", async () => {
    const f = makeFixture(makeWalletEcdsa());
    const res = await submitFeedPost(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
  });

  it("rejects a signature from another key", async () => {
    const f = makeFixture(makeWalletEd25519());
    const other = makeWalletEd25519();
    const input = buildInput(f);
    if (input.auth.kind === "wallet") input.auth.signature = other.sign(input.auth.message);
    const res = await submitFeedPost(input, f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-signature");
    expect(res.status).toBe(401);
    expect(await listFeedPosts("danny", f.deps)).toEqual([]);
  });

  it("rejects a message whose text was swapped after signing", async () => {
    const f = makeFixture(makeWalletEd25519());
    const input = buildInput(f, { text: "original" });
    input.text = "swapped after signing";
    const res = await submitFeedPost(input, f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-message");
  });

  it("rejects a stale message", async () => {
    const f = makeFixture(makeWalletEd25519());
    const input = buildInput(f);
    input.issuedAt = new Date(NOW - FEED_POST_WINDOW_MS - 60_000).toISOString();
    input.expiresAt = new Date(NOW - 60_000).toISOString();
    if (input.auth.kind === "wallet") {
      const message = buildFeedPostMessage({
        username: "danny",
        postId: feedPostIdFor("danny", 1),
        action: "create",
        textSha256: sha256Hex("hello feed"),
        imageCid: "-",
        nonce: 1,
        issuedAt: input.issuedAt,
        expiresAt: input.expiresAt,
        uri: ORIGIN,
      });
      input.auth.message = message;
      input.auth.signature = f.sign(message);
    }
    const res = await submitFeedPost(input, f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-message");
  });

  it("rejects empty and over-long text", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f, { text: "   " }), f.deps)).ok).toBe(false);
    expect(
      (await submitFeedPost(buildInput(f, { text: "x".repeat(1001) }), f.deps)).ok,
    ).toBe(false);
    expect(await listFeedPosts("danny", f.deps)).toEqual([]);
  });

  it("rejects blocked content", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(buildInput(f), {
      ...f.deps,
      checkText: () => ({ allowed: false, reason: "feed post blocked: no spam" }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("content-blocked");
  });

  it("rejects an unknown page", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(buildInput(f), {
      ...f.deps,
      lookupPage: async () => ({ found: false }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("owner-unknown");
    expect(res.status).toBe(404);
  });

  it("replays the identical signature idempotently; a reused nonce conflicts", async () => {
    const f = makeFixture(makeWalletEd25519());
    const first = await submitFeedPost(buildInput(f), f.deps);
    expect(first.ok).toBe(true);
    const replay = await submitFeedPost(buildInput(f), f.deps);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replayed).toBe(true);
    expect(await listFeedPosts("danny", f.deps)).toHaveLength(1);
    // Same nonce, different text → conflict, not a second post.
    const conflict = await submitFeedPost(buildInput(f, { text: "different" }), f.deps);
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.code).toBe("nonce-reused");
    expect(conflict.status).toBe(409);
  });

  it("enforces the daily cap", async () => {
    const f = makeFixture(makeWalletEd25519());
    for (let n = 1; n <= FEED_POSTS_DAILY_LIMIT; n++) {
      const res = await submitFeedPost(buildInput(f, { nonce: n, text: `post ${n}` }), f.deps);
      expect(res.ok).toBe(true);
    }
    const over = await submitFeedPost(
      buildInput(f, { nonce: FEED_POSTS_DAILY_LIMIT + 1, text: "one too many" }),
      f.deps,
    );
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.code).toBe("rate-limited");
    expect(over.status).toBe(429);
  });

  it("skips self-mentions and unknown mentions", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(
      buildInput(f, { text: "hi @danny and @ghost" }),
      f.deps,
    );
    expect(res.ok).toBe(true);
    expect(f.mentions).toEqual([]);
  });
});

describe("submitFeedPost — edit/delete", () => {
  it("edits the owner's post, keeps the id + created time, marks edited", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f, { text: "v1" }), f.deps)).ok).toBe(true);
    const res = await submitFeedPost(
      buildInput(f, { action: "edit", nonce: 2, text: "v2 #edited" }),
      f.deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.id).toBe("feed:danny:1");
    expect(res.record.text).toBe("v2 #edited");
    expect(res.record.createdAtMs).toBe(NOW);
    expect(res.record.editedAtMs).toBe(NOW);
    expect(res.record.nonce).toBe(2);
    expect(res.publicPost.editedAtMs).toBe(NOW);
    expect(await getNextFeedPostNonce("danny", f.deps)).toBe(3);
  });

  it("deletes the owner's post", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    const res = await submitFeedPost(buildInput(f, { action: "delete", nonce: 2 }), f.deps);
    expect(res.ok).toBe(true);
    expect(await listFeedPosts("danny", f.deps)).toEqual([]);
  });

  it("404s editing or deleting a missing post", async () => {
    const f = makeFixture(makeWalletEd25519());
    const edit = await submitFeedPost(buildInput(f, { action: "edit", nonce: 1 }), f.deps);
    expect(edit.ok).toBe(false);
    if (edit.ok) return;
    expect(edit.code).toBe("not-found");
    const del = await submitFeedPost(buildInput(f, { action: "delete", nonce: 1 }), f.deps);
    expect(del.ok).toBe(false);
    if (del.ok) return;
    expect(del.code).toBe("not-found");
  });

  it("rejects an edit signed by another key", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    const other = makeWalletEd25519();
    const input = buildInput(f, { action: "edit", nonce: 2, text: "hijack" });
    if (input.auth.kind === "wallet") input.auth.signature = other.sign(input.auth.message);
    const res = await submitFeedPost(input, f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-signature");
  });
});

describe("submitFeedPost — code/passkey session path", () => {
  function sessionInput(
    f: Fixture,
    over: Partial<SubmitFeedPostInput> = {},
  ): SubmitFeedPostInput {
    return {
      username: "danny",
      action: "create",
      postId: feedPostIdFor("danny", 1),
      text: "posted from a code session",
      imageCid: null,
      nonce: 1,
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
      uri: ORIGIN,
      auth: {
        kind: "session",
        session: { address: "0xcodeidentity", authMethod: "code", username: "danny" },
      },
      ...over,
    };
  }

  it("creates a post from a code session on a free off-chain page", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(sessionInput(f), {
      ...f.deps,
      lookupPage: async () => ({ found: false }),
      lookupOffchainPage: async () => ({ username: "danny" }),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.authMethod).toBe("code");
    expect(res.record.message).toBeNull();
    expect(res.record.signature).toBeNull();
    expect(res.record.signerAccountId).toBeNull();
  });

  it("creates a post from a passkey session on an on-chain page", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(
      sessionInput(f, {
        auth: {
          kind: "session",
          session: { address: "0xpasskeyidentity", authMethod: "passkey", username: "danny" },
        },
      }),
      f.deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.authMethod).toBe("passkey");
  });

  it("rejects a code session for another handle", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(
      sessionInput(f, {
        auth: {
          kind: "session",
          session: { address: "0xother", authMethod: "code", username: "alice" },
        },
      }),
      f.deps,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("wrong-page");
    expect(res.status).toBe(403);
  });

  it("rejects a wallet session taking the session path — wallets must sign", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(
      sessionInput(f, {
        auth: {
          kind: "session",
          session: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", authMethod: "wallet" },
        },
      }),
      f.deps,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("must-sign");
    expect(res.status).toBe(401);
  });

  it("rejects a code session when the page exists nowhere", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedPost(sessionInput(f), {
      ...f.deps,
      lookupPage: async () => ({ found: false }),
      lookupOffchainPage: async () => null,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("owner-unknown");
    expect(res.status).toBe(404);
  });
});

describe("getNextFeedPostNonce", () => {
  it("starts at 1 and follows creates + edits", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect(await getNextFeedPostNonce("danny", f.deps)).toBe(1);
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    expect(await getNextFeedPostNonce("danny", f.deps)).toBe(2);
  });
});

describe("feed-posts:index — the global Everyone index (M1)", () => {
  it("create adds a ref, newest first", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    expect(await readFeedPostsIndex(f.store)).toEqual([
      { username: "danny", postId: "feed:danny:1", createdAtMs: NOW },
    ]);
  });

  it("a second create prepends; the list stays newest-first", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    expect((await submitFeedPost(buildInput(f, { nonce: 2, text: "second" }), f.deps)).ok).toBe(
      true,
    );
    const index = await readFeedPostsIndex(f.store);
    expect(index.map((r) => r.postId)).toEqual(["feed:danny:2", "feed:danny:1"]);
    expect(index[0]?.createdAtMs).toBe(NOW);
  });

  it("edit leaves the index alone (created time never changes)", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f, { text: "v1" }), f.deps)).ok).toBe(true);
    const res = await submitFeedPost(
      buildInput(f, { action: "edit", nonce: 2, text: "v2 #edited" }),
      f.deps,
    );
    expect(res.ok).toBe(true);
    expect(await readFeedPostsIndex(f.store)).toEqual([
      { username: "danny", postId: "feed:danny:1", createdAtMs: NOW },
    ]);
  });

  it("delete removes the ref", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedPost(buildInput(f), f.deps)).ok).toBe(true);
    expect((await submitFeedPost(buildInput(f, { action: "delete", nonce: 2 }), f.deps)).ok).toBe(
      true,
    );
    expect(await readFeedPostsIndex(f.store)).toEqual([]);
  });

  it("a replayed create does not duplicate the ref", async () => {
    const f = makeFixture(makeWalletEd25519());
    const first = await submitFeedPost(buildInput(f), f.deps);
    expect(first.ok).toBe(true);
    const replay = await submitFeedPost(buildInput(f), f.deps);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replayed).toBe(true);
    expect(await readFeedPostsIndex(f.store)).toEqual([
      { username: "danny", postId: "feed:danny:1", createdAtMs: NOW },
    ]);
  });

  it("caps at 500 refs, newest first — the oldest falls off", async () => {
    const f = makeFixture(makeWalletEd25519());
    for (let i = 1; i <= FEED_POSTS_INDEX_CAP; i++) {
      await addFeedPostIndexRef(f.store, {
        username: "danny",
        postId: `feed:danny:${i}`,
        createdAtMs: NOW + i,
      });
    }
    await addFeedPostIndexRef(f.store, {
      username: "danny",
      postId: `feed:danny:${FEED_POSTS_INDEX_CAP + 1}`,
      createdAtMs: NOW + FEED_POSTS_INDEX_CAP + 1,
    });
    const index = await readFeedPostsIndex(f.store);
    expect(index).toHaveLength(FEED_POSTS_INDEX_CAP);
    expect(index[0]?.postId).toBe(`feed:danny:${FEED_POSTS_INDEX_CAP + 1}`);
    expect(index[index.length - 1]?.postId).toBe("feed:danny:2");
  });

  it("corrupt index rows never served", async () => {
    const f = makeFixture(makeWalletEd25519());
    await f.store.set(
      FEED_POSTS_INDEX_KEY,
      JSON.stringify([
        { username: "danny", postId: "feed:danny:1", createdAtMs: NOW },
        "junk",
        { username: "x" },
        { username: "danny", postId: "not-a-post-id", createdAtMs: NOW },
      ]),
      FEED_POSTS_TTL_MS,
    );
    expect(await readFeedPostsIndex(f.store)).toEqual([
      { username: "danny", postId: "feed:danny:1", createdAtMs: NOW },
    ]);
  });

  it("removing a missing ref is a no-op (no rewrite)", async () => {
    const f = makeFixture(makeWalletEd25519());
    await removeFeedPostIndexRef(f.store, "feed:danny:1");
    expect(await readFeedPostsIndex(f.store)).toEqual([]);
    expect(await f.store.get(FEED_POSTS_INDEX_KEY)).toBeNull();
  });

  it("a failed index write fails the post — nothing stored, no silent divergence", async () => {
    const f = makeFixture(makeWalletEd25519());
    const origSet = f.store.set.bind(f.store);
    f.store.set = async (key: string, value: string, ttlMs: number) => {
      if (key === FEED_POSTS_INDEX_KEY) throw new Error("index down");
      return origSet(key, value, ttlMs);
    };
    const res = await submitFeedPost(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("store-unavailable");
    expect(res.status).toBe(503);
    expect(await listFeedPosts("danny", f.deps)).toEqual([]);
    expect(await readFeedPostsIndex(f.store)).toEqual([]);
  });
});
