/**
 * GET/POST/DELETE /api/feed/posts/[id]/replies route tests (M2, Dec 10 2026).
 *
 * The session layer is mocked by token (same pattern as the intros
 * replies route test); the gate is mocked to its two outcomes (the
 * gate itself is covered by agent-intros.test.ts); everything else —
 * the rate limit, the reply store, the thread read, delete — runs
 * against the real in-memory KV singleton. The post is seeded as a
 * stored record (the submit path is covered by feed-posts.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";
import { feedPostsKey, type FeedPostRecord } from "@/lib/server/feed-posts";
import { GET, POST, DELETE } from "./route";

vi.mock("@/lib/server/townhall/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/townhall/auth")>();
  return {
    ...actual,
    defaultAuthPort: () => ({
      verifySession: async (cred: unknown) => {
      if (cred === CODE_ALICE) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000aa",
            authMethod: "code",
            username: "alice",
          },
        };
      }
      if (cred === CODE_DANNY) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000bb",
            authMethod: "code",
            username: "danny",
          },
        };
      }
      if (cred === CODE_NOBODY) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000cc",
            authMethod: "code",
            username: "nobody",
          },
        };
      }
      if (cred === AGENT_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca",
            agent: { username: "danny" },
          },
        };
      }
      return { ok: false, error: "invalid session token" };
      },
    }),
  };
});

// The gate itself is covered by agent-intros.test.ts; here it is
// mocked to its two outcomes so the route's wiring is what's tested.
vi.mock("@/lib/server/agent-intros", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/agent-intros")>();
  return {
    ...actual,
    checkOpenReplyGate: vi.fn(async (session: { username?: string }) => {
      const username = (session.username ?? "").toLowerCase();
      if (username === "nobody") {
        return {
          ok: false,
          status: 403,
          error:
            "Publish a page or post an intro first, then reply — anyone who has published can reply to anyone's post.",
        };
      }
      return {
        ok: true,
        caller: { handle: username, author: "agent", callerKey: `code:${username}` },
      };
    }),
  };
});

const CODE_ALICE = "code-alice-token";
const CODE_DANNY = "code-danny-token";
const CODE_NOBODY = "code-nobody-token";
const AGENT_TOKEN = "agent-danny-token";

const POST_ID = "feed:danny:1";

function seedPost(): FeedPostRecord {
  return {
    id: POST_ID,
    username: "danny",
    text: "hello feed",
    imageCid: null,
    hashtags: [],
    mentions: [],
    nonce: 1,
    createdAtMs: Date.parse("2026-12-10T12:00:00Z"),
    editedAtMs: null,
    authMethod: "wallet",
    signerAccountId: "0.0.12345",
    message: "SEED-MARKER-SIGNED-MESSAGE-9f2c",
    signature: "ab".repeat(64),
    source: "signed",
  };
}

function req(
  method: string,
  body?: unknown,
  token?: string,
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers[SESSION_HEADER] = token;
  return new NextRequest(`http://localhost/api/feed/posts/${POST_ID}/replies`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: POST_ID }) };

beforeEach(async () => {
  await resetKvStoreSingleton();
  const store = getKvStore();
  await store.set(feedPostsKey("danny"), JSON.stringify([seedPost()]), 365 * 24 * 3_600_000);
});

describe("GET /api/feed/posts/[id]/replies", () => {
  it("returns the empty thread for a live post, public — no session needed", async () => {
    const res = await GET(req("GET"), params);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { postId: string; replies: unknown[] };
    expect(json.postId).toBe(POST_ID);
    expect(json.replies).toEqual([]);
  });

  it("404s when the post does not exist", async () => {
    const res = await GET(
      req("GET"),
      { params: Promise.resolve({ id: "feed:nobody:1" }) },
    );
    expect(res.status).toBe(404);
  });

  it("serves the thread oldest-first, allowlist only", async () => {
    const posted = await POST(req("POST", { text: "hello back" }, CODE_ALICE), params);
    expect(posted.status).toBe(200);
    const res = await GET(req("GET"), params);
    const json = (await res.json()) as { replies: Record<string, unknown>[] };
    expect(json.replies).toHaveLength(1);
    expect(Object.keys(json.replies[0]).sort()).toEqual(
      ["author", "author_handle", "created_at", "id", "text"].sort(),
    );
    const raw = JSON.stringify(json);
    expect(raw).not.toContain("SEED-MARKER-SIGNED-MESSAGE-9f2c");
    expect(raw).not.toContain("ab".repeat(64));
    expect(raw).not.toContain("claim_code");
    expect(raw).not.toContain("ip_hash");
  });
});

describe("POST /api/feed/posts/[id]/replies", () => {
  it("401s unsigned", async () => {
    const res = await POST(req("POST", { text: "hi" }), params);
    expect(res.status).toBe(401);
  });

  it("403s agent tokens with the pointer to the MCP tool", async () => {
    const res = await POST(req("POST", { text: "hi" }, AGENT_TOKEN), params);
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/reply_to_feed_post/);
  });

  it("403s a signed-in caller who never published — the gate message, verbatim", async () => {
    const res = await POST(req("POST", { text: "hi" }, CODE_NOBODY), params);
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/Publish a page or post an intro first/);
  });

  it("posts a reply and returns it", async () => {
    const res = await POST(req("POST", { text: "hello back" }, CODE_ALICE), params);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      postId: string;
      reply: { author_handle: string; text: string };
    };
    expect(json.ok).toBe(true);
    expect(json.postId).toBe(POST_ID);
    expect(json.reply.author_handle).toBe("alice");
    expect(json.reply.text).toBe("hello back");
  });

  it("400s on 501 chars and on links", async () => {
    const long = await POST(req("POST", { text: "x".repeat(501) }, CODE_ALICE), params);
    expect(long.status).toBe(400);
    const longJson = (await long.json()) as { error: string };
    expect(longJson.error).toMatch(/500 characters or fewer/);
    const link = await POST(
      req("POST", { text: "see https://example.com" }, CODE_ALICE),
      params,
    );
    expect(link.status).toBe(400);
    const linkJson = (await link.json()) as { error: string };
    expect(linkJson.error).toMatch(/links/);
  });

  it("400s on a second reply within the hour from the same caller", async () => {
    const first = await POST(req("POST", { text: "one" }, CODE_ALICE), params);
    expect(first.status).toBe(200);
    const second = await POST(req("POST", { text: "two" }, CODE_ALICE), params);
    expect(second.status).toBe(400);
    const json = (await second.json()) as { error: string };
    expect(json.error).toMatch(/one reply per hour/);
  });

  it("404s on a missing post", async () => {
    const res = await POST(
      req("POST", { text: "hi" }, CODE_ALICE),
      { params: Promise.resolve({ id: "feed:nobody:1" }) },
    );
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/feed/posts/[id]/replies", () => {
  async function postReply(): Promise<string> {
    const res = await POST(req("POST", { text: "hello back" }, CODE_ALICE), params);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { reply: { id: string } };
    return json.reply.id;
  }

  it("lets the reply author delete their own reply (two-tap is the UI's job — one call here)", async () => {
    const replyId = await postReply();
    const res = await DELETE(req("DELETE", { replyId }, CODE_ALICE), params);
    expect(res.status).toBe(200);
    const thread = (await (await GET(req("GET"), params)).json()) as { replies: unknown[] };
    expect(thread.replies).toHaveLength(0);
  });

  it("lets the post author delete a reply on their own post", async () => {
    const replyId = await postReply();
    const res = await DELETE(req("DELETE", { replyId }, CODE_DANNY), params);
    expect(res.status).toBe(200);
  });

  it("403s a stranger", async () => {
    const replyId = await postReply();
    const res = await DELETE(req("DELETE", { replyId }, CODE_NOBODY), params);
    expect(res.status).toBe(403);
    const thread = (await (await GET(req("GET"), params)).json()) as { replies: unknown[] };
    expect(thread.replies).toHaveLength(1);
  });

  it("401s unsigned", async () => {
    const replyId = await postReply();
    const res = await DELETE(req("DELETE", { replyId }), params);
    expect(res.status).toBe(401);
  });
});
