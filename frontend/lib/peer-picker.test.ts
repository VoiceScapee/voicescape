import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPeerPick,
  fetchPeerDesks,
  groupForPeer,
  groupPeers,
  peerBlurb,
  peerName,
  readPeerPick,
  storePeerPick,
  PEER_PICK_KEY,
  PEER_PICK_CLEARED_EVENT,
  type PeerDesk,
  type PeerManifest,
} from "./peer-picker";

/**
 * The peer picker's logic: the peer list comes from allowed_peers, each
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
  it("reads allowed_peers, drops this site itself, and reports both peers live", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse({
          allowed_peers: [
            "https://deadline-desk-agent.pages.dev",
            "https://agent-atlas-phi.vercel.app",
            "https://voicescape.vercel.app",
          ],
        });
      }
      if (url.includes("deadline-desk-agent.pages.dev")) {
        return mockResponse(deadlineManifest());
      }
      if (url.includes("agent-atlas-phi.vercel.app")) {
        return mockResponse(atlasManifest());
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const desks = await fetchPeerDesks(
      fetcher as unknown as typeof fetch,
      "/agent-manifest.json",
      "https://voicescape.vercel.app",
    );
    expect(desks).toHaveLength(2);
    expect(desks.map((d) => d.name)).toEqual([
      "Deadline Desk Assistant",
      "Agent Atlas",
    ]);
    expect(desks.every((d) => d.live)).toBe(true);
    expect(desks[0].blurb).toContain("Find open prize contests");
    expect(desks[1].blurb).toContain("Ask Atlas to find agentic websites");
    // The peer list comes from allowed_peers, in its order — not a hardcode.
    expect(fetcher).toHaveBeenCalledWith(
      "/agent-manifest.json",
      expect.objectContaining({}),
    );
  });

  it("reports a 402 peer as down, with its host as the name and no blurb", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse({
          allowed_peers: ["https://deadline-desk-agent.pages.dev"],
        });
      }
      return mockResponse({ error: "deployment disabled" }, 402);
    });
    const desks = await fetchPeerDesks(
      fetcher as unknown as typeof fetch,
      "/agent-manifest.json",
      "https://voicescape.vercel.app",
    );
    expect(desks).toHaveLength(1);
    expect(desks[0]).toMatchObject({
      name: "deadline-desk-agent.pages.dev",
      live: false,
      status: 402,
      blurb: "",
    });
  });

  it("reports a peer whose manifest does not parse as down, never throws", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse({
          allowed_peers: ["https://agent-atlas-phi.vercel.app"],
        });
      }
      return mockResponse("NOT JSON", 200);
    });
    const desks = await fetchPeerDesks(
      fetcher as unknown as typeof fetch,
      "/agent-manifest.json",
      "https://voicescape.vercel.app",
    );
    expect(desks[0]).toMatchObject({ live: false, status: "unreachable" });
  });

  it("reports a peer with no networks list as down, not live", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/agent-manifest.json") {
        return mockResponse({
          allowed_peers: ["https://agent-atlas-phi.vercel.app"],
        });
      }
      return mockResponse({ brand: "Agent Atlas", networks: [] });
    });
    const desks = await fetchPeerDesks(
      fetcher as unknown as typeof fetch,
      "/agent-manifest.json",
      "https://voicescape.vercel.app",
    );
    expect(desks[0].live).toBe(false);
  });

  it("throws when the site's own manifest cannot be read at all", async () => {
    const fetcher = vi.fn(async () => mockResponse({}, 500));
    await expect(
      fetchPeerDesks(
        fetcher as unknown as typeof fetch,
        "/agent-manifest.json",
        "https://voicescape.vercel.app",
      ),
    ).rejects.toThrow(/Could not read the peer list/);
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
      { name: "Rayo", url: "https://rayo.example", blurb: "", group: "Peer desks", live: true, status: 200 },
      { name: "Deadline Desk", url: "https://deadline.example", blurb: "", group: "Help desks", live: true, status: 200 },
      { name: "Agent Atlas", url: "https://atlas.example", blurb: "", group: "Verifiers & checkers", live: true, status: 200 },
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
