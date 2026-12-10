/**
 * Feed likes — server submit/count tests.
 *
 * The liker key comes from a throwaway Hiero keypair, exactly like the
 * signed-page-update tests. The KV store is the real in-memory store.
 * Target existence is stubbed (the real checks live in the feed-posts
 * and intro stores); the unknown-target path is covered here.
 */
import { describe, expect, it } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  buildFeedLikeMessage,
  FEED_LIKE_WINDOW_MS,
} from "../feed-like-message";
import {
  getLikeCounts,
  getLikeState,
  getNextFeedLikeNonce,
  likerKeyFor,
  submitFeedLike,
  type FeedLikeDeps,
  type SubmitFeedLikeInput,
} from "./feed-likes";
import type { SocialNotif } from "./notify";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";
const TARGET = "feed-post:feed:danny:1";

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

interface Fixture {
  deps: FeedLikeDeps;
  store: KvStore;
  sign: (message: string) => string;
  likerAccount: string;
  likerKey: string;
  notifications: { wallet: string; notif: SocialNotif }[];
  targetExists: (t: string) => boolean;
}

function makeFixture(wallet: ReturnType<typeof makeWalletEd25519>): Fixture {
  const store = createMemoryKvStore();
  const likerAccount = "0.0.999";
  const likerKey = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const notifications: { wallet: string; notif: SocialNotif }[] = [];
  let targetExists = (_t: string) => true;
  const f: Fixture = {
    store,
    sign: wallet.sign,
    likerAccount,
    likerKey,
    notifications,
    targetExists: (t: string) => targetExists(t),
    deps: {
      store,
      nowMs: () => NOW,
      origin: () => ORIGIN,
      fetchAccountKey: async (accountId: string) =>
        accountId === likerAccount ? { keyHex: wallet.keyHex, keyType: wallet.keyType } : null,
      targetExists: async (t: string) => targetExists(t),
      resolveAuthorWallet: async () => "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      notifyLike: async (w, notif) => {
        notifications.push({ wallet: w, notif });
      },
    },
  };
  return f;
}

function buildInput(
  f: Fixture,
  over: Partial<SubmitFeedLikeInput> & { target?: string; action?: "like" | "unlike" } = {},
): SubmitFeedLikeInput {
  const nonce = over.nonce ?? 1;
  const target = over.target ?? TARGET;
  const action = over.action ?? "like";
  const message = buildFeedLikeMessage({
    target,
    action,
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_LIKE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
  });
  return {
    target,
    action,
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_LIKE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    auth: {
      kind: "wallet",
      message,
      signature: f.sign(message),
      likerAccount: f.likerAccount,
      likerKey: f.likerKey,
    },
    ...over,
  };
}

