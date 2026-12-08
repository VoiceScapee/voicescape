import { afterEach, describe, expect, it, vi } from "vitest";
import {
  capabilityBucketsForTags,
  clearPeerPick,
  countCapabilityBuckets,
  fetchPeerDesks,
  groupForPeer,
  groupPeers,
  peerBaseForImport,
  peerBlurb,
  peerFallbackName,
  peerName,
  readPeerPick,
  storePeerPick,
  PEER_PICK_KEY,
  PEER_PICK_CLEARED_EVENT,
  type PeerDesk,
  type PeerManifest,
} from "./peer-picker";

/**
 * The peer picker's logic: the peer list comes from linking.imports, each
 * peer's name / blurb / group comes from its own published manifest, and
 * liveness is a live fetch — never a hardcoded list. These tests run the
 * logic against canned manifests, never the network.
 */

function mockResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (typeof body === "string" && body === "NOT JSON") {
        throw new SyntaxError("Unexpected token");
      }
      return body;
    },
  } as unknown as Response;
}

function atlasManifest(): PeerManifest {
  return {
    brand: "Agent Atlas",
    networks: [
      {
        name: "agent_atlas",
        description:
          "Ask Atlas to find agentic websites by what they do, or to check a site before you link to it.",
        tags: ["directory", "registry", "conformance", "trust", "agentified-website"],
      },
    ],
  };
}

function deadlineManifest(): PeerManifest {
  return {
    brand: "Deadline Desk Assistant",
    networks: [
      {
        name: "deadline_desk",
        description:
          "Find open prize contests and hackathons you can still enter, shortlist them and get a back-planned schedule.",
        tags: ["agentified-website"],
      },
    ],
  };
}

function stubSessionStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchPeerDesks", () => {
  // The site manifest the picker reads: linking.imports carries the exact
  // agent URLs the desk wires — peer base plus the network name as the
  // last segment. The manifest lives at the peer base.
  function siteManifestWith(
    entries: Array<{ url: string; network: string }>,
  ) {
    return {
      linking: {
        imports: entries.map((e) => ({ url: e.url, network: e.network })),
      },
    };
  }

  function siteManifest() {
    return siteManifestWith([
      {
        url: "https://deadline-desk-agent.pages.dev/deadline_desk",
        network: "deadline_desk",
      },
      {
        url: "https://cocvn157.github.io/nanda-seal/nanda_seal_verifier",
        network: "nanda_seal_verifier",
      },
      {
        url: "https://agent-atlas-phi.vercel.app/agent_atlas",
        network: "agent_atlas",
      },
      { url: "https://voicescape.vercel.app/intros", network: "intros" },
    ]);
  }

  function peerFetcher() {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === "/agent-manifest.json") return mockResponse(siteManifest());
      if (url.includes("deadline-desk-agent.pages.dev")) {
        return mockResponse(deadlineManifest());
      }
      if (url.includes("cocvn157.github.io/nanda-seal")) {
        return mockResponse({
          brand: "NandaSeal Trust Studio",
          networks: [
            {
              name: "nanda_seal_verifier",
              description: "Seal a site manifest so others can trust it.",
              tags: ["trust", "conformance"],
            },
          ],
        });
      }
      if (url.includes("agent-atlas-phi.vercel.app")) {
        return mockResponse(atlasManifest());
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    return { fetcher, calls };
  }

  async function runDesks(fetcher: unknown) {
    return fetchPeerDesks(
      fetcher as unknown as typeof fetch,
      "/agent-manifest.json",
      "https://voicescape.vercel.app",
    );
  }

  it("reads linking.imports, drops this site itself, and reports each peer live", async () => {
    const { fetcher, calls } = peerFetcher();
    const desks = await runDesks(fetcher);
    expect(desks).toHaveLength(3);
    expect(desks.map((d) => d.name)).toEqual([
      "Deadline Desk Assistant",
      "NandaSeal Trust Studio",
      "Agent Atlas",
    ]);
    expect(desks.every((d) => d.live)).toBe(true);
    expect(desks[1].blurb).toContain("Seal a site manifest");
    // The peer list comes from linking.imports, in its order — not a hardcode.
    expect(fetcher).toHaveBeenCalledWith(
      "/agent-manifest.json",
      expect.objectContaining({}),
    );
    // A subpath peer's manifest is fetched under its own path — never the
    // origin root above it, which has no manifest at all (404), and never
    // under the agent address, which is also a 404: the import url is the
    // peer base plus the network name, and the network segment comes off.
    expect(calls).toContain(
      "https://cocvn157.github.io/nanda-seal/agent-manifest.json",
    );
    expect(calls).not.toContain("https://cocvn157.github.io/agent-manifest.json");
    expect(calls).not.toContain(
      "https://cocvn157.github.io/nanda-seal/nanda_seal_verifier/agent-manifest.json",
    );
    expect(calls).not.toContain(
      "https://deadline-desk-agent.pages.dev/deadline_desk/agent-manifest.json",
    );
  });

  it("reports a 402 subpath peer as down, named by its slug", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse(
          siteManifestWith([
            {
              url: "https://ghea12.github.io/trustdesk/trustdesk",
              network: "trustdesk",
            },
          ]),
        );
      }
      return mockResponse({ error: "deployment disabled" }, 402);
    });
    const desks = await runDesks(fetcher);
    expect(desks).toHaveLength(1);
    expect(desks[0]).toMatchObject({
      name: "trustdesk",
      live: false,
      status: 402,
      blurb: "",
    });
  });

  it("reports a peer whose manifest does not parse as down, never throws", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse(
          siteManifestWith([
            {
              url: "https://agent-atlas-phi.vercel.app/agent_atlas",
              network: "agent_atlas",
            },
          ]),
        );
      }
      return mockResponse("NOT JSON", 200);
    });
    const desks = await runDesks(fetcher);
    expect(desks[0]).toMatchObject({ live: false, status: "unreachable" });
  });

  it("reports a peer with no networks list as down, not live", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse(
          siteManifestWith([
            {
              url: "https://agent-atlas-phi.vercel.app/agent_atlas",
              network: "agent_atlas",
            },
          ]),
        );
      }
      return mockResponse({ brand: "Agent Atlas", networks: [] });
    });
    const desks = await runDesks(fetcher);
    expect(desks[0].live).toBe(false);
  });

  it("throws when the site's own manifest cannot be read at all", async () => {
    const fetcher = vi.fn(async () => mockResponse({}, 500));
    await expect(runDesks(fetcher)).rejects.toThrow(
      /Could not read the peer list/,
    );
  });

  it("throws no peer when the manifest carries no imports list", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") return mockResponse({ brand: "x" });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    await expect(runDesks(fetcher)).resolves.toEqual([]);
  });
});

describe("peerBaseForImport", () => {
  it("strips the network segment off the agent address", () => {
    expect(
      peerBaseForImport({
        url: "https://deadline-desk-agent.pages.dev/deadline_desk",
        network: "deadline_desk",
      }),
    ).toBe("https://deadline-desk-agent.pages.dev");
    expect(
      peerBaseForImport({
        url: "https://cocvn157.github.io/nanda-seal/nanda_seal_verifier",
        network: "nanda_seal_verifier",
      }),
    ).toBe("https://cocvn157.github.io/nanda-seal");
  });

  it("leaves the url alone when it is already the peer base", () => {
    expect(
      peerBaseForImport({
        url: "https://agent-atlas-phi.vercel.app",
        network: "agent_atlas",
      }),
    ).toBe("https://agent-atlas-phi.vercel.app");
    expect(
      peerBaseForImport({ url: "https://example.com/somewhere" }),
    ).toBe("https://example.com/somewhere");
  });
});

