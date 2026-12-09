/**
 * agents-directory regression tests.
 *
 * Root cause (2026-10-08): /api/agents returned count 0 while the registry
 * held live agent registrations. contractIdString() ran the registry's EVM
 * address through ContractId.fromEvmAddress(0, 0, a).toString(), which for
 * the non-long-zero (CREATE-deployed) registry produced the bogus id
 * "0.0.d87f8113c5bcc47c40dc26a43ffa9b1629385a58". The mirror node 200s on
 * that phantom id, so the results scan silently found nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";

import {
  applyFilters,
  buildAgentDirectory,
  buildAgentDirectoryDetailed,
  clearDirectoryCache,
  contractIdString,
  decodeRegisterCalldata,
  evmAddressToAccountId,
  verifyCacheKey,
} from "./agents-directory";
import { verifyCacheTtlMs } from "./agents/verify-registration";
import { getKvStore } from "./store";

const EVM_REGISTRY = "0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58";
const MIRROR = "https://mainnet.mirrornode.hedera.com";

const ABI = [
  "function registerPage(string username, string ipfsHash, uint8 ownerType, address operator, string purpose)",
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
];
const iface = new ethers.Interface(ABI);

const AGENT = {
  username: "test-agent-1",
  // Real UnixFS CID of the exact page bytes the mock below serves
  // (validPage + the capabilities/services blocks). CID verification
  // (audit M10/G1, Dec 9 2026) only caches bytes that re-derive to the
  // requested CID, so the cache tests must use real CIDs, not fakes —
  // a fake CID's bytes are served but never cached.
  ipfsHash: "QmRPo1JiVoTyLN5H7SAtEkbZv2Rkm93itMU6aKH45VGafd",
  owner: "0x1111111111111111111111111111111111111111",
  operator: "0x2222222222222222222222222222222222222222",
  purpose: "A test agent for the directory regression suite.",
};

// Second agent: registered WITHOUT disclosing an operator (the
// bacon-the-dino case). Brandon's call 2026-10-08: show all agents.
const AGENT_NO_OPERATOR = {
  username: "test-agent-2",
  // Real UnixFS CID of the exact page bytes the mock serves (same note
  // as AGENT above).
  ipfsHash: "QmWpqpqnvNu7qAR4kyshy79ogCdBemKKDcZ69v8g3MVYAd",
  owner: "0x3333333333333333333333333333333333333333",
  operator: "0x0000000000000000000000000000000000000000",
  purpose: "An agent that did not disclose an operator.",
};

const AGENTS = [AGENT, AGENT_NO_OPERATOR];

/**
 * Valid page envelope (audit L9, 2026-12-03): the directory now
 * isValidPage-checks fetched page JSON, so fixtures must carry the
 * version/username/theme envelope a real pinned page has — a
 * blocks-only object is rejected exactly like a malformed live page.
 */
function validPage(username: string, blocks: unknown[]): Record<string, unknown> {
  return {
    version: 1,
    username,
    theme: {
      background: "#000000",
      foreground: "#ffffff",
      accent: "#00ff00",
      fontFamily: "sans-serif",
    },
    blocks,
  };
}

/**
 * The page JSON every directory mock serves for the two test agents.
 * One shared builder, not per-mock inline copies: CID verification
 * (audit M10/G1) means the served bytes must re-derive to the agent's
 * ipfsHash, so every mock serving a test agent's page must serve THESE
 * bytes — two mocks serving different pages for one CID would fail
 * verification on one of them. Served as raw text() bytes (a json()-only
 * double is served but never cached).
 */
function directoryTestPage(username: string): Record<string, unknown> {
  return validPage(username, [
    { type: "capabilities", items: ["testing"] },
    {
      type: "services",
      items: [
        {
          name: "test-service",
          description: "does tests",
          priceUsdCents: 50,
          endpoint: "https://test-service.example/summarize",
        },
      ],
    },
  ]);
}

function registerCalldata(a: typeof AGENT): string {
  return iface.encodeFunctionData("registerPage", [
    a.username,
    a.ipfsHash,
    1,
    a.operator,
    a.purpose,
  ]);
}

function resolveResult(a: typeof AGENT): string {
  return iface.encodeFunctionResult("resolvePage", [
    a.owner,
    a.ipfsHash,
    1,
    a.operator,
    a.purpose,
  ]);
}

describe("contractIdString", () => {
  it("passes a non-long-zero EVM address through unchanged", () => {
    expect(contractIdString(EVM_REGISTRY)).toBe(EVM_REGISTRY);
  });

  it("passes long-zero EVM addresses through unchanged too", () => {
    // The mirror node accepts long-zero form directly; no 0.0.N rewrite needed.
    expect(
      contractIdString("0x0000000000000000000000000000000000002b5e"),
    ).toBe("0x0000000000000000000000000000000000002b5e");
  });

  it("passes 0.0.N ids through unchanged", () => {
    expect(contractIdString("0.0.10854058")).toBe("0.0.10854058");
  });

  it("rejects garbage instead of building a phantom mirror query", () => {
    expect(() => contractIdString("not-an-address")).toThrow(
      /Invalid registry address/,
    );
  });

  it("never emits the bogus 0.0.<hex> form for the production registry", () => {
    expect(contractIdString(EVM_REGISTRY)).not.toMatch(/^0\.0\.[0-9a-f]{40}$/);
  });
});

describe("decodeRegisterCalldata", () => {
  it("decodes a real registerPage call", () => {
    const d = decodeRegisterCalldata(registerCalldata(AGENT));
    expect(d).not.toBeNull();
    expect(d!.username).toBe(AGENT.username);
    expect(d!.ownerType).toBe(1);
    expect(d!.operator.toLowerCase()).toBe(AGENT.operator.toLowerCase());
  });
});

