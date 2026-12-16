/**
 * /api/agents/directory route tests: IP gate + shared cache + canonical
 * projection over buildAgentDirectory (Phase 1, 2026-11-29).
 *
 * The old log-scan behavior is gone — no PageRegistered log decoding, no
 * per-log mirror fan-out, no 20-agent cap, no fail-open 200-empty. This
 * route is a projection of the canonical builder: it returns the same
 * agent set as GET /api/agents, honors q / capability / maxPriceUsdCents
 * / limit / available, and fails loud with 502 on upstream failure
 * (serving a stale cached build with stale:true when one exists).
 *
 * The mirror-node fetch is stubbed (no network); the KV store is the
 * real in-memory store, cleared between tests. The in-process directory
 * cache is cleared between tests too, so each test builds from its own
 * stubbed fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { clearDirectoryCache, verifyCacheKey } from "@/lib/server/agents-directory";
import { writeAvailability } from "@/lib/server/agent-availability";
import { resetIpRateLimitMemoryForTests } from "@/lib/server/rate-limit";

import { GET } from "./route";
import { directorySnapshot } from "@/lib/server/public-snapshots";
import { GET as GET_AGENTS } from "../route";

const EVM_REGISTRY = "0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58";

const ABI = [
  "function registerPage(string username, string ipfsHash, uint8 ownerType, address operator, string purpose)",
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
];
const iface = new ethers.Interface(ABI);

const BACON = {
  username: "bacon-the-dino",
  ipfsHash: "QmBaconPageHash",
  owner: "0x1111111111111111111111111111111111111111",
  operator: "0x2222222222222222222222222222222222222222",
  purpose: "Bacon the Dino — daily jokes and snack reports.",
};

const FORGE = {
  username: "forge",
  ipfsHash: "QmForgePageHash",
  owner: "0x3333333333333333333333333333333333333333",
  operator: "0x4444444444444444444444444444444444444444",
  purpose: "Builds blockpages.",
};

const HELPER = {
  username: "helper",
  ipfsHash: "QmHelperPageHash",
  owner: "0x5555555555555555555555555555555555555555",
  operator: "0x6666666666666666666666666666666666666666",
  purpose: "Answers questions.",
};

const AGENTS = [BACON, FORGE, HELPER];

// Directory pages must pass isValidPage (audit L9b): bare { blocks }
// objects are flagged page_fetch_failed and their capabilities/services
// are not trusted.
function validFixturePage(username: string, blocks: unknown[]) {
  return {
    version: 1,
    username,
    theme: { background: "#000000", foreground: "#ffffff", accent: "#00ff00", fontFamily: "sans-serif" },
    blocks,
  };
}

const PAGE_JSON: Record<string, unknown> = {
  [BACON.ipfsHash]: validFixturePage("bacon-the-dino", [
      {
        type: "capabilities",
        items: ["joke-of-the-day", "snack-reports", "adventure-stories", "word-of-the-day"],
      },
      { type: "services", items: [] },
    ]),
  [FORGE.ipfsHash]: validFixturePage("forge", [
      { type: "capabilities", items: ["summarization"] },
      {
        type: "services",
        items: [
          {
            name: "summarize",
            description: "summarize anything",
            priceUsdCents: 10,
            endpoint: "https://forge.example/summarize",
          },
        ],
      },
    ]),
  [HELPER.ipfsHash]: validFixturePage("helper", [
      { type: "capabilities", items: ["audio"] },
      {
        type: "services",
        items: [
          {
            name: "mix",
            description: "audio mix",
            priceUsdCents: 500,
            endpoint: "https://helper.dev/mix",
          },
        ],
      },
    ]),
};

function registerCalldata(a: typeof BACON): string {
  return iface.encodeFunctionData("registerPage", [
    a.username,
    a.ipfsHash,
    1,
    a.operator,
    a.purpose,
  ]);
}

function resolveResult(a: typeof BACON): string {
  return iface.encodeFunctionResult("resolvePage", [
    a.owner,
    a.ipfsHash,
    1,
    a.operator,
    a.purpose,
  ]);
}

/** Mirror contract-results scan + resolvePage + IPFS page JSON. */
function directoryFetch() {
  return vi.fn(async (url: unknown, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes("/api/v1/contracts/") && u.includes("/results?")) {
      return {
        ok: true,
        json: async () => ({
          results: AGENTS.map((a, i) => ({
            result: "SUCCESS",
            function_parameters: registerCalldata(a),
            timestamp: `178900000${i}.000000000`,
          })),
          links: { next: null },
        }),
      };
    }
    if (u.endsWith("/api/v1/contracts/call")) {
      const posted = JSON.parse(String((init as any)?.body ?? "{}"));
      const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
      const agent = AGENTS.find((a) => a.username === decoded[0]) ?? AGENTS[0];
      return {
        ok: true,
        json: async () => ({ result: resolveResult(agent) }),
      };
    }
    const hash = AGENTS.map((a) => a.ipfsHash).find((h) => u.includes(h));
    if (hash) {
      return { ok: true, json: async () => PAGE_JSON[hash] };
    }
    if (u.includes("/api/v1/accounts/")) {
      // Owner EVM address -> Hedera account id (the verification read's
      // first hop). Only the three fixture owners resolve.
      const evm = u.split("/api/v1/accounts/")[1]?.toLowerCase() ?? "";
      const map: Record<string, string> = {
        "0x1111111111111111111111111111111111111111": "0.0.111111",
        "0x3333333333333333333333333333333333333333": "0.0.333333",
        "0x5555555555555555555555555555555555555555": "0.0.555555",
      };
      const account = map[evm];
      if (!account) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, json: async () => ({ account }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

type DirectoryBody = {
  agents: {
    username: string;
    purpose: string;
    owner: string;
    availability: { open: boolean; updatedAt: string } | null;
    capabilities: string[];
    services: { name: string; description: string; priceUsdCents: number; endpoint: string }[];
    owner_type_verified: boolean;
    owner_type_note: string;
    hcs10_verification_url: string;
    hcs10_verified: boolean;
    page_fetch_failed: boolean;
  }[];
  count: number;
  stale?: boolean;
  ok?: boolean;
  error?: string;
};

async function getBody(query = ""): Promise<{ status: number; body: DirectoryBody }> {
  const res = await GET(
    new NextRequest(`http://localhost/api/agents/directory${query}`, { method: "GET" }),
  );
  return { status: res.status, body: (await res.json()) as DirectoryBody };
}

const usernames = (b: DirectoryBody) => b.agents.map((a) => a.username);

beforeEach(async () => {
  directorySnapshot.clear();
  // Stay-up Dec15: directory gate is in-memory now; reset it too or
  // >60 shared-IP test requests trip 429 late in this file.
  resetIpRateLimitMemoryForTests();
  await getKvStore().clearPrefix("vs:iprl:");
  await getKvStore().clearPrefix("agents:directory:");
  await getKvStore().clearPrefix("agents:verify:");
  await getKvStore().clearPrefix("agent:availability:");
  clearDirectoryCache();
  vi.stubGlobal("fetch", directoryFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearDirectoryCache();
});

describe("GET /api/agents/directory — canonical projection", () => {
  it("returns the same agent set as GET /api/agents (projection parity)", async () => {
    const richRes = await GET_AGENTS(
      new NextRequest("http://localhost/api/agents", { method: "GET" }),
    );
    expect(richRes.status).toBe(200);
    const richBody = (await richRes.json()) as {
      agents: { username: string }[];
      count: number;
    };

    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.count).toBe(richBody.count);
    expect(body.count).toBe(3);
    expect([...usernames(body)].sort()).toEqual(
      [...richBody.agents.map((a) => a.username)].sort(),
    );
  });

  it("projects capabilities, services, verification fields and the fetch flag", async () => {
    const { body } = await getBody();
    const bacon = body.agents.find((a) => a.username === "bacon-the-dino");
    expect(bacon).toBeDefined();
    expect(bacon!.capabilities).toEqual([
      "joke-of-the-day",
      "snack-reports",
      "adventure-stories",
      "word-of-the-day",
    ]);
    expect(bacon!.services).toEqual([]);
    expect(bacon!.owner_type_verified).toBe(true);
    expect(bacon!.hcs10_verification_url).toBe(
      "https://localhost:3000/api/agents/verify-registration?username=bacon-the-dino",
    );
    // No verification cached under the stubbed mirror — fail-closed false.
    expect(bacon!.hcs10_verified).toBe(false);
    expect(bacon!.page_fetch_failed).toBe(false);

    const forge = body.agents.find((a) => a.username === "forge");
    expect(forge!.services).toEqual([
      {
        name: "summarize",
        description: "summarize anything",
        priceUsdCents: 10,
        endpoint: "https://forge.example/summarize",
      },
    ]);
  });

  it("honors q over username, purpose, capabilities and service names", async () => {
    expect(usernames((await getBody("?q=bacon")).body)).toEqual(["bacon-the-dino"]);
    expect(usernames((await getBody("?q=blockpages")).body)).toEqual(["forge"]);
    expect(usernames((await getBody("?q=joke-of-the-day")).body)).toEqual(["bacon-the-dino"]);
    expect(usernames((await getBody("?q=mix")).body)).toEqual(["helper"]);
    // A query matching nothing is an empty list, not an error.
    const none = await getBody("?q=zzz-no-such-thing");
    expect(none.status).toBe(200);
    expect(none.body.count).toBe(0);
    expect(none.body.agents).toEqual([]);
  });

  it("honors capability (substring over capabilities + service names/descriptions)", async () => {
    expect(usernames((await getBody("?capability=joke-of-the-day")).body)).toEqual([
      "bacon-the-dino",
    ]);
    expect(usernames((await getBody("?capability=SUMMARIZATION")).body)).toEqual(["forge"]);
    expect(usernames((await getBody("?capability=audio mix")).body)).toEqual(["helper"]);
    const none = await getBody("?capability=nonsense-string");
    expect(none.status).toBe(200);
    expect(none.body.count).toBe(0);
    expect(none.body.agents).toEqual([]);
  });

  it("honors maxPriceUsdCents and limit", async () => {
    // Only forge has a service at/under 10¢; bacon has no services at all.
    expect(usernames((await getBody("?maxPriceUsdCents=10")).body)).toEqual(["forge"]);
    expect([...usernames((await getBody("?maxPriceUsdCents=500")).body)].sort()).toEqual([
      "forge",
      "helper",
    ]);
    expect((await getBody("?limit=2")).body.agents).toHaveLength(2);
    expect((await getBody("?limit=0")).body.agents).toHaveLength(0);
  });

  it("honors available=true from the owner-set flag", async () => {
    const none = await getBody("?available=true");
    expect(none.body.count).toBe(0);

    await writeAvailability("forge", true);
    expect(usernames((await getBody("?available=true")).body)).toEqual(["forge"]);
    // The unfiltered list still shows all three.
    expect((await getBody()).body.count).toBe(3);
  });

  it("honors verified=true (Phase 1 Step 3) and projects the flag", async () => {
    // Only bacon has a cached verified:true — forge/helper read false
    // (no cache entry; the live refresh finds no topics under the stub).
    await getKvStore().set(
      verifyCacheKey("0.0.111111"),
      JSON.stringify({ verified: true }),
      10 * 60_000,
    );
    const only = await getBody("?verified=true");
    expect(only.status).toBe(200);
    expect(only.body.count).toBe(1);
    expect(usernames(only.body)).toEqual(["bacon-the-dino"]);
    expect(only.body.agents[0].hcs10_verified).toBe(true);

    const all = await getBody();
    expect(all.body.count).toBe(3);
    expect(
      all.body.agents.find((a) => a.username === "bacon-the-dino")!.hcs10_verified,
    ).toBe(true);
    expect(all.body.agents.find((a) => a.username === "forge")!.hcs10_verified).toBe(false);
    expect(all.body.agents.find((a) => a.username === "helper")!.hcs10_verified).toBe(false);
    // verified composes with q as an AND filter.
    expect(usernames((await getBody("?q=bacon&verified=true")).body)).toEqual([
      "bacon-the-dino",
    ]);
    expect((await getBody("?q=forge&verified=true")).body.count).toBe(0);
  });

  it("serves the directory and caches the result (no second build)", async () => {
    const first = await getBody();
    expect(first.status).toBe(200);
    expect(first.body.count).toBe(3);
    const callsAfterFirst = vi.mocked(fetch).mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await getBody();
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    // Cache hit — no second mirror/IPFS fan-out.
    expect(vi.mocked(fetch).mock.calls.length).toBe(callsAfterFirst);
  });

  it("keeps serving the directory when the cache backend throws", async () => {
    const kv = getKvStore();
    vi.spyOn(kv, "get").mockRejectedValueOnce(new Error("kv down"));
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.count).toBe(3);
  });

  it("fails loud with 502 when the mirror node is unreachable (never 200-empty)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const { status, body } = await getBody();
    expect(status).toBe(502);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/mirror down/);
    expect(body.agents).toEqual([]);
  });

  it("serves a stale cached build with stale:true when the live build fails", async () => {
    const staleAgent = {
      username: "stale-agent",
      purpose: "cached before the outage",
      owner: "0x1111111111111111111111111111111111111111",
      availability: null,
      capabilities: ["cached-cap"],
      services: [],
      owner_type_verified: false,
      owner_type_note: "agent — unverified",
      hcs10_verification_url:
        "https://localhost/api/agents/verify-registration?username=stale-agent",
      page_fetch_failed: false,
    };
    const cached = {
      v: 2,
      // 20 minutes old: past the 15-minute freshness window, inside the
      // 24-hour retention window — stale-servable, never fresh.
      storedAt: Date.now() - 20 * 60 * 1000,
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        count: 1,
        agents: [staleAgent],
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.count).toBe(1);
    expect(body.agents[0].username).toBe("stale-agent");
    expect(body.agents[0].capabilities).toEqual(["cached-cap"]);
    expect(typeof body.error).toBe("string");
  });

  it("serves a fresh cached build without touching the network", async () => {
    const freshAgent = {
      username: "fresh-agent",
      purpose: "fresh from cache",
      owner: "0x1111111111111111111111111111111111111111",
      availability: null,
      capabilities: [],
      services: [],
      owner_type_verified: false,
      owner_type_note: "agent — unverified",
      hcs10_verification_url:
        "https://localhost/api/agents/verify-registration?username=fresh-agent",
      page_fetch_failed: false,
    };
    const cached = {
      v: 2,
      storedAt: Date.now(),
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date().toISOString(),
        count: 1,
        agents: [freshAgent],
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
    const boom = vi.fn(async () => {
      throw new Error("fetch must not be called on a fresh cache hit");
    });
    vi.stubGlobal("fetch", boom);
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.agents[0].username).toBe("fresh-agent");
    expect(body.stale).toBeUndefined();
    expect(boom).not.toHaveBeenCalled();
  });

  it("429s after 60 requests per IP per hour", async () => {
    let last = 200;
    for (let i = 0; i < 61; i++) {
      const res = await GET(
        new NextRequest(`http://localhost/api/agents/directory?n=${i}`, { method: "GET" }),
      );
      last = res.status;
      expect([200, 429]).toContain(res.status);
    }
    expect(last).toBe(429);
    const body = (await (
      await GET(new NextRequest("http://localhost/api/agents/directory?final", { method: "GET" }))
    ).json()) as { error?: string };
    expect(typeof body.error).toBe("string");
  });

  it("GET /api/agents serves a fresh shared-cache build without building (cold instance)", async () => {
    // Directory-build-timeout fix (2026-11-29): /api/agents used to
    // have no shared cache, so every cold serverless instance paid a
    // full build and a cold first load timed out at the 15 s budget
    // (measured: ~29 s). A fresh KV build is now served with no build.
    const freshAgent = {
      username: "fresh-agent",
      purpose: "fresh from cache",
      owner: "0x1111111111111111111111111111111111111111",
      availability: null,
      capabilities: [],
      services: [],
      owner_type_verified: false,
      owner_type_note: "agent — unverified",
      hcs10_verification_url:
        "https://localhost/api/agents/verify-registration?username=fresh-agent",
      hcs10_verified: false,
      page_fetch_failed: false,
    };
    const cached = {
      v: 2,
      storedAt: Date.now(),
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date().toISOString(),
        count: 1,
        agents: [freshAgent],
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
    const boom = vi.fn(async () => {
      throw new Error("fetch must not be called on a fresh cache hit");
    });
    vi.stubGlobal("fetch", boom);
    const res = await GET_AGENTS(new NextRequest("http://localhost/api/agents", { method: "GET" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number; agents: { username: string }[] };
    expect(body.count).toBe(1);
    expect(body.agents[0].username).toBe("fresh-agent");
    expect(boom).not.toHaveBeenCalled();
  });

  it("GET /api/agents writes the shared cache on a complete build, and a cold instance reuses it", async () => {
    const first = await GET_AGENTS(new NextRequest("http://localhost/api/agents", { method: "GET" }));
    expect(first.status).toBe(200);
    expect(((await first.json()) as { count: number }).count).toBe(3);
    const stored = await getKvStore().get("agents:directory:v2");
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!).dir.agents).toHaveLength(3);

    // Cold instance: in-process cache cleared, mirror down — the KV
    // build must still serve.
    clearDirectoryCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const second = await GET_AGENTS(
      new NextRequest("http://localhost/api/agents", { method: "GET" }),
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as { count: number }).count).toBe(3);
  });

  it("a partial build never overwrites the cache: the retained stale build wins", async () => {
    // Seed a complete 3-agent build, 20 minutes old (stale-servable).
    const staleAgents = AGENTS.map((a) => ({
      username: a.username,
      purpose: a.purpose,
      owner: a.owner,
      availability: null,
      capabilities: [],
      services: [],
      owner_type_verified: false,
      owner_type_note: "agent — unverified",
      hcs10_verification_url: `https://localhost/api/agents/verify-registration?username=${a.username}`,
      hcs10_verified: false,
      page_fetch_failed: false,
    }));
    const cached = {
      v: 2,
      storedAt: Date.now() - 20 * 60 * 1000,
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        count: 3,
        agents: staleAgents,
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
    const before = await getKvStore().get("agents:directory:v2");

    // The fresh build resolves only 2/3 (helper's mirror read 500s).
    const base = directoryFetch();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { method?: string }) => {
        const u = String(url);
        if (u.endsWith("/api/v1/contracts/call")) {
          const posted = JSON.parse(String((init as unknown as { body?: string })?.body ?? "{}"));
          const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
          if (decoded[0] === "helper") {
            return { ok: false, status: 500, json: async () => ({}) };
          }
        }
        return base(url, init as never);
      }),
    );
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.count).toBe(3);
    expect(usernames(body)).toEqual(["bacon-the-dino", "forge", "helper"]);
    expect(typeof body.error).toBe("string");
    // The partial build did not overwrite the retained cache.
    expect(await getKvStore().get("agents:directory:v2")).toBe(before);
  });

  it("a partial build with no retained cache is served flagged, never cached", async () => {
    const base = directoryFetch();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { method?: string }) => {
        const u = String(url);
        if (u.endsWith("/api/v1/contracts/call")) {
          const posted = JSON.parse(String((init as unknown as { body?: string })?.body ?? "{}"));
          const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
          if (decoded[0] === "helper") {
            return { ok: false, status: 500, json: async () => ({}) };
          }
        }
        return base(url, init as never);
      }),
    );
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.count).toBe(2);
    expect(usernames(body)).toEqual(["bacon-the-dino", "forge"]);
    expect((body as { partial?: boolean }).partial).toBe(true);
    expect(typeof body.error).toBe("string");
    // Served for this request only — nothing was written as fresh.
    expect(await getKvStore().get("agents:directory:v2")).toBeNull();
  });
});

