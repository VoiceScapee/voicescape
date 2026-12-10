/**
 * GET /api/follows/[username]/followers — public follower lists.
 *
 * The stored list is wallet addresses; the route resolves each to its
 * blockpage name (same reverse lookup as G6). Leak surface: the served
 * JSON must never contain a full wallet address, a claim code, or an IP
 * hash — entries carry exactly { username, ownerType, label }.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { followPage, type FollowRegistry } from "@/lib/follows";

const ALICE_OWNER = "0x1111111111111111111111111111111111111111";
const BOB_OWNER = "0x2222222222222222222222222222222222222222";
const ME = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
// Follows alice but owns no page — must show as a shortened address.
const GHOST = "0x3333333333333333333333333333333333333333";

vi.mock("@/lib/registry-reverse", () => ({
  resolvePageForOwner: async (wallet: string) => {
    const w = wallet.toLowerCase();
    if (w === ME.toLowerCase()) return { username: "selfpage", ownerType: "human" as const };
    if (w === BOB_OWNER.toLowerCase()) return { username: "bob", ownerType: "agent" as const };
    return null;
  },
  resolveUsernameForOwner: async (wallet: string) => {
    const w = wallet.toLowerCase();
    if (w === ME.toLowerCase()) return "selfpage";
    if (w === BOB_OWNER.toLowerCase()) return "bob";
    return null;
  },
}));

const registry: FollowRegistry = {
  resolvePage: async (username: string) =>
    username === "alice" ? { owner: ALICE_OWNER, ownerType: 0 } : null,
};

import { GET } from "./route";

function followersReq(username: string): NextRequest {
  return new NextRequest(`http://localhost/api/follows/${username}/followers`, { method: "GET" });
}

function followersParams(username: string) {
  return { params: Promise.resolve({ username }) };
}

beforeEach(async () => {
  await getKvStore().clearPrefix("follows:");
  await getKvStore().clearPrefix("followers:");
  const store = getKvStore();
  await followPage({ store, wallet: ME, username: "alice", registry });
  await followPage({ store, wallet: BOB_OWNER, username: "alice", registry });
  await followPage({ store, wallet: GHOST, username: "alice", registry });
});

describe("GET /api/follows/[username]/followers", () => {
  it("lists followers by page name with human/agent labels, no session", async () => {
    const res = await GET(followersReq("alice"), followersParams("alice"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      username: string;
      total: number;
      followers: { username: string | null; ownerType: string | null; label: string }[];
    };
    expect(json.username).toBe("alice");
    expect(json.total).toBe(3);
    expect(json.followers).toEqual([
      { username: "selfpage", ownerType: "human", label: "@selfpage" },
      { username: "bob", ownerType: "agent", label: "@bob" },
      { username: null, ownerType: null, label: "0x3333…3333" },
    ]);
  });

  it("never serves a full wallet address, claim code, or IP hash", async () => {
    const res = await GET(followersReq("alice"), followersParams("alice"));
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(GHOST);
    expect(raw).not.toContain(ME);
    expect(raw).not.toContain(BOB_OWNER);
    expect(raw).not.toContain("claim_code");
    expect(raw).not.toContain("ip_hash");
  });

  it("returns an empty list for a page nobody follows", async () => {
    const res = await GET(followersReq("bob"), followersParams("bob"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "bob", total: 0, followers: [] });
  });

  it("400s on an invalid username", async () => {
    expect((await GET(followersReq("!!"), followersParams("!!"))).status).toBe(400);
  });
});