describe("buildAgentDirectory with an EVM-address registry", () => {
  const requestedUrls: string[] = [];

  beforeEach(() => {
    clearDirectoryCache();
    requestedUrls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { method?: string }) => {
        const u = String(url);
        requestedUrls.push(u);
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
          expect(init?.method).toBe("POST");
          const posted = JSON.parse(String((init as any)?.body ?? "{}"));
          const decoded = iface.decodeFunctionData(
            "resolvePage",
            posted.data as string,
          );
          const agent =
            AGENTS.find((a) => a.username === decoded[0]) ?? AGENT;
          return {
            ok: true,
            json: async () => ({ result: resolveResult(agent) }),
          };
        }
        const ipfsAgent = AGENTS.find((a) => u.includes(a.ipfsHash));
        if (ipfsAgent) {
          // Bacon-shaped page JSON: capabilities + services live in
          // blocks[] (the shape extractCapabilitiesAndServices reads).
          // Served as raw text() bytes whose UnixFS CID is the agent's
          // ipfsHash, so the fetch helper can CID-verify and cache them
          // (audit M10/G1: json()-only doubles are served but never
          // cached, which would break the stalled-gateway cache test).
          const page = directoryTestPage(ipfsAgent.username);
          return {
            ok: true,
            text: async () => JSON.stringify(page),
            json: async () => page,
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearDirectoryCache();
  });

  it("queries the mirror node at the real EVM address and lists the agent", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    const resultsUrl = requestedUrls.find((u) => u.includes("/results?"));
    expect(resultsUrl).toBeDefined();
    // The regression: the old code requested the phantom
    // /contracts/0.0.d87f8113.../results and found nothing.
    expect(resultsUrl).toContain(`/contracts/${EVM_REGISTRY}/results`);
    expect(resultsUrl).not.toContain("0.0.d87f");

    expect(dir.count).toBe(2);
    expect(dir.agents[0].username).toBe(AGENT.username);
    expect(dir.agents[0].operator?.toLowerCase()).toBe(
      AGENT.operator.toLowerCase(),
    );
    expect(dir.agents[0].purpose).toBe(AGENT.purpose);
    expect(dir.registry).toBe(EVM_REGISTRY);
    // Operator + purpose disclosed on-chain → the agent label is verified.
    expect(dir.agents[0].owner_type_verified).toBe(true);
    expect(dir.agents[0].owner_type_note).toMatch(/verified/);
    expect(dir.agents[0].hcs10_verification_url).toBe(
      "https://example.com/api/agents/verify-registration?username=test-agent-1",
    );
  });

  it("lists an agent that did not disclose an operator, with operator null", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    const undisclosed = dir.agents.find(
      (a) => a.username === AGENT_NO_OPERATOR.username,
    );
    expect(undisclosed).toBeDefined();
    expect(undisclosed!.operator).toBeNull();
    expect(undisclosed!.purpose).toBe(AGENT_NO_OPERATOR.purpose);
    // Listed (Brandon's "show all agents" call) but unverified: the
    // agent claim has no operator disclosure behind it (Clearance F2).
    expect(undisclosed!.owner_type_verified).toBe(false);
    expect(undisclosed!.owner_type_note).toMatch(/unverified/);
    expect(undisclosed!.hcs10_verification_url).toBe(
      "https://example.com/api/agents/verify-registration?username=test-agent-2",
    );
  });

  it("extracts capabilities and services from page JSON blocks", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.agents[0].capabilities).toEqual(["testing"]);
    expect(dir.agents[0].services).toEqual([
      {
        name: "test-service",
        description: "does tests",
        priceUsdCents: 50,
        endpoint: "https://test-service.example/summarize",
      },
    ]);
    // The page JSON was read, so the entry is not flagged.
    expect(dir.agents[0].page_fetch_failed).toBe(false);
  });

  it("flags page_fetch_failed when page JSON fails isValidPage (audit L9)", async () => {
    // Same stubs, but the IPFS leg returns a blocks-only object with no
    // version/username/theme envelope — the shape the old code mined.
    const baseFetch = globalThis.fetch as unknown as (
      input: unknown,
      init?: unknown,
    ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: unknown) => {
        const u = String(url);
        const agent = AGENTS.find((a) => u.includes(a.ipfsHash));
        if (agent) {
          return {
            ok: true,
            json: async () => ({
              blocks: [{ type: "capabilities", items: ["testing"] }],
            }),
          };
        }
        return baseFetch(url, init);
      }),
    );
    await getKvStore().clearPrefix("agents:directory:");
    await getKvStore().clearPrefix("agents:pagejson:");
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.agents[0].capabilities).toEqual([]);
    expect(dir.agents[0].services).toEqual([]);
    expect(dir.agents[0].page_fetch_failed).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Phase 1 (2026-11-29): capability extraction from page JSON blocks  */
/* ------------------------------------------------------------------ */

type FixtureAgent = typeof AGENT;

const BACON: FixtureAgent = {
  username: "bacon-the-dino",
  ipfsHash: "QmBaconPageHash",
  owner: "0x4444444444444444444444444444444444444444",
  operator: "0x5555555555555555555555555555555555555555",
  purpose: "Bacon the Dino — daily jokes and snack reports.",
};

// Ships the agent-storefront template unchanged: example.com /
/// localhost service endpoints that must never surface as real services.
const TEMPLATED: FixtureAgent = {
  username: "templated-agent",
  ipfsHash: "QmTemplatedPageHash",
  owner: "0x6666666666666666666666666666666666666666",
  operator: "0x7777777777777777777777777777777777777777",
  purpose: "Ships the storefront template unchanged.",
};

// Capability tags that need the onboard validation's normalization:
// untrimmed, empty, over 40 chars, and more than 20 tags.
const MESSY: FixtureAgent = {
  username: "messy-agent",
  ipfsHash: "QmMessyPageHash",
  owner: "0x8888888888888888888888888888888888888888",
  operator: "0x9999999999999999999999999999999999999999",
  purpose: "Messy capability tags.",
};

// Its page JSON never loads from any gateway.
const UNREACHABLE: FixtureAgent = {
  username: "unreachable-agent",
  ipfsHash: "QmUnreachablePageHash",
  owner: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  operator: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  purpose: "Page JSON never loads.",
};