describe("groupForPeer", () => {
  it("groups a directory / conformance peer as a verifier", () => {
    expect(groupForPeer(atlasManifest())).toBe("Verifiers & checkers");
  });

  it("groups a desk by its brand name", () => {
    expect(groupForPeer(deadlineManifest())).toBe("Help desks");
  });

  it("groups an x402 / bounty peer as money and work", () => {
    expect(
      groupForPeer({
        brand: "Bounty Desk",
        networks: [{ name: "bounty_desk", description: "Work.", tags: ["x402", "job"] }],
      }),
    ).toBe("Money & work");
  });

  it("groups a peer with no signal as a peer desk", () => {
    expect(
      groupForPeer({
        brand: "Rayo",
        networks: [{ name: "rayo", description: "Search.", tags: ["search"] }],
      }),
    ).toBe("Peer desks");
  });
});

describe("groupPeers", () => {
  it("orders groups verifiers, help desks, money, then peer desks", () => {
    const peers: PeerDesk[] = [
      { name: "Rayo", url: "https://rayo.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: [] },
      { name: "Deadline Desk", url: "https://deadline.example", blurb: "", group: "Help desks", live: true, status: 200, tags: ["desk"] },
      { name: "Agent Atlas", url: "https://atlas.example", blurb: "", group: "Verifiers & checkers", live: true, status: 200, tags: ["directory", "trust"] },
    ];
    expect(groupPeers(peers).map((g) => g.label)).toEqual([
      "Verifiers & checkers",
      "Help desks",
      "Peer desks",
    ]);
  });
});

describe("peerName and peerBlurb", () => {
  it("prefers the brand, then the network name, then the host", () => {
    expect(peerName(atlasManifest(), "https://agent-atlas-phi.vercel.app")).toBe(
      "Agent Atlas",
    );
    expect(
      peerName({ networks: [{ name: "plain_desk", description: "x" }] }, "https://plain.example"),
    ).toBe("plain_desk");
    expect(peerName({}, "https://plain.example")).toBe("plain.example");
    // A subpath peer with no manifest to name it falls back to its slug —
    // several peers can share one host, so the host alone would name them
    // all the same.
    expect(peerName({}, "https://cocvn157.github.io/nanda-seal")).toBe(
      "nanda-seal",
    );
    expect(peerFallbackName("https://cocvn157.github.io/nanda-seal")).toBe(
      "nanda-seal",
    );
    expect(
      peerFallbackName("https://deadline-desk-agent.pages.dev"),
    ).toBe("deadline-desk-agent.pages.dev");
  });

  it("keeps a short description whole and cuts a long one at a word", () => {
    expect(peerBlurb(atlasManifest())).toContain("Ask Atlas");
    const long = peerBlurb({
      networks: [{ description: "word ".repeat(60).trim() }],
    });
    expect(long.length).toBeLessThanOrEqual(141);
    expect(long.endsWith("…")).toBe(true);
    expect(peerBlurb({})).toBe("");
  });
});

describe("peer pick storage", () => {
  it("round-trips a pick through sessionStorage", () => {
    const store = stubSessionStorage();
    storePeerPick({
      name: "Deadline Desk",
      url: "https://deadline-desk-agent.pages.dev",
      pickedAt: "2026-12-07T00:00:00.000Z",
    });
    expect(readPeerPick()).toEqual({
      name: "Deadline Desk",
      url: "https://deadline-desk-agent.pages.dev",
      pickedAt: "2026-12-07T00:00:00.000Z",
    });
    expect(store.get(PEER_PICK_KEY)).toContain("Deadline Desk");
  });

  it("returns null for a malformed or incomplete stored pick", () => {
    const store = stubSessionStorage();
    store.set(PEER_PICK_KEY, "not json{");
    expect(readPeerPick()).toBeNull();
    store.set(PEER_PICK_KEY, JSON.stringify({ name: "Deadline Desk" }));
    expect(readPeerPick()).toBeNull();
  });

  it("clearing removes the pick and tells the picker it cleared", () => {
    const store = stubSessionStorage();
    const dispatch = vi.fn();
    vi.stubGlobal("window", { dispatchEvent: dispatch });
    storePeerPick({
      name: "Agent Atlas",
      url: "https://agent-atlas-phi.vercel.app",
      pickedAt: "2026-12-07T00:00:00.000Z",
    });
    clearPeerPick();
    expect(store.has(PEER_PICK_KEY)).toBe(false);
    expect(readPeerPick()).toBeNull();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: PEER_PICK_CLEARED_EVENT }),
    );
  });

  it("is a no-op without a browser (no sessionStorage, no window)", () => {
    expect(readPeerPick()).toBeNull();
    expect(() =>
      storePeerPick({
        name: "Agent Atlas",
        url: "https://agent-atlas-phi.vercel.app",
        pickedAt: "",
      }),
    ).not.toThrow();
    expect(() => clearPeerPick()).not.toThrow();
  });
});

