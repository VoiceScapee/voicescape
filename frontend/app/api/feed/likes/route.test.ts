/**
 * GET/POST /api/feed/likes — route tests.
 *
 * Auth is mocked; submitFeedLike is mocked (the real submit is covered
 * in lib/server/feed-likes.test.ts); the read path uses the REAL
 * in-memory store, so the GET test proves the count shape. The wallet
 * path's account-id resolution is mocked at the agents-directory seam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { getKvStore } from "@/lib/server/store";
import { feedLikesKey } from "@/lib/server/feed-likes";

const ME = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const GOOD_TOKEN = "wallet.token";
const CODE_TOKEN = "code.token";
const TARGET = "feed-post:feed:danny:1";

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
            username: "alice",
          },
        };
      }
      return { ok: false, error: "missing session: sign in first" };
      },
    }),
  };
});

const mocks = vi.hoisted(() => ({
  submitFeedLike: vi.fn(),
  resolveAccountIdForOwner: vi.fn(),
}));

vi.mock("@/lib/server/feed-likes", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, submitFeedLike: mocks.submitFeedLike };
});

vi.mock("@/lib/server/agents-directory", () => ({
  resolveAccountIdForOwner: mocks.resolveAccountIdForOwner,
}));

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

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.resolveAccountIdForOwner.mockResolvedValue("0.0.999");
  await getKvStore().clearPrefix("feed-likes:");
  await getKvStore().clearPrefix("feed-like:");
  await getKvStore().set(
    feedLikesKey(TARGET),
    JSON.stringify([ME, "code:bob"]),
    365 * 24 * 3600_000,
  );
});

describe("GET /api/feed/likes", () => {
  it("serves the count, never the liker list", async () => {
    const res = await GET(req(`http://localhost/api/feed/likes?target=${encodeURIComponent(TARGET)}`));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ target: TARGET, count: 2, likedByMe: false, nextNonce: 1 });
    expect(JSON.stringify(json)).not.toContain(ME);
    expect(JSON.stringify(json)).not.toContain("code:bob");
  });

  it("marks liked-by-me for the signed-in liker", async () => {
    const res = await GET(
      req(`http://localhost/api/feed/likes?target=${encodeURIComponent(TARGET)}`, {
        token: GOOD_TOKEN,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ target: TARGET, count: 2, likedByMe: true, nextNonce: 1 });
  });

  it("400s on a bad target", async () => {
    const res = await GET(req("http://localhost/api/feed/likes?target=post:nope"));
    expect(res.status).toBe(400);
  });

  it("returns zero for an unliked target", async () => {
    const res = await GET(
      req(`http://localhost/api/feed/likes?target=${encodeURIComponent("intro:lev")}`),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ target: "intro:lev", count: 0, likedByMe: false, nextNonce: 1 });
  });
});

describe("POST /api/feed/likes", () => {
  const body = {
    target: TARGET,
    action: "like",
    nonce: 3,
    issuedAt: "2026-12-09T12:00:00.000Z",
    expiresAt: "2026-12-09T12:15:00.000Z",
    uri: "https://voicescape.vercel.app",
    message: "Voicescape wants you to like:\n\nfeed-post:feed:danny:1",
    signature: "ab".repeat(64),
  };

  it("401s with no session", async () => {
    const res = await POST(req("http://localhost/api/feed/likes", { body }));
    expect(res.status).toBe(401);
    expect(mocks.submitFeedLike).not.toHaveBeenCalled();
  });

  it("likes via the wallet path (account resolved, liker key from session)", async () => {
    mocks.submitFeedLike.mockResolvedValue({
      ok: true,
      state: { target: TARGET, count: 3, likedByMe: true },
      nextNonce: 4,
    });
    const res = await POST(req("http://localhost/api/feed/likes", { token: GOOD_TOKEN, body }));
    expect(res.status).toBe(200);
    expect(mocks.resolveAccountIdForOwner).toHaveBeenCalledWith(ME);
    expect(mocks.submitFeedLike).toHaveBeenCalledWith(
      expect.objectContaining({
        target: TARGET,
        action: "like",
        auth: expect.objectContaining({
          kind: "wallet",
          likerAccount: "0.0.999",
          likerKey: ME,
          message: body.message,
          signature: body.signature,
        }),
      }),
      {},
    );
  });

  it("503s when the liker account cannot be resolved", async () => {
    mocks.resolveAccountIdForOwner.mockResolvedValue(null);
    const res = await POST(req("http://localhost/api/feed/likes", { token: GOOD_TOKEN, body }));
    expect(res.status).toBe(503);
    expect(mocks.submitFeedLike).not.toHaveBeenCalled();
  });

  it("likes via the code-session path (no signature in the body)", async () => {
    mocks.submitFeedLike.mockResolvedValue({
      ok: true,
      state: { target: TARGET, count: 3, likedByMe: true },
      nextNonce: 4,
    });
    const { message: _m, signature: _s, ...codeBody } = body;
    const res = await POST(
      req("http://localhost/api/feed/likes", { token: CODE_TOKEN, body: codeBody }),
    );
    expect(res.status).toBe(200);
    expect(mocks.resolveAccountIdForOwner).not.toHaveBeenCalled();
    expect(mocks.submitFeedLike).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          kind: "session",
          session: expect.objectContaining({ authMethod: "code", username: "alice" }),
        }),
      }),
      {},
    );
  });

  it("passes the submit error status and code through", async () => {
    mocks.submitFeedLike.mockResolvedValue({
      ok: false,
      error: "nothing to like here — it may have been deleted",
      code: "not-found",
      status: 404,
    });
    const res = await POST(req("http://localhost/api/feed/likes", { token: GOOD_TOKEN, body }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "nothing to like here — it may have been deleted",
      code: "not-found",
    });
  });
});
