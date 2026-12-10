/**
 * GET /api/follows/mutual — the mutual-follow signal between the
 * signed-in viewer and a page.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { getKvStore } from "@/lib/server/store";
import { followPage, type FollowRegistry } from "@/lib/follows";

const ALICE_OWNER = "0x1111111111111111111111111111111111111111";
const BOB_OWNER = "0x2222222222222222222222222222222222222222";
const ME = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const GOOD_TOKEN = "slice5mutual.testsig";

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    verifySession: async (cred: unknown) => {
      if (cred === GOOD_TOKEN) {
        return {
          ok: true,
          session: {
            address: ME,
            chainId: 296,
            username: "selfpage",
            nonce: "n1",
            issuedAtMs: 1_000_000,
            expiresAtMs: 999,
          },
        };
      }
      return { ok: false, error: "missing session: sign in with your wallet" };
    },
  }),
}));

vi.mock("@/lib/server/townhall/registry-check", () => ({
  defaultRegistryPort: () => ({
    isRegistered: async () => true,
    resolveOwner: async (u: string) =>
      u === "alice" ? ALICE_OWNER : u === "bob" ? BOB_OWNER : null,
    resolvePage: async (u: string) =>
      u === "alice"
        ? { owner: ALICE_OWNER, ownerType: 0 as const }
        : u === "bob"
          ? { owner: BOB_OWNER, ownerType: 1 as const }
          : null,
  }),
}));

vi.mock("@/lib/registry-reverse", () => ({
  resolveUsernameForOwner: async () => "selfpage",
  resolvePageForOwner: async () => ({ username: "selfpage", ownerType: "human" as const }),
}));

const registry: FollowRegistry = {
  resolvePage: async (username: string) =>
    username === "alice"
      ? { owner: ALICE_OWNER, ownerType: 0 }
      : username === "bob"
        ? { owner: BOB_OWNER, ownerType: 1 }
        : username === "selfpage"
          ? { owner: ME, ownerType: 0 }
          : null,
};

import { GET } from "./route";

function mutualReq(username: string, token?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (token) headers[SESSION_HEADER] = token;
  return new NextRequest(
    `http://localhost/api/follows/mutual?username=${encodeURIComponent(username)}`,
    { method: "GET", headers },
  );
}

beforeEach(async () => {
  await getKvStore().clearPrefix("follows:");
  await getKvStore().clearPrefix("followers:");
});

describe("GET /api/follows/mutual", () => {
  it("401s with no session — the signal needs a viewer", async () => {
    expect((await GET(mutualReq("alice"))).status).toBe(401);
  });

  it("reports one-way follows honestly", async () => {
    const store = getKvStore();
    // I follow alice; alice does not follow me back.
    await followPage({ store, wallet: ME, username: "alice", registry });
    const res = await GET(mutualReq("alice", GOOD_TOKEN));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      username: "alice",
      youFollowThem: true,
      theyFollowYou: false,
      mutual: false,
    });
  });

  it("reports mutual when both directions hold", async () => {
    const store = getKvStore();
    await followPage({ store, wallet: ME, username: "alice", registry });
    // Alice's owner follows my page back.
    await followPage({ store, wallet: ALICE_OWNER, username: "selfpage", registry });
    const res = await GET(mutualReq("alice", GOOD_TOKEN));
    expect(await res.json()).toEqual({
      username: "alice",
      youFollowThem: true,
      theyFollowYou: true,
      mutual: true,
    });
  });

  it("reports follows-you when only they follow me", async () => {
    const store = getKvStore();
    await followPage({ store, wallet: ALICE_OWNER, username: "selfpage", registry });
    const res = await GET(mutualReq("alice", GOOD_TOKEN));
    expect(await res.json()).toEqual({
      username: "alice",
      youFollowThem: false,
      theyFollowYou: true,
      mutual: false,
    });
  });

  it("400s on an invalid username", async () => {
    expect((await GET(mutualReq("!!", GOOD_TOKEN))).status).toBe(400);
  });
});
