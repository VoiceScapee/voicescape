/**
 * Tests for discord-link (lib/server/discord-link.ts).
 *
 * The Discord client is not configured in this repo (no credentials
 * exist yet), so every test sets DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET
 * itself and restores the env afterwards. Discord HTTP is faked with an
 * injected fetchFn — no network. The store is an in-memory KvStore.
 * Session resolution is tested through a mocked auth port (same
 * vi.mock pattern as app/api/auth/login/route.test.ts); the wallet
 * branch reuses checkWalletOwnsPage, which is covered by its own
 * tests and is not exercised here (it needs a live registry).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";

let mockAuth: { mode: "code" | "passkey" | "none" | "agent"; username?: string } = {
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
          authMethod: mockAuth.mode,
          username: mockAuth.username,
        },
      };
    },
  }),
}));

import {
  DISCORD_PENDING_COOKIE,
  avatarUrlFor,
  badgeProfileOf,
  buildLinkRecord,
  consumeDiscordState,
  consumePendingLink,
  createDiscordState,
  createPendingLink,
  decryptDiscordRefreshToken,
  deleteDiscordLink,
  discordAppOrigin,
  discordAuthorizeUrl,
  discordCallbackUrl,
  discordClientConfig,
  discordConfigured,
  encryptDiscordRefreshToken,
  exchangeDiscordCode,
  getDiscordDismissed,
  getDiscordLink,
  publicProfileOf,
  putDiscordLink,
  resolveSignedInHandle,
  setDiscordDismissed,
  type DiscordLinkRecord,
} from "./discord-link";
import { NextRequest } from "next/server";

const ACCESS_TOKEN = "tok_access_123_secret";
const REFRESH_TOKEN = "tok_refresh_456_secret";
const ME = { id: "987654321", username: "danny_d", global_name: "Danny", avatar: "a1b2c3" };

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
      return new Response(JSON.stringify(ME), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function fixtureLink(overrides: Partial<DiscordLinkRecord> = {}): DiscordLinkRecord {
  return {
    discordId: "987654321",
    username: "danny_d",
    globalName: "Danny",
    avatarHash: "a1b2c3",
    avatarUrl: "https://cdn.discordapp.com/avatars/987654321/a1b2c3.png",
    linkedAt: Date.now(),
    refreshTokenEnc: null,
    ...overrides,
  };
}

const savedEnv: Record<string, string | undefined> = {};
function saveEnv() {
  for (const k of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET"]) {
    savedEnv[k] = process.env[k];
  }
}
function restoreEnv() {
  for (const k of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET"]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

let store: KvStore;
beforeEach(() => {
  saveEnv();
  process.env.DISCORD_CLIENT_ID = "test-client-id";
  process.env.DISCORD_CLIENT_SECRET = "test-client-secret";
  process.env.SESSION_SECRET = "test-session-secret";
  store = createMemoryKvStore();
  mockAuth = { mode: "code", username: "danny" };
});
afterEach(() => {
  restoreEnv();
});

function reqWithSession(): NextRequest {
  return new NextRequest("http://localhost/api/auth/discord/status", {
    headers: { "x-vs-session": "tok.body" },
  });
}

describe("discord-link — config & origin", () => {
  it("callback URL is exactly <origin>/api/auth/discord/callback", () => {
    expect(discordCallbackUrl()).toBe("http://localhost:3000/api/auth/discord/callback");
    expect(discordAppOrigin()).toBe("http://localhost:3000");
    process.env.APP_ORIGIN = "https://voicescape.app";
    expect(discordCallbackUrl()).toBe("https://voicescape.app/api/auth/discord/callback");
    delete process.env.APP_ORIGIN;
  });

  it("discordConfigured is false when either credential is missing", () => {
    expect(discordConfigured()).toBe(true);
    delete process.env.DISCORD_CLIENT_SECRET;
    expect(discordConfigured()).toBe(false);
    expect(discordClientConfig()).toBeNull();
  });

  it("authorize URL carries client_id, callback, response_type=code, scope=identify, state", () => {
    const config = discordClientConfig();
    expect(config).not.toBeNull();
    const url = new URL(discordAuthorizeUrl("state-nonce", config!));
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(discordCallbackUrl());
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("identify");
    expect(url.searchParams.get("state")).toBe("state-nonce");
  });

  it("avatar URL uses the CDN hash, or the default avatar without one", () => {
    expect(avatarUrlFor("123", "abc")).toBe("https://cdn.discordapp.com/avatars/123/abc.png");
    expect(avatarUrlFor("123", null)).toBe("https://cdn.discordapp.com/embed/avatars/0.png");
  });
});

describe("discord-link — state nonce (single-use)", () => {
  it("create stores the handle; consume returns it once, then null", async () => {
    const created = await createDiscordState("danny", store);
    expect(created.nonce.length).toBeGreaterThan(20);
    expect(created.handle).toBe("danny");
    const first = await consumeDiscordState(created.nonce, store);
    expect(first?.handle).toBe("danny");
    expect(await consumeDiscordState(created.nonce, store)).toBeNull();
  });

  it("unknown nonce consumes to null", async () => {
    expect(await consumeDiscordState("never-created", store)).toBeNull();
  });
});

describe("discord-link — code exchange", () => {
  it("happy path builds a link record with no access token stored", async () => {
    const result = await exchangeDiscordCode("good-code", { fetchFn: discordFetch() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.me.username).toBe("danny_d");
    expect(result.link.discordId).toBe("987654321");
    expect(result.link.username).toBe("danny_d");
    expect(result.link.globalName).toBe("Danny");
    expect(result.link.avatarUrl).toBe(
      "https://cdn.discordapp.com/avatars/987654321/a1b2c3.png",
    );
    // No token in plaintext anywhere in the record.
    const serialized = JSON.stringify(result.link);
    expect(serialized).not.toContain(ACCESS_TOKEN);
    expect(serialized).not.toContain(REFRESH_TOKEN);
    // The refresh token IS stored, but only encrypted.
    expect(result.link.refreshTokenEnc).not.toBeNull();
    expect(result.link.refreshTokenEnc).not.toBe(REFRESH_TOKEN);
    expect(decryptDiscordRefreshToken(result.link.refreshTokenEnc!)).toBe(REFRESH_TOKEN);
  });

  it("exchange failure returns error:discord (never a throw)", async () => {
    const result = await exchangeDiscordCode("bad-code", { fetchFn: discordFetch() });
    expect(result).toEqual({ ok: false, error: "discord" });
  });

  it("unconfigured client returns error:not configured", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const result = await exchangeDiscordCode("good-code", { fetchFn: discordFetch() });
    expect(result).toEqual({ ok: false, error: "not configured" });
  });

  it("a failing fetch returns error:discord", async () => {
    const failing = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const result = await exchangeDiscordCode("good-code", { fetchFn: failing });
    expect(result).toEqual({ ok: false, error: "discord" });
  });
});

describe("discord-link — refresh-token encryption", () => {
  it("round-trips, and the ciphertext differs per encryption", () => {
    const a = encryptDiscordRefreshToken(REFRESH_TOKEN);
    const b = encryptDiscordRefreshToken(REFRESH_TOKEN);
    expect(a).not.toBeNull();
    expect(a).not.toBe(b);
    expect(decryptDiscordRefreshToken(a!)).toBe(REFRESH_TOKEN);
  });

  it("stores refreshTokenEnc:null when SESSION_SECRET is unset", () => {
    delete process.env.SESSION_SECRET;
    expect(encryptDiscordRefreshToken(REFRESH_TOKEN)).toBeNull();
    const link = buildLinkRecord(ME, REFRESH_TOKEN);
    expect(link.refreshTokenEnc).toBeNull();
    // The link itself is still usable.
    expect(link.discordId).toBe("987654321");
  });

  it("garbage ciphertext decrypts to null, never throws", () => {
    expect(decryptDiscordRefreshToken("!!!not-base64!!!")).toBeNull();
    expect(decryptDiscordRefreshToken(Buffer.from("short").toString("base64"))).toBeNull();
  });
});

describe("discord-link — link / pending / dismiss store", () => {
  it("put/get/delete round-trips the link record", async () => {
    await putDiscordLink("Danny", fixtureLink(), store);
    const got = await getDiscordLink("danny", store);
    expect(got?.username).toBe("danny_d");
    await deleteDiscordLink("danny", store);
    expect(await getDiscordLink("danny", store)).toBeNull();
  });

  it("pending link consumes once; second consume is null", async () => {
    const token = await createPendingLink(fixtureLink(), store);
    expect(token.length).toBeGreaterThan(20);
    const first = await consumePendingLink(token, store);
    expect(first?.discordId).toBe("987654321");
    expect(await consumePendingLink(token, store)).toBeNull();
    expect(await consumePendingLink("nope", store)).toBeNull();
  });

  it("dismiss flag sets and reads", async () => {
    expect(await getDiscordDismissed("danny", store)).toBe(false);
    await setDiscordDismissed("danny", store);
    expect(await getDiscordDismissed("danny", store)).toBe(true);
  });

  it("public shapes carry no token fields", async () => {
    const link = fixtureLink({ refreshTokenEnc: "enc-ciphertext" });
    expect(JSON.stringify(publicProfileOf(link))).not.toContain("enc-ciphertext");
    expect(JSON.stringify(publicProfileOf(link))).not.toContain("refreshToken");
    expect(Object.keys(publicProfileOf(link)).sort()).toEqual([
      "avatarUrl",
      "globalName",
      "id",
      "username",
    ]);
    expect(Object.keys(badgeProfileOf(link)).sort()).toEqual(["avatarUrl", "username"]);
  });
});

describe("discord-link — resolveSignedInHandle", () => {
  it("code session returns its handle", async () => {
    const res = await resolveSignedInHandle(reqWithSession());
    expect(res).toEqual({ ok: true, username: "danny" });
  });

  it("passkey session returns its handle", async () => {
    mockAuth = { mode: "passkey", username: "forge" };
    const res = await resolveSignedInHandle(reqWithSession());
    expect(res).toEqual({ ok: true, username: "forge" });
  });

  it("anonymous requester is 401", async () => {
    mockAuth = { mode: "none" };
    const res = await resolveSignedInHandle(reqWithSession());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(401);
  });

  it("agent token is 403", async () => {
    mockAuth = { mode: "agent" };
    const res = await resolveSignedInHandle(reqWithSession());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });

  it("code session missing its username is 401, never a crash", async () => {
    mockAuth = { mode: "code", username: undefined };
    const res = await resolveSignedInHandle(reqWithSession());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(401);
  });
});

describe("discord-link — constants", () => {
  it("pending cookie name is vs_discord_pending", () => {
    expect(DISCORD_PENDING_COOKIE).toBe("vs_discord_pending");
  });
});