describe("submitFeedLike — wallet path", () => {
  it("likes a target, counts once, notifies the author with the reaction type", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state).toEqual({ target: TARGET, count: 1, likedByMe: true });
    expect(res.nextNonce).toBe(2);
    expect(f.notifications).toHaveLength(1);
    expect(f.notifications[0].wallet).toBe("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(f.notifications[0].notif.type).toBe("reaction");
    expect(f.notifications[0].notif.id).toBe(`reaction:${TARGET}:${f.likerKey}`);
    expect(f.notifications[0].notif.url).toBe("/danny");
    // The read path serves the count, never the liker list.
    const state = await getLikeState(TARGET, f.likerKey, f.deps);
    expect(state).toEqual({ target: TARGET, count: 1, likedByMe: true });
    expect(JSON.stringify(state)).not.toContain(f.likerKey);
  });

  it("liking twice with a fresh nonce stays one like and does not re-notify", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedLike(buildInput(f, { nonce: 1 }), f.deps)).ok).toBe(true);
    const again = await submitFeedLike(buildInput(f, { nonce: 2 }), f.deps);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.state.count).toBe(1);
    expect(f.notifications).toHaveLength(1);
  });

  it("unlikes back to zero and never notifies", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedLike(buildInput(f, { nonce: 1 }), f.deps)).ok).toBe(true);
    const res = await submitFeedLike(buildInput(f, { nonce: 2, action: "unlike" }), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state).toEqual({ target: TARGET, count: 0, likedByMe: false });
    expect(f.notifications).toHaveLength(1); // only the like notified
  });

  it("unliking without a like is a no-op success", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(buildInput(f, { action: "unlike" }), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.count).toBe(0);
    expect(f.notifications).toEqual([]);
  });

  it("rejects a signature from another key", async () => {
    const f = makeFixture(makeWalletEd25519());
    const other = makeWalletEd25519();
    const input = buildInput(f);
    if (input.auth.kind === "wallet") input.auth.signature = other.sign(input.auth.message);
    const res = await submitFeedLike(input, f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-signature");
    expect(res.status).toBe(401);
    expect((await getLikeState(TARGET, f.likerKey, f.deps)).count).toBe(0);
  });

  it("rejects a like on an unknown target", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(buildInput(f), {
      ...f.deps,
      targetExists: async () => false,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("not-found");
    expect(res.status).toBe(404);
  });

  it("rejects a bad target shape", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(buildInput(f, { target: "post:nope" }), f.deps);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad-target");
  });

  it("replays the identical signature idempotently; a reused nonce conflicts", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedLike(buildInput(f, { nonce: 1 }), f.deps)).ok).toBe(true);
    const replay = await submitFeedLike(buildInput(f, { nonce: 1 }), f.deps);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replayed).toBe(true);
    expect(replay.state.count).toBe(1);
    // Same nonce, different action → conflict.
    const conflict = await submitFeedLike(buildInput(f, { nonce: 1, action: "unlike" }), f.deps);
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.code).toBe("nonce-reused");
  });
});

describe("submitFeedLike — code/passkey session path", () => {
  function sessionInput(
    f: Fixture,
    over: Partial<SubmitFeedLikeInput> = {},
  ): SubmitFeedLikeInput {
    return {
      target: TARGET,
      action: "like",
      nonce: 1,
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + FEED_LIKE_WINDOW_MS).toISOString(),
      uri: ORIGIN,
      auth: {
        kind: "session",
        session: { address: "0xcodeidentity", authMethod: "code", username: "alice" },
      },
      ...over,
    };
  }

  it("likes from a code session under code:<handle>", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(sessionInput(f), f.deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.count).toBe(1);
    const state = await getLikeState(TARGET, likerKeyFor({ address: "x", authMethod: "code", username: "alice" }), f.deps);
    expect(state.likedByMe).toBe(true);
    // A different code user is a different liker.
    const other = await getLikeState(TARGET, likerKeyFor({ address: "y", authMethod: "code", username: "bob" }), f.deps);
    expect(other.likedByMe).toBe(false);
    expect(other.count).toBe(1);
  });

  it("rejects a wallet session taking the session path — wallets must sign", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitFeedLike(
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
  });
});

describe("getLikeCounts + getNextFeedLikeNonce", () => {
  it("batches counts and tracks liked-by-me per target", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitFeedLike(buildInput(f, { target: TARGET }), f.deps)).ok).toBe(true);
    const counts = await getLikeCounts([TARGET, "intro:lev"], f.likerKey, f.deps);
    expect(counts.get(TARGET)).toEqual({ target: TARGET, count: 1, likedByMe: true });
    expect(counts.get("intro:lev")).toEqual({ target: "intro:lev", count: 0, likedByMe: false });
  });

  it("nonces start at 1 and follow likes", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect(await getNextFeedLikeNonce(f.likerKey, f.deps)).toBe(1);
    expect((await submitFeedLike(buildInput(f, { nonce: 1 }), f.deps)).ok).toBe(true);
    expect(await getNextFeedLikeNonce(f.likerKey, f.deps)).toBe(2);
  });
});
