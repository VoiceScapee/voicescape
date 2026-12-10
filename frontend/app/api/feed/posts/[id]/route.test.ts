/**
 * PATCH/DELETE /api/feed/posts/[id] — route tests.
 *
 * Auth is mocked; submitFeedPost is mocked (the real submit is covered
 * in lib/server/feed-posts.test.ts). The route's job under test: the id
 * comes from the URL, the action is edit/delete, the auth path matches
 * the session, and submit errors pass through with their status.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";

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

import { PATCH, DELETE } from "./route";

const ctx = { params: Promise.resolve({ id: "feed:danny:1" }) };

function req(
  method: string,
  opts?: { token?: string; body?: unknown },
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts?.token) headers[SESSION_HEADER] = opts.token;
  return new NextRequest("http://localhost/api/feed/posts/feed:danny:1", {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

const body = {
  username: "danny",
  text: "edited text",
  imageCid: null,
  nonce: 2,
  issuedAt: "2026-12-09T12:00:00.000Z",
  expiresAt: "2026-12-09T12:15:00.000Z",
  uri: "https://voicescape.vercel.app",
  message: "Voicescape wants you to post to the feed:\n\ndanny",
  signature: "ab".repeat(64),
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/feed/posts/[id]", () => {
  it("401s with no session", async () => {
    const res = await PATCH(req("PATCH", { body }), ctx);
    expect(res.status).toBe(401);
    expect(mocks.submitFeedPost).not.toHaveBeenCalled();
  });

  it("edits via the wallet path with the URL id", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: true,
      publicPost: { id: "feed:danny:1", text: "edited text" },
      nextNonce: 3,
    });
    const res = await PATCH(req("PATCH", { token: GOOD_TOKEN, body }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.submitFeedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "edit",
        postId: "feed:danny:1",
        text: "edited text",
        auth: expect.objectContaining({ kind: "wallet" }),
      }),
      {},
    );
  });

  it("edits via the code-session path", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: true,
      publicPost: { id: "feed:danny:1", text: "edited text" },
      nextNonce: 3,
    });
    const { message: _m, signature: _s, ...codeBody } = body;
    const res = await PATCH(req("PATCH", { token: CODE_TOKEN, body: codeBody }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.submitFeedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "edit",
        auth: expect.objectContaining({ kind: "session" }),
      }),
      {},
    );
  });

  it("passes the submit error status and code through", async () => {
    mocks.submitFeedPost.mockResolvedValue({
      ok: false,
      error: "post not found",
      code: "not-found",
      status: 404,
    });
    const res = await PATCH(req("PATCH", { token: GOOD_TOKEN, body }), ctx);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "post not found", code: "not-found" });
  });
});

describe("DELETE /api/feed/posts/[id]", () => {
  it("deletes via the wallet path with the URL id", async () => {
    mocks.submitFeedPost.mockResolvedValue({ ok: true, nextNonce: 3 });
    const res = await DELETE(req("DELETE", { token: GOOD_TOKEN, body }), ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, post: null, nextNonce: 3 });
    expect(mocks.submitFeedPost).toHaveBeenCalledWith(
      expect.objectContaining({ action: "delete", postId: "feed:danny:1" }),
      {},
    );
  });

  it("401s with no session", async () => {
    const res = await DELETE(req("DELETE", { body }), ctx);
    expect(res.status).toBe(401);
    expect(mocks.submitFeedPost).not.toHaveBeenCalled();
  });
});