const PHASE1_AGENTS = [BACON, TEMPLATED, MESSY, UNREACHABLE];

const PHASE1_PAGES: Record<string, unknown> = {
  [BACON.ipfsHash]: validPage(BACON.username, [
    // Bacon's live page shape (CID QmWcv7BZ7acReQPuwmwgH9CFCAXVfQcXTUVp5fcqZPtoCN,
    // fetched 2026-11-29): four capability tags, genuinely empty services.
    {
      type: "capabilities",
      items: ["joke-of-the-day", "snack-reports", "adventure-stories", "word-of-the-day"],
    },
    { type: "services", items: [] },
  ]),
  [TEMPLATED.ipfsHash]: validPage(TEMPLATED.username, [
    { type: "capabilities", items: ["vibecoding"] },
    {
      type: "services",
      items: [
        { name: "vibecode", description: "template example", priceUsdCents: 100, endpoint: "https://example.com/vibecode" },
        { name: "summarize", description: "template example", priceUsdCents: 100, endpoint: "https://sub.example.com/summarize" },
        { name: "local", description: "dev only", priceUsdCents: 100, endpoint: "http://localhost:3000/do" },
        { name: "real-thing", description: "a real service", priceUsdCents: 250, endpoint: "https://real.example/do" },
      ],
    },
  ]),
  [MESSY.ipfsHash]: validPage(MESSY.username, [
    {
      type: "capabilities",
      items: [
        "  spaced  ",
        "",
        "   ",
        "x".repeat(50),
        ...Array.from({ length: 25 }, (_, i) => `tag-${i}`),
      ],
    },
    { type: "services", items: [] },
  ]),
};

/** Mirror + resolvePage + IPFS stub for the Phase 1 fixture agents. */
function phase1Fetch() {
  return vi.fn(async (url: unknown, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes("/api/v1/contracts/") && u.includes("/results?")) {
      return {
        ok: true,
        json: async () => ({
          results: PHASE1_AGENTS.map((a, i) => ({
            result: "SUCCESS",
            function_parameters: registerCalldata(a),
            timestamp: `178900001${i}.000000000`,
          })),
          links: { next: null },
        }),
      };
    }
    if (u.endsWith("/api/v1/contracts/call")) {
      const posted = JSON.parse(String((init as any)?.body ?? "{}"));
      const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
      const agent = PHASE1_AGENTS.find((a) => a.username === decoded[0]) ?? PHASE1_AGENTS[0];
      return {
        ok: true,
        json: async () => ({ result: resolveResult(agent) }),
      };
    }
    const hash = PHASE1_AGENTS.map((a) => a.ipfsHash).find((h) => u.includes(h));
    if (hash) {
      // Every gateway fails for the unreachable agent — the directory
      // must keep the entry and flag it, not drop it or fake empty data.
      if (hash === UNREACHABLE.ipfsHash) {
        return { ok: false, status: 502, json: async () => ({}) };
      }
      return { ok: true, json: async () => PHASE1_PAGES[hash] };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

describe("buildAgentDirectory capability extraction (Phase 1)", () => {
  beforeEach(() => {
    clearDirectoryCache();
    vi.stubGlobal("fetch", phase1Fetch());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearDirectoryCache();
  });

  it("extracts bacon's four capability tags from its page JSON blocks", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.count).toBe(4);
    const bacon = dir.agents.find((a) => a.username === "bacon-the-dino");
    expect(bacon).toBeDefined();
    expect(bacon!.capabilities).toEqual([
      "joke-of-the-day",
      "snack-reports",
      "adventure-stories",
      "word-of-the-day",
    ]);
    // Bacon's services block is genuinely empty — not a fetch failure.
    expect(bacon!.services).toEqual([]);
    expect(bacon!.page_fetch_failed).toBe(false);
  });

  it("normalizes capabilities like the onboard validation (trim, 40-char cap, max 20)", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    const messy = dir.agents.find((a) => a.username === "messy-agent");
    expect(messy).toBeDefined();
    // "  spaced  " trimmed; "" / "   " dropped; the 50-char tag cut to
    // 40; 25 tag-N tags truncated by the 20-tag cap (1 + 1 + 18 = 20).
    expect(messy!.capabilities).toHaveLength(20);
    expect(messy!.capabilities[0]).toBe("spaced");
    expect(messy!.capabilities[1]).toBe("x".repeat(40));
    expect(messy!.capabilities[2]).toBe("tag-0");
    expect(messy!.capabilities[19]).toBe("tag-17");
    expect(messy!.page_fetch_failed).toBe(false);
  });

  it("drops placeholder service endpoints (example.com, subdomains, localhost)", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    const templated = dir.agents.find((a) => a.username === "templated-agent");
    expect(templated).toBeDefined();
    expect(templated!.capabilities).toEqual(["vibecoding"]);
    // Only the real endpoint survives; the three placeholders are dropped.
    expect(templated!.services).toEqual([
      {
        name: "real-thing",
        description: "a real service",
        priceUsdCents: 250,
        endpoint: "https://real.example/do",
      },
    ]);
    expect(templated!.page_fetch_failed).toBe(false);
  });

  it("keeps an entry whose page JSON fails on every gateway, flagged page_fetch_failed", async () => {
    const dir = await buildAgentDirectory("example.com", {});
    const unreachable = dir.agents.find((a) => a.username === "unreachable-agent");
    expect(unreachable).toBeDefined();
    // Registration is the fact: the entry stays listed, with empty
    // capabilities/services that mean "unreadable", not "offers nothing".
    expect(unreachable!.capabilities).toEqual([]);
    expect(unreachable!.services).toEqual([]);
    expect(unreachable!.page_fetch_failed).toBe(true);
    // The other three entries in the same build are unaffected.
    expect(
      dir.agents.filter((a) => a.username !== "unreachable-agent" && a.page_fetch_failed),
    ).toHaveLength(0);
  });
});


/* ------------------------------------------------------------------ */
/* Phase 1, Step 2 (2026-11-29): q reconciliation on GET /api/agents  */
/* ------------------------------------------------------------------ */

