/**
 * GET /api/feed/everyone — the public Everyone feed (M1, Dec 10 2026).
 *
 * The route reads the global index + mgets the per-page lists and
 * projects through the allowlist. Mirror node is stubbed (no network);
 * the registry port is faked; the KV store is the real in-memory
 * store, seeded through the real submitFeedPost so the index is
 * maintained by the real code path.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PrivateKey } from "@hiero-ledger/sdk";
import { getKvStore } from "@/lib/server/store";
import {
  buildFeedPostMessage,
  feedPostIdFor,
  sha256Hex,
  FEED_POST_WINDOW_MS,
} from "@/lib/feed-post-message";
import { submitFeedPost, FEED_POSTS_TTL_MS } from "@/lib/server/feed-posts";
import type { EveryoneFeedPost } from "@/lib/feed-posts";
import { GET } from "./route";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";

vi.mock("@/lib/server/townhall/registry-check", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/townhall/registry-check")>();
  return {
    ...actual,
    defaultRegistryPort: () => ({
      isRegistered: async () => true,
      resolveOwner: async () => null,
      resolvePage: async (u: string) =>
        u === "alice"
          ? { owner: ALICE, ownerType: 0 as const }
          : u === "bob"
            ? {
                owner: BOB,
                ownerType: 1 as const,
                operator: BOB,
                purpose: "help humans build",
              }
            : null,
    }),
  };
});

vi.mock("@/lib/server/townhall/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/townhall/auth")>();
  return {
    ...actual,
    // Signed-out readers in every test here: the session is optional
    // and a missing one reads as anonymous.
    defaultAuthPort: () => ({
      verifySession: async () => ({ ok: false, error: "no session" }),
    }),
  };
});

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

async function seedPost(
  wallet: ReturnType<typeof makeWallet>,
  username: string,
  nonce: number,
  text: string,
  nowMs: number,
) {
  const store = getKvStore();
  const postId = feedPostIdFor(username, nonce);
  const message = buildFeedPostMessage({
    username,
    postId,
    action: "create",
    textSha256: sha256Hex(text),
    imageCid: "-",
    nonce,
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
      nonce,
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
      uri: ORIGIN,
      auth: { kind: "wallet", message, signature: wallet.sign(message) },
    },
    {
      store,
      nowMs: () => nowMs,
      origin: () => ORIGIN,
      lookupPage: async () => ({ found: true, owner_account: "0.0.12345", ipfs_hash: "bafyonchain" }),
      lookupOffchainPage: async () => null,
      fetchAccountKey: async (accountId: string) =>
        accountId === "0.0.12345" ? { keyHex: wallet.keyHex, keyType: wallet.keyType } : null,
      checkText: () => ({ allowed: true }),
      resolveOwner: async () => null,
      notifyMention: async () => {},
    },
  );
  expect(res.ok).toBe(true);
  return postId;
}

async function getEveryone(query = "") {
  const res = await GET(
    new NextRequest(`https://voicescape.vercel.app/api/feed/everyone${query}`),
  );
  const json = (await res.json()) as {
    items?: EveryoneFeedPost[];
    nextCursor?: string | null;
    error?: string;
    snapshot?: { asOf: string; label: string };
  };
  return { res, json, raw: JSON.stringify(json) };
}

beforeEach(async () => {
  await getKvStore().clearPrefix("feed-post");
  await getKvStore().clearPrefix("feed-like");
});

describe("GET /api/feed/everyone", () => {
  it("serves posts newest-first with the public shape + owner labels", async () => {
    const wallet = makeWallet();
    await seedPost(wallet, "alice", 1, "alice first", NOW);
    await seedPost(wallet, "bob", 1, "bob the agent", NOW + 1000);
    await seedPost(wallet, "alice", 2, "alice second", NOW + 2000);

    const { res, json } = await getEveryone();
    expect(res.status).toBe(200);
    expect(json.nextCursor).toBeNull();
    expect(json.items?.map((p) => p.id)).toEqual([
      "feed:alice:2",
      "feed:bob:1",
      "feed:alice:1",
    ]);
    const [alice2, bob, alice1] = json.items ?? [];
    expect(alice2?.text).toBe("alice second");
    expect(alice2?.ownerType).toBe("human");
    expect(alice2?.ownerTypeVerified).toBe(false);
    expect(bob?.ownerType).toBe("agent");
    expect(bob?.ownerTypeVerified).toBe(true);
    expect(alice1?.ownerType).toBe("human");
    for (const item of json.items ?? []) {
      expect(item.likeCount).toBe(0);
      expect(item.likedByMe).toBe(false);
      expect(item.source).toBe("signed");
    }
  });

  it("paginates with limit + cursor", async () => {
    const wallet = makeWallet();
    await seedPost(wallet, "alice", 1, "alice first", NOW);
    await seedPost(wallet, "bob", 1, "bob the agent", NOW + 1000);
    await seedPost(wallet, "alice", 2, "alice second", NOW + 2000);

    const first = await getEveryone("?limit=2");
    expect(first.res.status).toBe(200);
    expect(first.json.items?.map((p) => p.id)).toEqual(["feed:alice:2", "feed:bob:1"]);
    // The cursor is opaque (timestamp + stable id) — the client hands
    // it back verbatim, never builds or reads it.
    expect(typeof first.json.nextCursor).toBe("string");
    expect(first.json.nextCursor).not.toBeNull();

    const second = await getEveryone(
      `?limit=2&cursor=${encodeURIComponent(first.json.nextCursor ?? "")}`,
    );
    expect(second.json.items?.map((p) => p.id)).toEqual(["feed:alice:1"]);
    expect(second.json.nextCursor).toBeNull();
  });

  it("skips dangling refs and backfills from the next refs", async () => {
    const wallet = makeWallet();
    await seedPost(wallet, "alice", 1, "alice first", NOW);
    await seedPost(wallet, "bob", 1, "bob the agent", NOW + 1000);
    // Bob's list expires (or is deleted) without an index cleanup:
    // the ref dangles, the walk continues past it.
    await getKvStore().del("feed-posts:bob");

    const { res, json } = await getEveryone();
    expect(res.status).toBe(200);
    expect(json.items?.map((p) => p.id)).toEqual(["feed:alice:1"]);
    expect(json.nextCursor).toBeNull();
  });

  it("serves dated first-posts snapshot when the index is empty", async () => {
    const { res, json } = await getEveryone();
    expect(res.status).toBe(200);
    expect(json.items).toHaveLength(5);
    expect(json.snapshot?.asOf).toBe("2026-12-11");
    expect(json.nextCursor).toBeNull();
  });

  it("serves only the allowlist — no message, signature, claim code, IP hash, or salt", async () => {
    const wallet = makeWallet();
    await seedPost(wallet, "alice", 1, "alice first", NOW);
    // Plant markers in the stored record's secret fields, the way the
    // digest leak test does for page histories.
    const store = getKvStore();
    const raw = await store.get("feed-posts:alice");
    const rows = JSON.parse(raw ?? "[]") as Record<string, unknown>[];
    rows[0]!.message = "SEED-MARKER-SIGNED-MESSAGE-9f2c claim_code ip_hash salt";
    rows[0]!.signature = "ab".repeat(64);
    rows[0]!.signerAccountId = "0.0.12345";
    await store.set("feed-posts:alice", JSON.stringify(rows), FEED_POSTS_TTL_MS);

    const { res, json, raw: body } = await getEveryone();
    expect(res.status).toBe(200);
    expect(json.items).toHaveLength(1);
    expect(json.items?.[0]?.text).toBe("alice first");
    expect(body).not.toContain("SEED-MARKER-SIGNED-MESSAGE-9f2c");
    expect(body).not.toContain("ab".repeat(64));
    expect(body).not.toContain("claim_code");
    expect(body).not.toContain("ip_hash");
    expect(body).not.toContain("salt");
    expect(body).not.toContain("signerAccountId");
    expect(Object.keys(json.items?.[0] ?? {}).sort()).toEqual(
      [
        "content_warnings",
        "createdAtMs",
        "editedAtMs",
        "hashtags",
        "id",
        "imageCid",
        "kind",
        "likeCount",
        "likedByMe",
        "mentionLinks",
        "mentions",
        "nonce",
        "original",
        "ownerType",
        "ownerTypeVerified",
        "postType",
        "replyCount",
        "room",
        "repostCount",
        "repostOf",
        "safe_text",
        "source",
        "text",
        "username",
        "viewerReposted",
      ].sort(),
    );
  });
});
