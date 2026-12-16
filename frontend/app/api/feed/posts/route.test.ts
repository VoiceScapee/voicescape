/**
 * GET/POST /api/feed/posts — route tests.
 *
 * Auth is mocked (wallet + code sessions); submitFeedPost is mocked
 * (the real submit is covered in lib/server/feed-posts.test.ts); the
 * list path reads the REAL in-memory store seeded with a full record,
 * so the GET test is the seeded leak-surface check: the signed message
 * + signature must never appear in served JSON.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { getKvStore } from "@/lib/server/store";
import { feedPostsKey, type FeedPostRecord } from "@/lib/server/feed-posts";

const ME = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const GOOD_TOKEN = "wallet.token";
const CODE_TOKEN = "code.token";

vi.mock("@/lib/server/townhall/auth", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    defaultAuthPort: () => ({
      verifySession: async (cred: unknown) => {
      if (cred === GOOD_TOKEN) {
        return {
          ok: true,
          session: { address: ME, chainId: 296, nonce: "n1", expiresAtMs: 9999999999999 },
        };
      }
      if (cred === CODE_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0xcodeidentity",
            chainId: 296,
            nonce: "n1",
            expiresAtMs: 9999999999999,
            authMethod: "code",
            username: "danny",
          },
        };
      }
      return { ok: false, error: "missing session: sign in first" };
      },
    }),
  };
});

const mocks = vi.hoisted(() => ({
  submitFeedPost: vi.fn(),
}));

vi.mock("@/lib/server/feed-posts", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, submitFeedPost: mocks.submitFeedPost };
});

import { GET, POST } from "./route";

function req(url: string, opts?: { token?: string; body?: unknown; method?: string }): NextRequest {
  const headers: Record<string, string> = {};
  if (opts?.token) headers[SESSION_HEADER] = opts.token;
  if (opts?.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method: opts?.method ?? (opts?.body !== undefined ? "POST" : "GET"),
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

const SEEDED: FeedPostRecord = {
  id: "feed:danny:1",
  username: "danny",
  text: "hello #voicescape @alice",
  imageCid: "bafyimagecid1",
  hashtags: ["voicescape"],
  mentions: ["alice"],
  nonce: 1,
  createdAtMs: 1796000000000,
  editedAtMs: null,
  authMethod: "wallet",
  signerAccountId: "0.0.12345",
  // Leak markers — the GET must NEVER serve these. The signature marker
  // is valid hex (128 chars) so the seeded row passes isRecord and is
  // actually stored; the message marker is a searchable string.
  message: "SEED-MARKER-SIGNED-MESSAGE-9f2c",
  signature: "deadbeef".repeat(16),
  source: "signed",
};

beforeEach(async () => {
  vi.clearAllMocks();
  await getKvStore().clearPrefix("feed-posts:");
  await getKvStore().clearPrefix("feed-post:");
  await getKvStore().clearPrefix("feed-likes:");
  await getKvStore().set(feedPostsKey("danny"), JSON.stringify([SEEDED]), 365 * 24 * 3600_000);
});

describe("GET /api/feed/posts", () => {
  it("serves the public shape only — message + signature never leak", async () => {
    const res = await GET(req("http://localhost/api/feed/posts?username=danny"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.posts).toHaveLength(1);
    expect(json.posts[0]).toEqual({
      id: "feed:danny:1",
      username: "danny",
      text: "hello #voicescape @alice",
      imageCid: "bafyimagecid1",
      hashtags: ["voicescape"],
      mentions: ["alice"],
      nonce: 1,
      createdAtMs: 1796000000000,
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
    expect(json.nextNonce).toBe(2);
    const raw = JSON.stringify(json);
    expect(raw).not.toContain("SEED-MARKER-SIGNED-MESSAGE-9f2c");
    expect(raw).not.toContain("deadbeef".repeat(16));
    expect(raw).not.toContain("0.0.12345");
  });

  it("reads without a session (posts are public)", async () => {
    const res = await GET(req("http://localhost/api/feed/posts?username=danny"));
    expect(res.status).toBe(200);
  });

  it("returns an empty list for a page with no posts", async () => {
    const res = await GET(req("http://localhost/api/feed/posts?username=nobody"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.posts).toEqual([]);
    expect(json.nextNonce).toBe(1);
  });

  it("400s on a bad username", async () => {
    const res = await GET(req("http://localhost/api/feed/posts?username=Bad%20Name"));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/feed/posts", () => {
  const body = {
    username: "danny",
    text: "hello feed",
    imageCid: null,
    nonce: 2,
    issuedAt: "2026-12-09T12:00:00.000Z",
    expiresAt: "2026-12-09T12:15:00.000Z",
    uri: "https://voicescape.vercel.app",
    message: "Voicescape wants you to post to the feed:\n\ndanny",
    signature: "ab".repeat(64),
  };

  it("401s with no session", async () => {
    const res = await POST(req("http://localhost/api/feed/posts", { body }));
    expect(res.status).toBe(401);
    expect(mocks.submitFeedPost).not.toHaveBeenCalled();
  });

  it("creates via the wallet path (message + signature forwarded)", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: true,
      publicPost: { id: "feed:danny:2", username: "danny" },
      nextNonce: 3,
    });
    const res = await POST(req("http://localhost/api/feed/posts", { token: GOOD_TOKEN, body }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, nextNonce: 3 });
    expect(mocks.submitFeedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "danny",
        action: "create",
        auth: expect.objectContaining({
          kind: "wallet",
          message: body.message,
          signature: body.signature,
        }),
      }),
      {},
    );
  });

  it("creates via the code-session path (no signature in the body)", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: true,
      publicPost: { id: "feed:danny:2", username: "danny" },
      nextNonce: 3,
    });
    const { message: _m, signature: _s, ...codeBody } = body;
    const res = await POST(
      req("http://localhost/api/feed/posts", { token: CODE_TOKEN, body: codeBody }),
    );
    expect(res.status).toBe(200);
    expect(mocks.submitFeedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          kind: "session",
          session: expect.objectContaining({ authMethod: "code", username: "danny" }),
        }),
      }),
      {},
    );
  });

  it("passes the submit error status and code through", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: false,
      error: "signature does not match the page owner's wallet",
      code: "bad-signature",
      status: 401,
    });
    const res = await POST(req("http://localhost/api/feed/posts", { token: GOOD_TOKEN, body }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "signature does not match the page owner's wallet",
      code: "bad-signature",
    });
  });

  it("rejects a non-JSON body", async () => {
    const bad = new NextRequest("http://localhost/api/feed/posts", {
      method: "POST",
      headers: { [SESSION_HEADER]: GOOD_TOKEN, "content-type": "application/json" },
      body: "{not json",
    });
    const res = await POST(bad);
    expect(res.status).toBe(400);
    expect(mocks.submitFeedPost).not.toHaveBeenCalled();
  });
});