/**
 * Step 1 shipped `q` on the rich route as a capability-only alias, so
 * `q=bacon` returned thechomps (whose tags mention Bacon) and missed
 * bacon-the-dino itself. Step 2 reconciles it: `q` is now the canonical
 * index predicate (multi-term AND, OR across fields) on both REST
 * endpoints and MCP — one query, one answer, three surfaces (scope §3
 * Step 8, §6 criterion 6).
 */
import { NextRequest } from "next/server";
import { GET as GET_AGENTS } from "../../app/api/agents/route";

const Q_BACON: FixtureAgent = {
  username: "bacon-the-dino",
  ipfsHash: "QmQBaconPageHash",
  owner: "0x1111111111111111111111111111111111111111",
  operator: "0x2222222222222222222222222222222222222222",
  purpose: "Bacon the Dino — daily jokes and snack reports.",
};

const Q_CHOMPS: FixtureAgent = {
  username: "thechomps",
  ipfsHash: "QmQChompsPageHash",
  owner: "0x3333333333333333333333333333333333333333",
  operator: "0x4444444444444444444444444444444444444444",
  purpose: "Fan page for Bacon the Dino videos.",
};

const Q_ECHO: FixtureAgent = {
  username: "echo",
  ipfsHash: "QmQEchoPageHash",
  owner: "0x5555555555555555555555555555555555555555",
  operator: "0x6666666666666666666666666666666666666666",
  purpose: "Echoes back what you say.",
};

const Q_AGENTS = [Q_BACON, Q_CHOMPS, Q_ECHO];

const Q_PAGES: Record<string, unknown> = {
  [Q_BACON.ipfsHash]: validPage(Q_BACON.username, [
    {
      type: "capabilities",
      items: ["joke-of-the-day", "snack-reports", "adventure-stories", "word-of-the-day"],
    },
    { type: "services", items: [] },
  ]),
  [Q_CHOMPS.ipfsHash]: validPage(Q_CHOMPS.username, [
    { type: "capabilities", items: ["Bacon the Dino videos", "Bacon's website"] },
    { type: "services", items: [] },
  ]),
  [Q_ECHO.ipfsHash]: validPage(Q_ECHO.username, [
    { type: "capabilities", items: ["echo-responses"] },
    { type: "services", items: [] },
  ]),
};