describe("capabilityBucketsForTags / countCapabilityBuckets", () => {
  it("puts Atlas-style conformance tags in Audits & verification", () => {
    expect(
      capabilityBucketsForTags(["directory", "registry", "conformance", "trust", "agentified-website"]),
    ).toContain("audits");
  });

  it("puts travel and civic-guide tags in Travel & civic guides", () => {
    expect(capabilityBucketsForTags(["travel", "flights", "agentified-website"])).toContain(
      "travel",
    );
    expect(capabilityBucketsForTags(["civic", "guidance"])).toContain("travel");
  });

  it("puts search and code tags in Data & code", () => {
    expect(capabilityBucketsForTags(["search", "code", "api"])).toContain("data");
  });

  it("puts crypto and web3-security tags in On-chain checks", () => {
    expect(capabilityBucketsForTags(["cryptography", "audit"])).toContain("onchain");
    expect(capabilityBucketsForTags(["web3-security"])).toContain("onchain");
  });

  it("matches squashed substrings, so agentified-website does not create a bucket", () => {
    expect(capabilityBucketsForTags(["agentified-website"])).toEqual([]);
    expect(capabilityBucketsForTags(["x402", "job"])).toEqual([]);
  });

  it("counts only buckets with at least two live peers — the live sample", () => {
    const peers: PeerDesk[] = [
      // Audits & verification (2 live — exactly at the threshold).
      { name: "Agent Atlas", url: "https://atlas.example", blurb: "", group: "Verifiers & checkers", live: true, status: 200, tags: ["directory", "trust"] },
      { name: "Review Desk", url: "https://review.example", blurb: "", group: "Verifiers & checkers", live: true, status: 200, tags: ["review"] },
      // On-chain checks (2 live): NandaSeal's cryptography tag matches the
      // crypto stem; VektorZero's web3-security matches the web3 stem.
      { name: "NandaSeal", url: "https://nanda.example", blurb: "", group: "Verifiers & checkers", live: true, status: 200, tags: ["cryptography"] },
      { name: "VektorZero", url: "https://vektor.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: ["web3-security"] },
      // Travel & civic guides (2 live).
      { name: "FlightRights", url: "https://flight.example", blurb: "", group: "Help desks", live: true, status: 200, tags: ["travel"] },
      { name: "RecallDesk", url: "https://recall.example", blurb: "", group: "Help desks", live: true, status: 200, tags: ["civic"] },
      // Data & code (2 live).
      { name: "Plainly", url: "https://plainly.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: ["search", "research"] },
      { name: "Shutdown Clerk", url: "https://shutdown.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: ["code"] },
      // A live peer with no matching tag, and a dead peer with a matching tag.
      { name: "Plain", url: "https://plain.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: ["x402"] },
      { name: "Down Desk", url: "https://down.example", blurb: "", group: "Help desks", live: false, status: 0, tags: ["travel"] },
    ];
    const counts = countCapabilityBuckets(peers);
    expect(counts).toEqual([
      { id: "audits", label: "Audits & verification", count: 2 },
      { id: "travel", label: "Travel & civic guides", count: 2 },
      { id: "data", label: "Data & code", count: 2 },
      { id: "onchain", label: "On-chain checks", count: 2 },
    ]);
  });

  it("drops a bucket that falls below two live peers", () => {
    const peers: PeerDesk[] = [
      { name: "Solo", url: "https://solo.example", blurb: "", group: "Peer desks", live: true, status: 200, tags: ["web3-security"] },
    ];
    expect(countCapabilityBuckets(peers)).toEqual([]);
  });
});
