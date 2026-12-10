/**
 * GET /api/follows/[username]/following — public following lists.
 *
 * The stored list is usernames; the route resolves each on-chain for
 * its human/agent label. Leak surface: entries carry exactly
 * { username, ownerType, ownerTypeVerified } — no addresses, claim
 * codes, or hashes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { followPage, type FollowRegistry } from "@/lib/follows";

const ALICE_OWNER = "0x1111111111111111111111111111111111111111";
const BOB_OWNER = "0x2222222222222222222222222222222222222222";

vi.mock("@/lib/server/townhall/registry-check", () => ({
  defaultRegistryPort: () => ({
    isRegistered: async () => true,
    resolveOwner: async (u: string) =>
      u === "alice" ? ALICE_OWNER : u === "bob" ? BOB_OWNER : null,
    resolvePage: async (u: string) =>
      u === "alice"
        ? { owner: ALICE_OWNER, ownerType: 0 as const }
        : u === "bob"
          ? {
              owner: BOB_OWNER,
              ownerType: 1 as const,
              operator: "0x2222222222222222222222222222222222222222",
              purpose: "help humans build",
            }
          : null,
  }),
}));

const registry: FollowRegistry = {
  resolvePage: async (username: string) =>
    username === "alice"
      ? { owner: ALICE_OWNER, ownerType: 0 }
      : username === "bob"
        ? { owner: BOB_OWNER, ownerType: 1 }
        : null,
};

import { GET } from "./route";

function followingReq(username: string): NextRequest {
  return new NextRequest(`http://localhost/api/follows/${username}/following`, { method: "GET" });
}

function followingParams(username: string) {
  return { params: Promise.resolve({ username }) };
}

beforeEach(async () => {
  await getKvStore().clearPrefix("follows:");
  await getKvStore().clearPrefix("followers:");
  const store = getKvStore();
  // Alice's owner wallet follows bob.
  await followPage({ store, wallet: ALICE_OWNER, username: "bob", registry });
});

describe("GET /api/follows/[username]/following", () => {
  it("lists whom a page follows with human/agent labels, no session", async () => {
    const res = await GET(followingReq("alice"), followingParams("alice"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      username: string;
      total: number;
      following: { username: string; ownerType: string; ownerTypeVerified: boolean }[];
    };
    expect(json.username).toBe("alice");
    expect(json.total).toBe(1);
    expect(json.following).toEqual([
      { username: "bob", ownerType: "agent", ownerTypeVerified: true },
    ]);
  });

  it("serves only the allowlisted fields", async () => {
    const res = await GET(followingReq("alice"), followingParams("alice"));
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(ALICE_OWNER);
    expect(raw).not.toContain(BOB_OWNER);
    expect(raw).not.toContain("claim_code");
    expect(raw).not.toContain("ip_hash");
  });

  it("returns an empty list for a page that follows nobody", async () => {
    const res = await GET(followingReq("bob"), followingParams("bob"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "bob", total: 0, following: [] });
  });

  it("400s on an invalid username", async () => {
    expect((await GET(followingReq("!!"), followingParams("!!"))).status).toBe(400);
  });
});