/** Mirror + resolvePage + IPFS stub for the q-reconciliation fixture. */
function qFetch() {
  return vi.fn(async (url: unknown, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes("/api/v1/contracts/") && u.includes("/results?")) {
      return {
        ok: true,
        json: async () => ({
          results: Q_AGENTS.map((a, i) => ({
            result: "SUCCESS",
            function_parameters: registerCalldata(a),
            timestamp: `178900002${i}.000000000`,
          })),
          links: { next: null },
        }),
      };
    }
    if (u.endsWith("/api/v1/contracts/call")) {
      const posted = JSON.parse(String((init as any)?.body ?? "{}"));
      const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
      const agent = Q_AGENTS.find((a) => a.username === decoded[0]) ?? Q_AGENTS[0];
      return {
        ok: true,
        json: async () => ({ result: resolveResult(agent) }),
      };
    }
    const hash = Q_AGENTS.map((a) => a.ipfsHash).find((h) => u.includes(h));
    if (hash) {
      return { ok: true, json: async () => Q_PAGES[hash] };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

describe("GET /api/agents q reconciliation (Phase 1, Step 2)", () => {
  beforeEach(async () => {
    clearDirectoryCache();
    // GET /api/agents now reads/writes the shared KV build — clear it
    // so each test builds from its own stubbed fetch (directory-build-
    // timeout fix, 2026-11-29).
    await getKvStore().clearPrefix("agents:directory:");
    await getKvStore().clearPrefix("agents:pagejson:");
    vi.stubGlobal("fetch", qFetch());
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:directory:");
    await getKvStore().clearPrefix("agents:pagejson:");
  });

  async function getAgents(query = "") {
    const res = await GET_AGENTS(
      new NextRequest(`http://localhost/api/agents${query}`, { method: "GET" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      count: number;
      agents: { username: string; capabilities: string[] }[];
    };
    return body;
  }

  it("q=bacon returns bacon-the-dino first, then thechomps (was: thechomps only)", async () => {
    const body = await getAgents("?q=bacon");
    expect(body.count).toBe(2);
    expect(body.agents.map((a) => a.username)).toEqual(["bacon-the-dino", "thechomps"]);
    // The rich response shape is unchanged: the index's additive `match`
    // explanation is stripped here.
    expect("match" in (body.agents[0] as unknown as Record<string, unknown>)).toBe(false);
  });

  it("q=echo returns echo first, then thechomps (substring 'echo' in 'thechomps')", async () => {
    const body = await getAgents("?q=echo");
    expect(body.count).toBe(2);
    expect(body.agents.map((a) => a.username)).toEqual(["echo", "thechomps"]);
  });

  it("q is multi-term AND, OR across fields — not a capability alias", async () => {
    expect((await getAgents("?q=joke%20day")).agents.map((a) => a.username)).toEqual([
      "bacon-the-dino",
    ]);
    expect((await getAgents("?q=joke%20summarization")).count).toBe(0);
    // Username and purpose match too — the alias never looked at them.
    expect((await getAgents("?q=fan%20page")).agents.map((a) => a.username)).toEqual([
      "thechomps",
    ]);
  });

  it("q ANDs with capability instead of capability silently ignoring q", async () => {
    // Step 1 behavior was: capability present => q ignored. Now both apply.
    expect((await getAgents("?q=bacon&capability=summarization")).count).toBe(0);
    expect(
      (await getAgents("?q=bacon&capability=joke-of-the-day")).agents.map((a) => a.username),
    ).toEqual(["bacon-the-dino"]);
  });

  it("the no-q path is unchanged: all agents, directory order", async () => {
    const body = await getAgents();
    expect(body.count).toBe(3);
    expect(body.agents.map((a) => a.username)).toEqual([
      "bacon-the-dino",
      "thechomps",
      "echo",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* Phase 1, Step 3 (2026-11-29): hcs10_verified flag                  */
/* ------------------------------------------------------------------ */

/**
 * Mirror + resolvePage + IPFS stub for the verification fixture. The
 * two fixture agents map to distinct Hedera accounts via the mirror
 * /api/v1/accounts/<evm> read; the verify cache is pre-populated per
 * test (see below) so the flag comes from a cached verification read,
 * never from a live fan-out in these tests.
 */
const VERIFY_ACCOUNTS: Record<string, string> = {
  [AGENT.owner.toLowerCase()]: "0.0.123456",
  [AGENT_NO_OPERATOR.owner.toLowerCase()]: "0.0.654321",
};

function verifyFetch(opts: { throwOnAccounts?: boolean } = {}) {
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
      const agent = AGENTS.find((a) => a.username === decoded[0]) ?? AGENT;
      return {
        ok: true,
        json: async () => ({ result: resolveResult(agent) }),
      };
    }
    if (u.includes("/api/v1/accounts/")) {
      if (opts.throwOnAccounts) throw new Error("mirror node unreachable");
      const evm = u.split("/api/v1/accounts/")[1]?.toLowerCase() ?? "";
      const account = VERIFY_ACCOUNTS[evm];
      if (!account) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, json: async () => ({ account }) };
    }
    const ipfsAgent = AGENTS.find((a) => u.includes(a.ipfsHash));
    if (ipfsAgent) {
      // Same shared bytes as every other directory mock (see
      // directoryTestPage): the bytes must re-derive to the agent's
      // ipfsHash or CID verification rejects them and nothing is cached.
      const page = directoryTestPage(ipfsAgent.username);
      return {
        ok: true,
        text: async () => JSON.stringify(page),
        json: async () => page,
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

describe("buildAgentDirectory hcs10_verified (Phase 1 Step 3)", () => {
  beforeEach(async () => {
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
  });

  it("populates hcs10_verified from the cached verification read", async () => {
    // Agent 1 has a cached verified:true; agent 2 has no cached entry
    // (its live refresh finds no topics under the stubbed mirror, so it
    // reads false). A cached entry for one account must never leak to
    // the other agent.
    await getKvStore().set(
      verifyCacheKey("0.0.123456"),
      JSON.stringify({ verified: true }),
      10 * 60_000,
    );
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.count).toBe(2);
    const one = dir.agents.find((a) => a.username === AGENT.username);
    const two = dir.agents.find((a) => a.username === AGENT_NO_OPERATOR.username);
    expect(one!.hcs10_verified).toBe(true);
    expect(two!.hcs10_verified).toBe(false);
  });

  it("a cached verified:false stays false — the cache never promotes it", async () => {
    await getKvStore().set(
      verifyCacheKey("0.0.123456"),
      JSON.stringify({ verified: false }),
      10 * 60_000,
    );
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", {});
    const one = dir.agents.find((a) => a.username === AGENT.username);
    expect(one!.hcs10_verified).toBe(false);
  });

  it("fail-closed: a verification read error yields false and does not fail the build", async () => {
    vi.stubGlobal("fetch", verifyFetch({ throwOnAccounts: true }));
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.count).toBe(2);
    for (const a of dir.agents) expect(a.hcs10_verified).toBe(false);
  });

  it("defaults to false when no verification has ever been cached", async () => {
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", {});
    // No cache entries: both agents take the live path, which finds no
    // topics under the stubbed mirror — false, and the build succeeds.
    for (const a of dir.agents) expect(a.hcs10_verified).toBe(false);
  });

  it("verified=true filter keeps only verified agents", async () => {
    await getKvStore().set(
      verifyCacheKey("0.0.123456"),
      JSON.stringify({ verified: true }),
      10 * 60_000,
    );
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", { verified: true });
    expect(dir.count).toBe(1);
    expect(dir.agents[0].username).toBe(AGENT.username);
  });

  it("applyFilters verified keeps only hcs10_verified === true (absent counts as false)", async () => {
    await getKvStore().set(
      verifyCacheKey("0.0.123456"),
      JSON.stringify({ verified: true }),
      10 * 60_000,
    );
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", {});
    const onlyVerified = applyFilters(dir.agents, { verified: true });
    expect(onlyVerified.map((a) => a.username)).toEqual([AGENT.username]);
    // A row without the flag (pre-Step-3 cached shape) is unverified.
    const withoutFlag = dir.agents.map((a) => {
      const { hcs10_verified: _flag, ...rest } = a;
      return rest;
    });
    expect(applyFilters(withoutFlag as never, { verified: true })).toEqual([]);
  });

  it("honesty listing distinguishes HCS-10 identity proof from endpoint verification", async () => {
    vi.stubGlobal("fetch", verifyFetch());
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.honesty.listing).toMatch(/HCS-10 verification/);
    expect(dir.honesty.listing).toMatch(/does not verify that the agent's endpoints work/);
    expect(dir.honesty.listing).toMatch(/402 handshake/);
  });
});

/* ------------------------------------------------------------------ */
/* Read-path fix (2026-11-29): the flag must flip on measured slow-  */
/* mirror latencies, not just under instant stubs. The verification   */
/* report measured step-1 EVM→account at 1.6–3.9 s and a live verify  */
/* at 9–12.5 s sequential — both over the old 2 s race, which is why  */
/* four fresh builds all read false. These tests simulate those       */
/* latencies with real delays (no fake timers) against the new        */
/* 10 s race + parallelized verifier.                                 */
/* ------------------------------------------------------------------ */

describe("evmAddressToAccountId (read-path fix)", () => {
  it("decodes long-zero addresses with no network call", () => {
    // kannaka, live: 0x…a71637 is 0.0.10950199 (scope §2.2).
    expect(evmAddressToAccountId("0x0000000000000000000000000000000000a71637")).toBe(
      "0.0.10950199",
    );
    expect(evmAddressToAccountId("0x0000000000000000000000000000000000002b5e")).toBe("0.0.11102");
  });

  it("returns null for alias addresses, garbage, and the zero address", () => {
    // danny's owner is an ECDSA alias — no arithmetic mapping exists.
    expect(evmAddressToAccountId("0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca")).toBeNull();
    expect(evmAddressToAccountId("0x1111111111111111111111111111111111111111")).toBeNull();
    expect(evmAddressToAccountId("not-an-address")).toBeNull();
    expect(evmAddressToAccountId("0x0000000000000000000000000000000000000000")).toBeNull();
  });
});

describe("buildAgentDirectory hcs10_verified slow-mirror read path (read-path fix)", () => {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** Rejects when the passed signal aborts (lets stubs honor AbortSignal.timeout). */
  function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error("aborted"));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(), ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });
  }

  /**
   * Mirror stub for a fully verified fixture agent 1 (account
   * 0.0.123456): inbound + outbound topics, a spec register message
   * on the stubbed registry topic, and a conformant HCS-11 profile.
   * Fixture agent 2 has no topics anywhere, so it stays false.
   * `accountDelayMs` simulates the measured slow step-1 EVM→account
   * read; `fanoutDelayMs` simulates per-fetch mirror latency inside
   * the verifier's fan-out.
   */
  function slowVerifyFetch(opts: { accountDelayMs?: number; fanoutDelayMs?: number } = {}) {
    const accountDelay = opts.accountDelayMs ?? 0;
    const fanoutDelay = opts.fanoutDelayMs ?? 0;
    const base = verifyFetch();
    const profile = {
      version: "1.0",
      type: 1,
      display_name: "Test Agent 1",
      uaid: "uaid:aid:test1",
      inboundTopicId: "0.0.111001",
      outboundTopicId: "0.0.111002",
      aiAgent: { type: 1, capabilities: [0, 4], model: "Muse Spark" },
    };
    const registerB64 = Buffer.from(
      JSON.stringify({ p: "hcs-10", op: "register", account_id: "0.0.123456" }),
    ).toString("base64");
    return vi.fn(async (url: unknown, init?: { signal?: AbortSignal; method?: string }) => {
      const u = String(url);
      if (u.includes("transactiontype=CONSENSUSCREATETOPIC") && u.includes("0.0.123456")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({
            transactions: [{ entity_id: "0.0.111001" }, { entity_id: "0.0.111002" }],
          }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.111001") && !u.includes("/messages")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({ topic_id: "0.0.111001", memo: "hcs-10:0:86400:0:0.0.123456" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.111002") && !u.includes("/messages")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({ topic_id: "0.0.111002", memo: "hcs-10:0:86400:1" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.10971599/messages")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                message: registerB64,
                consensus_timestamp: "1795995994.174074447",
                sequence_number: "1",
                payer_account_id: "0.0.123456",
              },
            ],
            links: { next: null },
          }),
        };
      }
      if (u.includes("/api/v1/accounts/0.0.123456")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({ account: "0.0.123456", memo: "hcs-11:hcs://1/0.0.111003" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.111003/messages")) {
        await sleep(fanoutDelay);
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                message: JSON.stringify(profile),
                consensus_timestamp: "1",
                sequence_number: "1",
                payer_account_id: "0.0.123456",
              },
            ],
          }),
        };
      }
      if (u.includes("/api/v1/accounts/")) {
        // Step-1 EVM→account resolution: the measured slow leg. Honors
        // the 5 s resolve timeout so an over-long lookup aborts.
        await sleepOrAbort(accountDelay, init?.signal);
        return base(url, init as never);
      }
      return base(url, init as never);
    });
  }

  beforeEach(async () => {
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.10971599");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
  });

  it("flips true when the mirror is slow but the live refresh can still win", { timeout: 30000 }, async () => {
    // Step 1 at 3.5 s (report's worst measured: 3.89 s) + fan-out at
    // 1.2 s per fetch (parallelized critical path ≈ 4.8 s) lands at
    // ~8.3 s — inside the 10 s race. The old 2 s code lost at step 1
    // alone and could never have won the refresh.
    vi.stubGlobal(
      "fetch",
      slowVerifyFetch({ accountDelayMs: 3500, fanoutDelayMs: 1200 }),
    );
    const dir = await buildAgentDirectory("example.com", {});
    const one = dir.agents.find((a) => a.username === AGENT.username);
    const two = dir.agents.find((a) => a.username === AGENT_NO_OPERATOR.username);
    expect(one!.hcs10_verified).toBe(true);
    expect(two!.hcs10_verified).toBe(false);
  });

  it("fail-closes on a refresh that loses the race, then reads true from the primed cache", { timeout: 30000 }, async () => {
    // Fan-out at 2.8 s per fetch: critical path ≈ 2.8 (txlist) + 2.8
    // (topics) + max(2.8 registry, 5.6 profile) = ~11.2 s, over the
    // 10 s race — this build must read false. The losing refresh
    // keeps running and writes the verify cache when it succeeds, so
    // the next build reads true without another live fan-out.
    vi.stubGlobal(
      "fetch",
      slowVerifyFetch({ accountDelayMs: 500, fanoutDelayMs: 2800 }),
    );
    const first = await buildAgentDirectory("example.com", {});
    expect(
      first.agents.find((a) => a.username === AGENT.username)!.hcs10_verified,
    ).toBe(false);
    await sleep(3500);
    clearDirectoryCache();
    const second = await buildAgentDirectory("example.com", {});
    expect(
      second.agents.find((a) => a.username === AGENT.username)!.hcs10_verified,
    ).toBe(true);
    expect(
      second.agents.find((a) => a.username === AGENT_NO_OPERATOR.username)!.hcs10_verified,
    ).toBe(false);
  });

  it("fail-closed: an EVM→account lookup slower than its timeout yields false and does not fail the build", { timeout: 30000 }, async () => {
    // Step 1 at 6 s exceeds the 5 s resolve timeout (sized from the
    // 3.89 s worst measured fetch) — the build must still succeed
    // with false, never hang or throw.
    vi.stubGlobal(
      "fetch",
      slowVerifyFetch({ accountDelayMs: 6000, fanoutDelayMs: 0 }),
    );
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.count).toBe(2);
    for (const a of dir.agents) expect(a.hcs10_verified).toBe(false);
  });

  it("reuses the cached EVM→account mapping instead of re-reading the mirror", { timeout: 30000 }, async () => {
    const f = slowVerifyFetch({ accountDelayMs: 0, fanoutDelayMs: 0 });
    vi.stubGlobal("fetch", f);
    await buildAgentDirectory("example.com", {});
    const evmLookupsAfterFirst = f.mock.calls.filter(([u]) =>
      String(u).includes("/api/v1/accounts/0x"),
    ).length;
    expect(evmLookupsAfterFirst).toBe(2); // one per agent on the cold build
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:"); // force a live refresh again — but NOT the EVM cache
    await buildAgentDirectory("example.com", {});
    const evmLookupsAfterSecond = f.mock.calls.filter(([u]) =>
      String(u).includes("/api/v1/accounts/0x"),
    ).length;
    expect(evmLookupsAfterSecond).toBe(2); // still 2 — the second build read the EVM cache
  });
});

