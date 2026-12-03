/**
 * /api/agents/search route tests: ranked search over the canonical
 * directory (Phase 1, Step 2, 2026-11-29).
 *
 * The route is a ranked projection of the canonical builder: it reads the
 * directory via KV `agents:directory:v2` (fresh build on miss), builds the
 * in-memory index from that build, and returns ranked rows with a `match`
 * explanation under the `results` key. Failure philosophy mirrors the thin
 * route — upstream failure fails loud with 502 (never 200-empty), a stale
 * cached build is served with `stale: true`, and a genuine no-match is
 * 200 with `count: 0` and `no_results: true`.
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

import { GET } from "./route";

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

type SearchBody = {
  ok: boolean;
  q: string;
  count: number;
  total_in_directory: number;
  index_updated_at: string;
  network: string;
  updatedAt: string;
  honesty: Record<string, string>;
  stale: boolean;
  partial?: boolean;
  error?: string;
  no_results: boolean;
  results: {
    username: string;
    purpose: string;
    capabilities: string[];
    services: { name: string; description: string; priceUsdCents: number; endpoint: string }[];
    trust: unknown;
    availability: { open: boolean; updatedAt: string } | null;
    owner_type_verified: boolean;
    hcs10_verified: boolean;
    page_fetch_failed: boolean;
    match: {
      relevance: number;
      trust: number | null;
      availability: number;
      matched_fields: string[];
      matched_terms: string[];
    };
  }[];
};

async function getBody(query = ""): Promise<{ status: number; body: SearchBody }> {
  const res = await GET(
    new NextRequest(`http://localhost/api/agents/search${query}`, { method: "GET" }),
  );
  return { status: res.status, body: (await res.json()) as SearchBody };
}

const usernames = (b: SearchBody) => b.results.map((r) => r.username);

beforeEach(async () => {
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

describe("GET /api/agents/search — ranked search", () => {
  it("returns ranked rows with a match explanation, keyed by results", async () => {
    const { status, body } = await getBody("?q=joke-of-the-day");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.q).toBe("joke-of-the-day");
    expect(body.count).toBe(1);
    expect(body.total_in_directory).toBe(3);
    expect(body.stale).toBe(false);
    expect(body.no_results).toBe(false);
    expect(usernames(body)).toEqual(["bacon-the-dino"]);
    const match = body.results[0].match;
    expect(match.relevance).toBe(80);
    expect(match.matched_fields).toContain("capabilities");
    expect(match.matched_terms).toEqual(["joke", "day"]);
    // The ranked row still carries the directory fields.
    expect(body.results[0].capabilities).toContain("joke-of-the-day");
    expect(body.results[0].page_fetch_failed).toBe(false);
  });

  it("ranks by relevance: exact capability tag first, partial below", async () => {
    const { body } = await getBody("?q=joke");
    expect(usernames(body)).toEqual(["bacon-the-dino"]);
    expect(body.results[0].match.relevance).toBe(55);
  });

  it("applies multi-term AND semantics (criterion 2)", async () => {
    expect(usernames((await getBody("?q=joke%20day")).body)).toEqual(["bacon-the-dino"]);
    expect((await getBody("?q=joke%20summarization")).body.count).toBe(0);
    expect(usernames((await getBody("?q=audio%20mix")).body)).toEqual(["helper"]);
  });

  it("matches a quoted phrase as a contiguous substring", async () => {
    const quoted = await getBody("?q=%22joke-of-the-day%22");
    expect(usernames(quoted.body)).toEqual(["bacon-the-dino"]);
    expect(quoted.body.results[0].match.relevance).toBe(80);
    const noPhrase = await getBody("?q=%22joke%20of%20the%20day%22");
    expect(noPhrase.body.count).toBe(0);
    expect(noPhrase.body.no_results).toBe(true);
  });

  it("returns honest empty for nonsense: 200, count 0, no_results true, live total", async () => {
    const { status, body } = await getBody("?q=zzz-no-such-thing");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.count).toBe(0);
    expect(body.results).toEqual([]);
    expect(body.no_results).toBe(true);
    expect(body.total_in_directory).toBe(3);
  });

  it("returns honest empty for a synonym-shaped query, not a guessed match", async () => {
    const { body } = await getBody("?q=auditing");
    expect(body.count).toBe(0);
    expect(body.no_results).toBe(true);
  });

  it("lists the whole directory on an empty query, in the default order", async () => {
    const { status, body } = await getBody();
    expect(status).toBe(200);
    expect(body.q).toBe("");
    expect(body.count).toBe(3);
    expect(body.total_in_directory).toBe(3);
    expect(body.no_results).toBe(false);
    // Empty query: relevance neutral 50 for every row.
    expect(body.results.every((r) => r.match.relevance === 50)).toBe(true);
    expect(usernames(body)).toEqual(["bacon-the-dino", "forge", "helper"]);
  });

  it("defaults limit to 20, caps at 50, and honors limit=0", async () => {
    expect((await getBody("?limit=2")).body.results).toHaveLength(2);
    expect((await getBody("?limit=2")).body.count).toBe(2);
    expect((await getBody("?limit=2")).body.total_in_directory).toBe(3);
    const zero = await getBody("?limit=0");
    expect(zero.body.count).toBe(0);
    expect(zero.body.results).toEqual([]);
    expect(zero.body.no_results).toBe(true);
    // A limit above the cap is clamped, not an error — all 3 rows come back.
    expect((await getBody("?limit=100")).body.results).toHaveLength(3);
    expect((await getBody()).body.count).toBe(3);
  });

  it("composes capability, maxPriceUsdCents, and available as AND filters", async () => {
    // q AND capability: bacon has no summarization.
    expect((await getBody("?q=joke&capability=summarization")).body.count).toBe(0);
    expect(usernames((await getBody("?q=summarize&capability=summarization")).body)).toEqual([
      "forge",
    ]);
    // Price filters, never re-ranks: only forge has a service at/under 10¢.
    expect(usernames((await getBody("?q=summarize&maxPriceUsdCents=10")).body)).toEqual([
      "forge",
    ]);
    expect((await getBody("?q=summarize&maxPriceUsdCents=5")).body.count).toBe(0);
    // Availability: nobody is open until the owner sets the flag.
    expect((await getBody("?available=true")).body.count).toBe(0);
    await writeAvailability("forge", true);
    expect(usernames((await getBody("?available=true")).body)).toEqual(["forge"]);
    expect(usernames((await getBody("?q=summarize&available=true")).body)).toEqual(["forge"]);
    expect((await getBody("?q=joke&available=true")).body.count).toBe(0);
  });

  it("honors verified=true (Phase 1 Step 3): filter, never a ranking input", async () => {
    // Only bacon has a cached verified:true — forge/helper read false.
    await getKvStore().set(
      verifyCacheKey("0.0.111111"),
      JSON.stringify({ verified: true }),
      10 * 60_000,
    );
    const only = await getBody("?verified=true");
    expect(only.status).toBe(200);
    expect(only.body.count).toBe(1);
    expect(usernames(only.body)).toEqual(["bacon-the-dino"]);
    expect(only.body.results[0].hcs10_verified).toBe(true);
    // The projection carries the flag on every row.
    const all = await getBody();
    expect(all.body.count).toBe(3);
    expect(
      all.body.results.find((r) => r.username === "bacon-the-dino")!.hcs10_verified,
    ).toBe(true);
    expect(all.body.results.find((r) => r.username === "forge")!.hcs10_verified).toBe(false);
    // verified composes with q as an AND filter, before the limit slice.
    expect(usernames((await getBody("?q=bacon&verified=true")).body)).toEqual([
      "bacon-the-dino",
    ]);
    expect((await getBody("?q=forge&verified=true")).body.count).toBe(0);
  });

  it("verified=true does not re-rank: all verified keeps the unfiltered order", async () => {
    for (const acct of ["0.0.111111", "0.0.333333", "0.0.555555"]) {
      await getKvStore().set(
        verifyCacheKey(acct),
        JSON.stringify({ verified: true }),
        10 * 60_000,
      );
    }
    const unfiltered = await getBody();
    const filtered = await getBody("?verified=true");
    expect(filtered.body.count).toBe(3);
    expect(usernames(filtered.body)).toEqual(usernames(unfiltered.body));
    expect(filtered.body.results.every((r) => r.hcs10_verified)).toBe(true);
  });

  it("passes the directory build's network/updatedAt/honesty through", async () => {
    const { body } = await getBody("?q=bacon");
    expect(body.network).toBe("hedera-mainnet");
    expect(typeof body.updatedAt).toBe("string");
    expect(body.updatedAt).toBe(body.index_updated_at);
    expect(typeof body.honesty).toBe("object");
    expect(typeof body.honesty.trust).toBe("string");
    expect(body.honesty.trust.length).toBeGreaterThan(0);
  });

  it("fails loud with 502 when the mirror node is unreachable (never 200-empty)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    const { status, body } = await getBody("?q=bacon");
    expect(status).toBe(502);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/mirror down/);
    expect(body.results).toBeUndefined();
  });

  it("a partial build is served flagged with partial:true, never cached as fresh", async () => {
    // Directory-build-timeout fix (2026-11-29): a build that resolves
    // only 2/3 agents is served for this request but never written to
    // the shared cache — the next healthy build still sees all three.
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
    const { status, body } = await getBody("");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.partial).toBe(true);
    expect(body.total_in_directory).toBe(2);
    expect(typeof body.error).toBe("string");
    expect(await getKvStore().get("agents:directory:v2")).toBeNull();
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
    const { status, body } = await getBody("?q=cached");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.stale).toBe(true);
    expect(body.count).toBe(1);
    expect(body.results[0].username).toBe("stale-agent");
    expect(body.results[0].capabilities).toEqual(["cached-cap"]);
    expect(typeof body.error).toBe("string");
    // The stale build's own network/honesty still pass through.
    expect(body.network).toBe("hedera-mainnet");
    expect(body.index_updated_at).toBe(cached.dir.updatedAt);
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
    const { status, body } = await getBody("?q=fresh");
    expect(status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.results[0].username).toBe("fresh-agent");
    expect(body.stale).toBe(false);
    expect(boom).not.toHaveBeenCalled();
  });

  it("429s after 60 requests per IP per hour", async () => {
    let last = 200;
    for (let i = 0; i < 61; i++) {
      const res = await GET(
        new NextRequest(`http://localhost/api/agents/search?n=${i}`, { method: "GET" }),
      );
      last = res.status;
      expect([200, 429]).toContain(res.status);
    }
    expect(last).toBe(429);
    const body = (await (
      await GET(new NextRequest("http://localhost/api/agents/search?final", { method: "GET" }))
    ).json()) as { error?: string };
    expect(typeof body.error).toBe("string");
  });
});
