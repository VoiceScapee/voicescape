/**
 * POST /api/claims/offchain + GET status — route tests.
 *
 * The route is a thin wrapper over lib/server/offchain-pages.ts (unit-tested
 * separately); these tests pin the HTTP contract: session auth (code/passkey
 * only), handle ownership, Registry + account pre-checks, happy-path shapes,
 * and the leak-surface rule (no claim_code / ip_hash in any response).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { resetKvStoreSingleton } from "@/lib/server/store";

const mocks = vi.hoisted(() => ({
  isRegistered: false,
  accountRecord: null as null | { kind: "handle" | "page"; revokedAt: null },
  verifySession: vi.fn(),
}));

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    verifySession: mocks.verifySession,
  }),
}));

vi.mock("@/lib/server/code-route-auth", () => ({
  isRegisteredPage: async () => mocks.isRegistered,
  checkWalletOwnsPage: async () => ({ ok: true, ownerAddress: "0xabc" }),
}));

vi.mock("@/lib/server/user-signin-codes", () => ({
  getUserSigninCodeRecord: async () => mocks.accountRecord,
}));

const CODE_TOKEN = "code-token.freehandle";
const AGENT_TOKEN = "agent-token.x";

const VALID_PAGE = {
  version: 1,
  username: "freehandle",
  theme: {
    background: "#0a0e1a",
    foreground: "#e8ecf4",
    accent: "#7c5cff",
    fontFamily: "system-ui, sans-serif",
  },
  blocks: [{ type: "bio", text: "hello, I make things" }],
};

import { POST, GET } from "./route";

beforeEach(() => {
  resetKvStoreSingleton();
  mocks.isRegistered = false;
  mocks.accountRecord = { kind: "handle", revokedAt: null };
  mocks.verifySession.mockImplementation(async (cred: unknown) => {
    if (cred === CODE_TOKEN) {
      return {
        ok: true,
        session: {
          address: "0x0000000000000000000000000000000000000001",
          chainId: 296,
          username: "freehandle",
          authMethod: "code",
          nonce: "n1",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999,
        },
      };
    }
    if (cred === AGENT_TOKEN) {
      return {
        ok: true,
        session: {
          address: "0x0000000000000000000000000000000000000002",
          chainId: 296,
          username: "agentx",
          agent: true,
          nonce: "n1",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999,
        },
      };
    }
    return { ok: false, error: "missing session: sign in first" };
  });
});

function postReq(body: unknown, token?: string): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": "10.9.9.9",
  };
  if (token) headers[SESSION_HEADER] = token;
  return new NextRequest("https://voicescape.vercel.app/api/claims/offchain", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function getReq(username: string): NextRequest {
  return new NextRequest(
    `https://voicescape.vercel.app/api/claims/offchain?username=${username}`,
    { headers: { "x-forwarded-for": "10.9.9.9" } },
  );
}

describe("POST /api/claims/offchain", () => {
  it("401 with no session", async () => {
    const res = await POST(postReq({ page: VALID_PAGE }));
    expect(res.status).toBe(401);
  });

  it("403 for agent tokens", async () => {
    const res = await POST(postReq({ page: VALID_PAGE }, AGENT_TOKEN));
    expect(res.status).toBe(403);
  });

  it("400 when the page carries another handle", async () => {
    const res = await POST(
      postReq({ page: { ...VALID_PAGE, username: "someone-else" } }, CODE_TOKEN),
    );
    expect(res.status).toBe(400);
  });

  it("404 when the handle has no free account", async () => {
    mocks.accountRecord = null;
    const res = await POST(postReq({ page: VALID_PAGE }, CODE_TOKEN));
    expect(res.status).toBe(404);
  });

  it("409 when the handle is already registered on-chain", async () => {
    mocks.isRegistered = true;
    const res = await POST(postReq({ page: VALID_PAGE }, CODE_TOKEN));
    expect(res.status).toBe(409);
  });

  it("creates a free page and returns the public shape (no claim_code / ip_hash)", async () => {
    const res = await POST(postReq({ page: VALID_PAGE }, CODE_TOKEN));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.created).toBe(true);
    expect(body.username).toBe("freehandle");
    expect(body.url).toBe("/freehandle");
    expect(body.offChain).toBe(true);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
  });

  it("a second POST updates the same page (created: false)", async () => {
    const first = await POST(postReq({ page: VALID_PAGE }, CODE_TOKEN));
    expect(first.status).toBe(200);
    const second = await POST(
      postReq(
        {
          page: {
            ...VALID_PAGE,
            blocks: [{ type: "bio", text: "updated bio" }],
          },
        },
        CODE_TOKEN,
      ),
    );
    expect(second.status).toBe(200);
    const body = (await second.json()) as Record<string, unknown>;
    expect(body.created).toBe(false);
    const status = await GET(getReq("freehandle"));
    const statusBody = (await status.json()) as {
      page: { blocks: { text: string }[] };
    };
    expect(statusBody.page.blocks[0].text).toBe("updated bio");
  });

  it("400 on an invalid page document", async () => {
    const res = await POST(
      postReq({ page: { version: 1, username: "freehandle", blocks: [] } }, CODE_TOKEN),
    );
    expect(res.status).toBe(400);
  });

  it("accepts an agent page from a code session — self-asserted, not verified on-chain", async () => {
    const res = await POST(
      postReq({ page: { ...VALID_PAGE, ownerType: "agent", purpose: "I help with code reviews." } }, CODE_TOKEN),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.offChain).toBe(true);
    expect((body.page as Record<string, unknown>).ownerType).toBe("agent");
    // The note says plainly the agent label is self-asserted until the
    // on-chain claim — never a verified AGENT label.
    expect(String(body.note)).toMatch(/self-asserted|not verified on-chain/i);
  });
});

describe("GET /api/claims/offchain?username=", () => {
  it("reports offChain: false for a handle with no free page", async () => {
    const res = await GET(getReq("nobody"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.offChain).toBe(false);
    expect(body.username).toBe("nobody");
  });

  it("returns the public page for a handle with a free page", async () => {
    const created = await POST(postReq({ page: VALID_PAGE }, CODE_TOKEN));
    expect(created.status).toBe(200);
    const res = await GET(getReq("freehandle"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.offChain).toBe(true);
    expect(body.username).toBe("freehandle");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
  });
});