describe("GET /api/agents/directory — ?fresh=1", () => {
  const cachedFreshAgent = {
    username: "fresh-agent",
    purpose: "fresh from cache",
    owner: "0x1111111111111111111111111111111111111111",
    availability: null,
    capabilities: [],
    services: [],
    owner_type_verified: false,
    owner_type_note: "agent — unverified",
    hcs10_verification_url:
      "https://localhost/api/agents/verify-registration?username=fresh-agent",
    page_fetch_failed: false,
  };

  async function seedFreshCache() {
    const cached = {
      v: 2,
      storedAt: Date.now(),
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date().toISOString(),
        count: 1,
        agents: [cachedFreshAgent],
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
  }

  it("skips the seeded shared-cache build and reads live", async () => {
    await seedFreshCache();
    const callsBefore = vi.mocked(fetch).mock.calls.length;
    const { status, body } = await getBody("?fresh=1");
    expect(status).toBe(200);
    // The live build ran (network touched) and returned the live agents,
    // not the cached one.
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(callsBefore);
    expect(usernames(body)).toEqual(["bacon-the-dino", "forge", "helper"]);
    expect(body.stale).toBeUndefined();
  });

  it("skips the shared cache on GET /api/agents too, and answers no-store", async () => {
    await seedFreshCache();
    const res = await GET_AGENTS(
      new NextRequest("http://localhost/api/agents?fresh=1", { method: "GET" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { agents: { username: string }[] };
    expect(body.agents.map((a) => a.username)).toEqual(["bacon-the-dino", "forge", "helper"]);
  });

  it("never serves a retained stale build on a fresh read: a failed live build fails loud", async () => {
    const staleAgent = {
      username: "stale-agent",
      purpose: "cached before the outage",
      owner: "0x1111111111111111111111111111111111111111",
      availability: null,
      capabilities: ["cached-cap"],
      services: [],
      owner_type_verified: false,
      owner_type_note: "agent — unverified",
      hcs10_verification_url:
        "https://localhost/api/agents/verify-registration?username=stale-agent",
      page_fetch_failed: false,
    };
    const cached = {
      v: 2,
      // 20 minutes old: past freshness, inside retention — stale-servable
      // for a plain read, never for a fresh one.
      storedAt: Date.now() - 20 * 60 * 1000,
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: EVM_REGISTRY,
        updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        count: 1,
        agents: [staleAgent],
        honesty: { reputation: "", listing: "", services: "", trust: "" },
      },
    };
    await getKvStore().set("agents:directory:v2", JSON.stringify(cached), 24 * 60 * 60 * 1000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const { status, body } = await getBody("?fresh=1");
    expect(status).toBe(502);
    expect(body.agents).toEqual([]);
    expect(body.stale).toBeUndefined();
  });
});
