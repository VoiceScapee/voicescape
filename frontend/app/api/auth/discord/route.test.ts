/**
 * Tests for the Discord OAuth routes (app/api/auth/discord/*).
 *
 * Auth is mocked at the townhall auth port (same pattern as
 * app/api/auth/login/route.test.ts); Discord HTTP is stubbed on the
 * global fetch. The KV store is the real in-memory singleton (no
 * Valkey/Upstash vars in this env) with a unique handle per test.
 * No real Discord credentials exist — the tests set their own.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";

let mockAuth: { mode: "code" | "none" | "agent"; username?: string } = {
  mode: "code",
  username: "danny",
};

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    verifySession: async () => {
      if (mockAuth.mode === "none") return { ok: false, error: "no session" };
      if (mockAuth.mode === "agent") {
        return {
          ok: true,
          session: {
            address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            chainId: 296,
            nonce: "0123456789abcdef0123456789abcdef",
            issuedAtMs: 1_000_000,
            expiresAtMs: 9_999_999_999_999,
            agent: { username: "some-agent" },
          },
        };
      }
      return {
        ok: true,
        session: {
          address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          chainId: 296,
          nonce: "0123456789abcdef0123456789abcdef",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999_999,
          authMethod: "code",
          username: mockAuth.username,
        },
      };
    },
  }),
}));

import { GET as loginGET } from "./login/route";
import { GET as callbackGET } from "./callback/route";
import { GET as statusGET } from "./status/route";
import { GET as publicGET } from "./public/route";
import { POST as attachPOST } from "./attach/route";
import { POST as dismissPOST } from "./dismiss/route";
import { DELETE as unlinkDELETE } from "./unlink/route";
import { getDiscordLink } from "@/lib/server/discord-link";

const ACCESS_TOKEN = "tok_access_123_secret";
const REFRESH_TOKEN = "tok_refresh_456_secret";

function discordFetch(): typeof fetch {
  return (async (url: unknown, init?: { body?: unknown }) => {
    const u = String(url);
    if (u.includes("/oauth2/token")) {
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("code") === "bad-code") {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          access_token: ACCESS_TOKEN,
          refresh_token: REFRESH_TOKEN,
          token_type: "Bearer",
          expires_in: 604800,
        }),
        { status: 200 },
      );
    }
    if (u.includes("/api/users/@me")) {
      return new Response(
        JSON.stringify({ id: "987654321", username: "danny_d", global_name: "Danny", avatar: "a1b2c3" }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const savedEnv: Record<string, string | undefined> = {};
function saveEnv() {
  for (const k of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET", "NODE_ENV"]) {
    savedEnv[k] = process.env[k];
  }
}
function restoreEnv() {
  for (const k of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET", "NODE_ENV"]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

let handleSeq = 0;
function freshHandle(): string {
  handleSeq += 1;
  return `testdisc${handleSeq}`;
}

beforeEach(async () => {
  saveEnv();
  process.env.DISCORD_CLIENT_ID = "test-client-id";
  process.env.DISCORD_CLIENT_SECRET = "test-client-secret";
  process.env.SESSION_SECRET = "test-session-secret";
  mockAuth = { mode: "code", username: freshHandle() };
  vi.stubGlobal("fetch", discordFetch());
  // Clear any Discord state left by earlier tests in this file.
  const store = getKvStore();
  await store.clearPrefix("acct:discord");
  await store.clearPrefix("discord:");
});
afterEach(() => {
  vi.unstubAllGlobals();
  restoreEnv();
});

function authedReq(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): NextRequest {
  return new NextRequest(url, {
    method: init.method,
    headers: { "x-vs-session": "tok.body", ...(init.headers ?? {}) },
    body: init.body,
  });
}

function stateFromLocation(res: Response): string {
  const loc = res.headers.get("location") ?? "";
  const state = new URL(loc).searchParams.get("state");
  expect(state).toBeTruthy();
  return state!;
}

function pendingTokenFrom(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const m = /vs_discord_pending=([^;]+)/.exec(setCookie);
  expect(m?.[1]).toBeTruthy();
  return m![1];
}

describe("GET /api/auth/discord/login", () => {
  it("302s to Discord authorize with a stored state", async () => {
    const res = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.origin + loc.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(loc.searchParams.get("client_id")).toBe("test-client-id");
    expect(loc.searchParams.get("scope")).toBe("identify");
    expect(loc.searchParams.get("response_type")).toBe("code");
    expect(loc.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/discord/callback",
    );
    // The state is stored server-side (the callback will consume it).
    const state = loc.searchParams.get("state")!;
    const stored = await getKvStore().get(`discord:state:${state}`);
    expect(stored).toContain(mockAuth.username);
  });

  it("503s with { ok:false, error:'discord not configured' } when env is missing", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const res = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "discord not configured" });
  });

  it("anonymous requesters still get a login redirect (pending flow)", async () => {
    mockAuth = { mode: "none" };
    const res = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    expect(res.status).toBe(302);
  });
});

describe("GET /api/auth/discord/callback", () => {
  it("rejects a bad state with ?discord=error&reason=bad_state", async () => {
    const res = await callbackGET(
      new NextRequest("http://localhost/api/auth/discord/callback?code=x&state=nope"),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/?discord=error&reason=bad_state");
  });

  it("rejects a reused state (single-use)", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    const first = await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    expect(first.headers.get("location")).toContain("/?discord=connected");
    const second = await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    expect(second.headers.get("location")).toContain("/?discord=error&reason=bad_state");
  });

  it("signed-in happy path links the record and redirects ?discord=connected", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    const res = await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/?discord=connected");
    const link = await getDiscordLink(mockAuth.username!);
    expect(link?.discordId).toBe("987654321");
    expect(link?.username).toBe("danny_d");
    // No token in plaintext in the stored record.
    expect(JSON.stringify(link)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(link)).not.toContain(REFRESH_TOKEN);
    expect(link?.refreshTokenEnc).not.toBeNull();
  });

  it("Discord API failure redirects ?discord=error&reason=discord", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    const res = await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=bad-code&state=${state}`),
    );
    expect(res.headers.get("location")).toContain("/?discord=error&reason=discord");
    expect(await getDiscordLink(mockAuth.username!)).toBeNull();
  });

  it("anonymous happy path stores pending + sets the cookie, redirects ?discord=pending", async () => {
    mockAuth = { mode: "none" };
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    const res = await callbackGET(
      new NextRequest(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/?discord=pending");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("vs_discord_pending=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    expect(setCookie).toContain("Max-Age=1800");
  });
});

describe("POST /api/auth/discord/attach", () => {
  async function pendingCookie(): Promise<string> {
    mockAuth = { mode: "none" };
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    const cb = await callbackGET(
      new NextRequest(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    return pendingTokenFrom(cb);
  }

  it("consumes the pending link once; second attach 404s", async () => {
    const token = await pendingCookie();
    mockAuth = { mode: "code", username: freshHandle() };
    const cookie = `vs_discord_pending=${token}`;
    const first = await attachPOST(
      authedReq("http://localhost/api/auth/discord/attach", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      }),
    );
    expect(first.status).toBe(200);
    const json = (await first.json()) as { ok: boolean; discord: Record<string, unknown> };
    expect(json.ok).toBe(true);
    expect(json.discord.username).toBe("danny_d");
    expect(JSON.stringify(json)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(json)).not.toContain(REFRESH_TOKEN);
    // Cookie cleared on success.
    expect(first.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
    // Link is now on the account.
    expect((await getDiscordLink(mockAuth.username!))?.discordId).toBe("987654321");
    // Second attach with the same cookie 404s (single-use).
    const second = await attachPOST(
      authedReq("http://localhost/api/auth/discord/attach", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      }),
    );
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual({ ok: false, error: "no pending link" });
  });

  it("no cookie → 404 { ok:false, error:'no pending link' }", async () => {
    const res = await attachPOST(
      authedReq("http://localhost/api/auth/discord/attach", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "no pending link" });
  });

  it("anonymous → 401", async () => {
    mockAuth = { mode: "none" };
    const res = await attachPOST(
      authedReq("http://localhost/api/auth/discord/attach", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "vs_discord_pending=x" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /api/auth/discord/status", () => {
  it("401 when anonymous", async () => {
    mockAuth = { mode: "none" };
    const res = await statusGET(authedReq("http://localhost/api/auth/discord/status"));
    expect(res.status).toBe(401);
  });

  it("unlinked owner gets the public-safe shape, no token fields", async () => {
    const res = await statusGET(authedReq("http://localhost/api/auth/discord/status"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({ ok: true, linked: false, discord: null, dismissed: false });
  });

  it("linked owner sees the profile + dismissed flag", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    const res = await statusGET(authedReq("http://localhost/api/auth/discord/status"));
    const json = (await res.json()) as {
      ok: boolean;
      linked: boolean;
      discord: { id: string; username: string; globalName: string; avatarUrl: string };
      dismissed: boolean;
    };
    expect(json.linked).toBe(true);
    expect(json.discord).toEqual({
      id: "987654321",
      username: "danny_d",
      globalName: "Danny",
      avatarUrl: "https://cdn.discordapp.com/avatars/987654321/a1b2c3.png",
    });
    expect(JSON.stringify(json)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(json)).not.toContain(REFRESH_TOKEN);
    expect(JSON.stringify(json)).not.toContain("refreshToken");
    expect(json.dismissed).toBe(false);
  });
});

describe("POST /api/auth/discord/dismiss + DELETE unlink", () => {
  it("dismiss sets the flag (visible in status); unlink removes the link", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    const d = await dismissPOST(
      authedReq("http://localhost/api/auth/discord/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(d.status).toBe(200);
    expect(await d.json()).toEqual({ ok: true });
    const afterDismiss = (await (
      await statusGET(authedReq("http://localhost/api/auth/discord/status"))
    ).json()) as { dismissed: boolean; linked: boolean };
    expect(afterDismiss.dismissed).toBe(true);
    expect(afterDismiss.linked).toBe(true);
    const u = await unlinkDELETE(authedReq("http://localhost/api/auth/discord/unlink"));
    expect(u.status).toBe(200);
    expect(await u.json()).toEqual({ ok: true });
    expect(await getDiscordLink(mockAuth.username!)).toBeNull();
    const afterUnlink = (await (
      await statusGET(authedReq("http://localhost/api/auth/discord/status"))
    ).json()) as { linked: boolean; discord: unknown };
    expect(afterUnlink.linked).toBe(false);
    expect(afterUnlink.discord).toBeNull();
  });

  it("dismiss/unlink are 401 when anonymous", async () => {
    mockAuth = { mode: "none" };
    const d = await dismissPOST(
      authedReq("http://localhost/api/auth/discord/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(d.status).toBe(401);
    const u = await unlinkDELETE(authedReq("http://localhost/api/auth/discord/unlink"));
    expect(u.status).toBe(401);
  });
});

describe("GET /api/auth/discord/public", () => {
  it("linked handle returns badge data (username + avatarUrl only)", async () => {
    const login = await loginGET(authedReq("http://localhost/api/auth/discord/login"));
    const state = stateFromLocation(login);
    await callbackGET(
      authedReq(`http://localhost/api/auth/discord/callback?code=good-code&state=${state}`),
    );
    const res = await publicGET(
      new NextRequest(
        `http://localhost/api/auth/discord/public?username=${mockAuth.username}`,
      ),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({
      ok: true,
      linked: true,
      discord: {
        username: "danny_d",
        avatarUrl: "https://cdn.discordapp.com/avatars/987654321/a1b2c3.png",
      },
    });
  });

  it("unknown handle → linked:false, no auth needed", async () => {
    const res = await publicGET(
      new NextRequest("http://localhost/api/auth/discord/public?username=nobodyhere"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, linked: false, discord: null });
  });

  it("invalid handle → linked:false", async () => {
    const res = await publicGET(
      new NextRequest("http://localhost/api/auth/discord/public?username=!!!"),
    );
    expect(await res.json()).toEqual({ ok: true, linked: false, discord: null });
  });
});