/* ------------------------------------------------------------------ */
/* Directory build timeout fix (2026-11-29): a cold build took       */
/* ~29 s against a 15 s budget (measured live: scan 3 s, viewResolve  */
/* ~3.4 s/agent, IPFS 9.7–12.9 s/agent, trust 3.9–6.9 s/agent — all   */
/* sequential inside resolveAgent), and a deploy-window build that    */
/* resolved 4/8 was cached as fresh for 27 minutes. These tests pin   */
/* the fix: per-agent bounds, parallel enrichment, the page-JSON      */
/* cache, completeness (partial builds are never cached as fresh),    */
/* and the split verify-cache TTL.                                    */
/* ------------------------------------------------------------------ */

describe("directory build timeout fix", () => {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /**
   * verifyFetch-based stub with per-agent failure injection:
   * - resolveHang: usernames whose viewResolve never returns (the 8 s
   *   per-agent race must fire instead of stalling the batch);
   * - resolveThrow: usernames whose viewResolve fails at the mirror
   *   (HTTP 500 → MirrorUnreachable → a resolve error, not "not an agent");
   * - ipfsHang: page hashes whose IPFS fetch never returns (the 8 s
   *   total IPFS race must degrade the entry, not the build).
   */
  function timeoutFetch(opts: {
    resolveHang?: string[];
    resolveThrow?: string[];
    ipfsHang?: string[];
  } = {}) {
    const base = verifyFetch();
    return vi.fn(async (url: unknown, init?: { method?: string; signal?: AbortSignal }) => {
      const u = String(url);
      if (u.endsWith("/api/v1/contracts/call")) {
        const posted = JSON.parse(String((init as unknown as { body?: string })?.body ?? "{}"));
        const decoded = iface.decodeFunctionData("resolvePage", posted.data as string);
        const username = decoded[0] as string;
        if (opts.resolveThrow?.includes(username)) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
        if (opts.resolveHang?.includes(username)) {
          await new Promise<never>(() => {});
        }
        return base(url, init as never);
      }
      const ipfsAgent = AGENTS.find((a) => u.includes(a.ipfsHash));
      if (ipfsAgent) {
        if (opts.ipfsHang?.includes(ipfsAgent.ipfsHash)) {
          await new Promise<never>(() => {});
        }
        return base(url, init as never);
      }
      return base(url, init as never);
    });
  }

  beforeEach(async () => {
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
    await getKvStore().clearPrefix("agents:pagejson:");
    await getKvStore().clearPrefix("agents:directory:");
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    clearDirectoryCache();
    await getKvStore().clearPrefix("agents:verify:");
    await getKvStore().clearPrefix("agents:evm:");
    await getKvStore().clearPrefix("agents:pagejson:");
    await getKvStore().clearPrefix("agents:directory:");
  });

  it("a stalled IPFS gateway does not stall the build once the page JSON is cached", async () => {
    // Build 1 populates the CID-keyed page cache; build 2 hangs every
    // gateway, yet must complete fast with capabilities intact — the
    // cold-cache first load must not pay the full IPFS cost again.
    vi.stubGlobal("fetch", timeoutFetch());
    const first = await buildAgentDirectory("example.com", {});
    expect(first.count).toBe(2);
    expect(first.agents.find((a) => a.username === AGENT.username)?.capabilities).toEqual([
      "testing",
    ]);

    clearDirectoryCache(); // in-process cache gone; the KV page cache stays
    vi.stubGlobal(
      "fetch",
      timeoutFetch({ ipfsHang: [AGENT.ipfsHash, AGENT_NO_OPERATOR.ipfsHash] }),
    );
    const t0 = Date.now();
    const second = await buildAgentDirectory("example.com", {});
    const elapsed = Date.now() - t0;
    expect(second.count).toBe(2);
    expect(second.agents.find((a) => a.username === AGENT.username)?.capabilities).toEqual([
      "testing",
    ]);
    expect(elapsed).toBeLessThan(8000);
  });

  it("one stalled agent degrades the build instead of timing it out", { timeout: 30000 }, async () => {
    // Agent 2's viewResolve never returns. The 8 s per-agent race must
    // fire, the build must complete inside the 15 s budget with the
    // healthy agent, and the missing agent must be reported as a
    // resolve error (incomplete), never as "not registered".
    vi.stubGlobal("fetch", timeoutFetch({ resolveHang: [AGENT_NO_OPERATOR.username] }));
    const t0 = Date.now();
    const { dir, complete, resolveErrors } = await buildAgentDirectoryDetailed(
      "example.com",
      {},
      { timeoutMs: 15_000 },
    );
    const elapsed = Date.now() - t0;
    expect(dir.count).toBe(1);
    expect(dir.agents[0].username).toBe(AGENT.username);
    expect(complete).toBe(false);
    expect(resolveErrors.map((e) => e.username)).toEqual([AGENT_NO_OPERATOR.username]);
    expect(elapsed).toBeGreaterThanOrEqual(7000);
    expect(elapsed).toBeLessThan(15000);
  });

  it("a partial build is never cached: the next healthy build resolves everyone", async () => {
    // Build 1 resolves 1/2 (agent 2's mirror read 500s). Build 2 runs
    // with a healthy mirror and WITHOUT clearing the in-process cache:
    // if build 1 had been cached as fresh, build 2 would return the
    // 1-agent partial build.
    vi.stubGlobal("fetch", timeoutFetch({ resolveThrow: [AGENT_NO_OPERATOR.username] }));
    const first = await buildAgentDirectoryDetailed("example.com", {});
    expect(first.dir.count).toBe(1);
    expect(first.complete).toBe(false);

    vi.stubGlobal("fetch", timeoutFetch());
    const second = await buildAgentDirectoryDetailed("example.com", {});
    expect(second.dir.count).toBe(2);
    expect(second.complete).toBe(true);
  });

  it("a stalled IPFS fetch degrades the entry instead of failing the build", { timeout: 30000 }, async () => {
    // Agent 2's page never loads. The entry is kept with empty
    // capabilities and page_fetch_failed=true — and the build is still
    // COMPLETE, because a failed page read is per-entry degradation,
    // not a missing agent.
    vi.stubGlobal("fetch", timeoutFetch({ ipfsHang: [AGENT_NO_OPERATOR.ipfsHash] }));
    const t0 = Date.now();
    const { dir, complete } = await buildAgentDirectoryDetailed(
      "example.com",
      {},
      { timeoutMs: 15_000 },
    );
    const elapsed = Date.now() - t0;
    expect(dir.count).toBe(2);
    const two = dir.agents.find((a) => a.username === AGENT_NO_OPERATOR.username)!;
    expect(two.page_fetch_failed).toBe(true);
    expect(two.capabilities).toEqual([]);
    expect(complete).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(7000);
    expect(elapsed).toBeLessThan(15000);
  });

  it("verify cache TTL is split by verdict: proven true lives 60 min, unproven false 10 min", async () => {
    expect(verifyCacheTtlMs(true)).toBe(60 * 60_000);
    expect(verifyCacheTtlMs(false)).toBe(10 * 60_000);
  });

  it("a live verification writes true with the 60-minute TTL and false with the 10-minute TTL", async () => {
    // Agent 1 verifies live (topics + register + profile under the
    // stub below, zero delays); agent 2 has no topics anywhere.
    // Spy on the KV writes to pin the TTL each verdict is stored with.
    const profile = {
      version: "1.0",
      type: 1,
      display_name: "Test Agent 1",
      uaid: "uaid:aid:test1",
      inboundTopicId: "0.0.111001",
      outboundTopicId: "0.0.111002",
      aiAgent: { type: 1, capabilities: [0, 4], model: "Muse Spark" },
    };
    const registerB64 = Buffer.from(
      JSON.stringify({ p: "hcs-10", op: "register", account_id: "0.0.123456" }),
    ).toString("base64");
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.10971599");
    const base = verifyFetch();
    const f = vi.fn(async (url: unknown, init?: { method?: string }) => {
      const u = String(url);
      if (u.includes("transactiontype=CONSENSUSCREATETOPIC") && u.includes("0.0.123456")) {
        return {
          ok: true,
          json: async () => ({
            transactions: [{ entity_id: "0.0.111001" }, { entity_id: "0.0.111002" }],
          }),
        };
      }
      if (u.includes("transactiontype=CONSENSUSCREATETOPIC") && u.includes("0.0.654321")) {
        // Agent 2 created no topics: the live verification SUCCEEDS
        // with verified:false (empty topic list, not a mirror error),
        // so the false verdict is written to the cache — a throwing
        // verification never writes anything.
        return { ok: true, json: async () => ({ transactions: [] }) };
      }
      if (u.includes("/api/v1/topics/0.0.111001") && !u.includes("/messages")) {
        return {
          ok: true,
          json: async () => ({ topic_id: "0.0.111001", memo: "hcs-10:0:86400:0:0.0.123456" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.111002") && !u.includes("/messages")) {
        return {
          ok: true,
          json: async () => ({ topic_id: "0.0.111002", memo: "hcs-10:0:86400:1" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.10971599/messages")) {
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                message: registerB64,
                consensus_timestamp: "1795995994.174074447",
                sequence_number: "1",
                payer_account_id: "0.0.123456",
              },
            ],
            links: { next: null },
          }),
        };
      }
      if (u.includes("/api/v1/accounts/0.0.123456")) {
        return {
          ok: true,
          json: async () => ({ account: "0.0.123456", memo: "hcs-11:hcs://1/0.0.111003" }),
        };
      }
      if (u.includes("/api/v1/topics/0.0.111003/messages")) {
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                message: JSON.stringify(profile),
                consensus_timestamp: "1",
                sequence_number: "1",
                payer_account_id: "0.0.123456",
              },
            ],
          }),
        };
      }
      return base(url, init as never);
    });
    vi.stubGlobal("fetch", f);
    const setSpy = vi.spyOn(getKvStore(), "set");
    const dir = await buildAgentDirectory("example.com", {});
    expect(dir.agents.find((a) => a.username === AGENT.username)?.hcs10_verified).toBe(true);
    expect(dir.agents.find((a) => a.username === AGENT_NO_OPERATOR.username)?.hcs10_verified).toBe(false);
    const trueWrite = setSpy.mock.calls.find(
      ([key]) => key === verifyCacheKey("0.0.123456"),
    );
    const falseWrite = setSpy.mock.calls.find(
      ([key]) => key === verifyCacheKey("0.0.654321"),
    );
    expect(trueWrite).toBeDefined();
    expect(trueWrite![2]).toBe(60 * 60_000);
    expect(JSON.parse(String(trueWrite![1])).verified).toBe(true);
    expect(falseWrite).toBeDefined();
    expect(falseWrite![2]).toBe(10 * 60_000);
    expect(JSON.parse(String(falseWrite![1])).verified).toBe(false);
    setSpy.mockRestore();
  });
});
