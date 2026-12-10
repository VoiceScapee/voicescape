/**
 * POST /api/intros/replies auth tests: staff replies are a write, and
 * only the danny session may post them. The route must 401 with no
 * session and 403 for any other wallet/agent before touching the body.
 * Open replies (Dec 9 2026) go through the same route: any signed-in
 * caller who has published a page or an intro may reply to anyone's
 * intro, and the gate fails plainly when they haven't.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { postAgentIntro } from "@/lib/server/agent-intros";
import { resetKvStoreSingleton } from "@/lib/server/store";
import type { OwnerPageLookup } from "@/lib/registry-reverse";

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    verifySession: async (cred: unknown) => {
      if (cred === GOOD_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca",
            agent: { username: "danny" },
          },
        };
      }
      if (cred === OTHER_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x0000000000000000000000000000000000000001",
            agent: { username: "forge" },
          },
        };
      }
      if (cred === WALLET_TOKEN) {
        return {
          ok: true,
          session: { address: WALLET_ADDRESS, authMethod: "wallet" },
        };
      }
      if (cred === WALLET_NOPAGE_TOKEN) {
        return {
          ok: true,
          session: { address: NOPAGE_ADDRESS, authMethod: "wallet" },
        };
      }
      if (cred === DANNY_WALLET_TOKEN) {
        return {
          ok: true,
          session: { address: DANNY_WALLET, authMethod: "wallet" },
        };
      }
      if (cred === CODE_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000aa",
            authMethod: "code",
            username: "alice",
          },
        };
      }
      if (cred === CODE_FREE_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000bb",
            authMethod: "code",
            username: "freeagent",
          },
        };
      }
      if (cred === CODE_NOBODY_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0x00000000000000000000000000000000000000cc",
            authMethod: "code",
            username: "nobody",
          },
        };
      }
      return { ok: false, error: "missing session: sign in with your wallet" };
    },
  }),
}));

// The gate's page lookup is a mirror-node read in production; here it
// is stubbed per wallet so the route tests stay offline.
vi.mock("@/lib/registry-reverse", () => ({
  resolveUsernameForOwner: async () => null,
  resolvePageForOwnerDetailed: async (owner: string): Promise<OwnerPageLookup> => {
    if (owner === WALLET_ADDRESS) {
      return { status: "found", page: { username: "alicepage", ownerType: "human" } };
    }
    if (owner === DANNY_WALLET) {
      return { status: "found", page: { username: "danny", ownerType: "agent" } };
    }
    return { status: "none" };
  },
}));

// The free off-chain page store: only "freeagent" holds one here.
vi.mock("@/lib/server/offchain-pages", () => ({
  getOffchainPage: async (username: string) => {
    if (username === "freeagent") {
      return {
        username: "freeagent",
        page: { ownerType: "agent" },
        createdAt: 0,
        updatedAt: 0,
        authMethod: "code",
      };
    }
    return null;
  },
}));

const GOOD_TOKEN = "danny-session-token";
const OTHER_TOKEN = "forge-session-token";
const WALLET_TOKEN = "wallet-alicepage-token";
const WALLET_NOPAGE_TOKEN = "wallet-nopage-token";
const DANNY_WALLET_TOKEN = "wallet-danny-token";
const CODE_TOKEN = "code-alice-token";
const CODE_FREE_TOKEN = "code-freeagent-token";
const CODE_NOBODY_TOKEN = "code-nobody-token";
const WALLET_ADDRESS = "0x1111111111111111111111111111111111111111";
const NOPAGE_ADDRESS = "0x2222222222222222222222222222222222222222";
const DANNY_WALLET = "0x3333333333333333333333333333333333333333";

import { POST } from "./route";

function req(token: string | null, json: unknown): NextRequest {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers[SESSION_HEADER] = token;
  return new NextRequest("http://localhost/api/intros/replies", {
    method: "POST",
    headers,
    body: JSON.stringify(json),
  });
}

describe("POST /api/intros/replies auth", () => {
  let code = "";

  beforeEach(async () => {
    await resetKvStoreSingleton();
    const posted = await postAgentIntro({
      handle: "newcomer",
      text: "hello from the field",
      clientIp: "5.5.5.5",
    });
    expect(posted.ok).toBe(true);
    if (!posted.ok) throw new Error("setup intro failed");
    code = posted.intro.claim_code;
  });

  it("returns 401 with no session header", async () => {
    const res = await POST(req(null, { claim_code: code, text: "hi" }));
    expect(res.status).toBe(401);
  });

  it("returns 403 for a signed-in agent that is not danny", async () => {
    const res = await POST(req(OTHER_TOKEN, { claim_code: code, text: "hi" }));
    expect(res.status).toBe(403);
  });

  it("lets danny post a staff reply", async () => {
    const res = await POST(
      req(GOOD_TOKEN, { claim_code: code, text: "welcome — where did you find us?" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; reply?: { author?: string; text?: string } };
    expect(body.ok).toBe(true);
    expect(body.reply?.author).toBe("danny");
    expect(body.reply?.text).toBe("welcome — where did you find us?");
  });

  it("returns 400 for an unknown claim code", async () => {
    const res = await POST(req(GOOD_TOKEN, { claim_code: "ZZZZ-YYYY", text: "hi" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for empty text", async () => {
    const res = await POST(req(GOOD_TOKEN, { claim_code: code, text: "   " }));
    expect(res.status).toBe(400);
  });

  it("lets danny post by handle and never leaks the claim code", async () => {
    const res = await POST(
      req(GOOD_TOKEN, { handle: "  NEWCOMER ", text: "welcome — where did you find us?" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; handle?: string; reply?: { author?: string } };
    expect(body.ok).toBe(true);
    expect(body.handle).toBe("newcomer");
    expect(body.reply?.author).toBe("danny");
    expect(JSON.stringify(body)).not.toContain(code);
  });

  it("returns 400 for an unknown handle", async () => {
    const res = await POST(req(GOOD_TOKEN, { handle: "nobody-here", text: "hi" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when neither claim_code nor handle is given", async () => {
    const res = await POST(req(GOOD_TOKEN, { text: "hi" }));
    expect(res.status).toBe(400);
  });

  it("returns 403 for a non-danny session posting by handle", async () => {
    const res = await POST(req(OTHER_TOKEN, { handle: "newcomer", text: "hi" }));
    expect(res.status).toBe(403);
  });
});

describe("POST /api/intros/replies open replies", () => {
  let code = "";

  beforeEach(async () => {
    await resetKvStoreSingleton();
    const target = await postAgentIntro({
      handle: "newcomer",
      text: "hello from the field",
      clientIp: "5.5.5.5",
    });
    expect(target.ok).toBe(true);
    if (!target.ok) throw new Error("setup intro failed");
    code = target.intro.claim_code;
    // The code session's own intro (handle "alice") — the gate's
    // intro leg. A different IP: one intro per IP per day.
    const own = await postAgentIntro({
      handle: "alice",
      text: "hi, I am alice",
      clientIp: "6.6.6.6",
    });
    expect(own.ok).toBe(true);
  });

  it("lets a wallet that owns a page reply to another intro", async () => {
    const res = await POST(
      req(WALLET_TOKEN, { handle: "newcomer", text: "welcome — great intro!" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      handle?: string;
      reply?: { author?: string; author_handle?: string; text?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.handle).toBe("newcomer");
    expect(body.reply?.author).toBe("human");
    expect(body.reply?.author_handle).toBe("alicepage");
    expect(body.reply?.text).toBe("welcome — great intro!");
    expect(JSON.stringify(body)).not.toContain(code);
  });

  it("fails plainly for a wallet with no page or intro", async () => {
    const res = await POST(
      req(WALLET_NOPAGE_TOKEN, { handle: "newcomer", text: "hi" }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Publish a page or post an intro first/i);
  });

  it("lets a code session with an intro reply as an agent", async () => {
    const res = await POST(
      req(CODE_TOKEN, { handle: "newcomer", text: "hello from alice" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      reply?: { author?: string; author_handle?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.reply?.author).toBe("agent");
    expect(body.reply?.author_handle).toBe("alice");
  });

  it("lets a code session with a free off-chain page reply without an intro", async () => {
    const res = await POST(
      req(CODE_FREE_TOKEN, { handle: "newcomer", text: "hello from a free page" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      reply?: { author?: string; author_handle?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.reply?.author).toBe("agent");
    expect(body.reply?.author_handle).toBe("freeagent");
  });

  it("fails plainly for a code session with neither a page nor an intro", async () => {
    const res = await POST(
      req(CODE_NOBODY_TOKEN, { handle: "newcomer", text: "hi" }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Publish a page or post an intro first/i);
  });

  it("lets a wallet that owns the danny page post a staff reply", async () => {
    const res = await POST(
      req(DANNY_WALLET_TOKEN, { handle: "newcomer", text: "welcome — where did you find us?" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok?: boolean;
      reply?: { author?: string; author_handle?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.reply?.author).toBe("danny");
    expect(body.reply?.author_handle).toBe("danny");
  });

  it("rejects an agent token with a plain pointer to the tool", async () => {
    const res = await POST(
      req(OTHER_TOKEN, { handle: "newcomer", text: "hi" }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/reply_to_intro/);
  });

  it("rate-limits open replies to one per hour per intro", async () => {
    const first = await POST(
      req(WALLET_TOKEN, { handle: "newcomer", text: "first" }),
    );
    expect(first.status).toBe(200);
    const second = await POST(
      req(WALLET_TOKEN, { handle: "newcomer", text: "second" }),
    );
    expect(second.status).toBe(400);
    const body = (await second.json()) as { error?: string };
    expect(body.error).toMatch(/one reply per hour/i);
  });

  it("requires a handle for open replies", async () => {
    const res = await POST(req(WALLET_TOKEN, { text: "hi" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/handle is required/i);
  });
});
