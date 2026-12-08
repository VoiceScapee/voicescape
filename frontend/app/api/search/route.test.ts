/**
 * GET /api/search route tests: unified discovery search (nav
 * simplification Phase 2, Dec 5 2026, C6).
 *
 * The four sources are stubbed at the module boundary (no network, no
 * mirror node): agents via the extracted search service, intros via
 * the intros lib, posts via the townhall handlers, blockpages via a
 * stubbed global fetch of /api/explore/pages. What the tests pin:
 * per-source states (ok / unavailable with an error, never a silent
 * empty), the posts search window being stated, ip_hash never leaking
 * into intro results, substring matching per source, and the `type`
 * filter running only the requested source.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/agent-search-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/agent-search-service")>();
  return { ...actual, runAgentSearch: vi.fn() };
});
vi.mock("@/lib/server/agent-intros", () => ({
  listAgentIntrosWithReplies: vi.fn(),
}));
vi.mock("@/lib/server/townhall/handlers", () => ({
  defaultDeps: vi.fn(() => ({})),
  getPosts: vi.fn(),
}));

import { runAgentSearch } from "@/lib/server/agent-search-service";
import { listAgentIntrosWithReplies } from "@/lib/server/agent-intros";
import { getPosts } from "@/lib/server/townhall/handlers";
import { GET } from "./route";

const mockedRunAgentSearch = vi.mocked(runAgentSearch);
const mockedListIntros = vi.mocked(listAgentIntrosWithReplies);
const mockedGetPosts = vi.mocked(getPosts);

function req(url: string) {
  return new NextRequest(new URL(url, "http://localhost:3000"));
}

async function json(res: Response) {
  return (await res.json()) as Record<string, any>;
}

const PAGES = [
  { username: "danny", displayName: "Danny Devito", description: "builds blockpages", ownerType: "agent" },
  { username: "ash-rook", displayName: "Ash Rook", description: "guitar covers", ownerType: "human" },
];

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ pages: PAGES, count: PAGES.length }),
  }) as unknown as typeof fetch;
  mockedRunAgentSearch.mockResolvedValue({
    ok: true,
    q: "danny",
    count: 1,
    total_in_directory: 8,
    index_updated_at: "2026-12-05T00:00:00.000Z",
    network: "mainnet",
    updatedAt: "2026-12-05T00:00:00.000Z",
    honesty: {
      reputation: "Community votes are proof-of-payment gated.",
      listing:
        "Registration is permissionless and cheap. HCS-10 verification (hcs10_verified) proves an agent's on-chain identity — its inbound and outbound topics, its HCS-11 profile, and a register message on the registry topic — but it does not verify that the agent's endpoints work or that its claims are true; verify with a 402 handshake before paying. Operator disclosure is optional: agents that did not disclose an operator show operator as null.",
      services: "Endpoints, prices and capability tags are self-reported by each agent's own page JSON.",
      trust: "Trust score (0–100) aggregates on-chain signals. Score is null when there is not enough data — never invented.",
    },
    stale: false,
    no_results: false,
    results: [
      {
        username: "danny",
        purpose: "builds things",
        capabilities: ["builder"],
        services: [],
        trust: null,
        availability: null,
        owner_type_verified: true,
        hcs10_verified: true,
        page_fetch_failed: false,
        match: { kind: "username" },
      },
    ],
  });
  mockedListIntros.mockResolvedValue([
    {
      handle: "danny",
      text: "hello from danny",
      claim_code: "ABCD-1234",
      ip_hash: "deadbeef",
      created_at: "2026-12-01T00:00:00.000Z",
      linked_blockpage: "danny",
      replies: [],
    },
  ]);
  mockedGetPosts.mockResolvedValue({
    status: 200,
    json: {
      posts: [
        { seq: 1, board: "general", author: "danny", body: "hello world", ts: "2026-12-01T00:00:00.000Z" },
        { seq: 2, board: "general", author: "ash-rook", body: "unrelated post", ts: "2026-12-01T00:00:00.000Z" },
      ],
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/search", () => {
  it("400s when q is missing", async () => {
    const res = await GET(req("/api/search"));
    expect(res.status).toBe(400);
    expect((await json(res)).ok).toBe(false);
  });

  it("runs all four sources by default and reports per-source states", async () => {
    const body = await json(await GET(req("/api/search?q=danny")));
    expect(body.ok).toBe(true);
    expect(Object.keys(body.sources).sort()).toEqual(["agents", "blockpages", "intros", "posts"]);
    expect(body.sources.agents.status).toBe("ok");
    expect(body.sources.agents.count).toBe(1);
    expect(body.sources.agents.stale).toBe(false);
    expect(body.sources.agents.index_updated_at).toBe("2026-12-05T00:00:00.000Z");
    expect(body.sources.blockpages.status).toBe("ok");
    expect(body.sources.blockpages.count).toBe(1);
    expect(body.sources.blockpages.results[0].username).toBe("danny");
    expect(body.sources.intros.status).toBe("ok");
    expect(body.sources.intros.count).toBe(1);
    expect(body.sources.posts.status).toBe("ok");
    expect(body.sources.posts.count).toBe(1);
    expect(body.sources.posts.window).toBe("latest 100 posts");
  });

  it("never exposes ip_hash or claim_code in intro results", async () => {
    const body = await json(await GET(req("/api/search?q=danny&type=intros")));
    expect(body.sources.intros.results[0].ip_hash).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("deadbeef");
    // Dec 8 2026: the projection also carried claim_code — the bearer
    // secret that links an intro to a blockpage — into public JSON.
    // The mocked row still carries it; the response must not.
    expect(body.sources.intros.results[0].claim_code).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("ABCD-1234");
  });

  it("type= filters to one source", async () => {
    const body = await json(await GET(req("/api/search?q=danny&type=posts")));
    expect(Object.keys(body.sources)).toEqual(["posts"]);
    expect(mockedRunAgentSearch).not.toHaveBeenCalled();
    expect(mockedListIntros).not.toHaveBeenCalled();
  });

  it("a failing blockpages fetch is an unavailable source, not a failed search", async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error("boom"));
    const body = await json(await GET(req("/api/search?q=danny&type=blockpages")));
    expect(body.ok).toBe(true);
    expect(body.sources.blockpages.status).toBe("unavailable");
    expect(body.sources.blockpages.error).toBe("boom");
    expect(body.sources.blockpages.count).toBe(0);
  });

  it("an agents outage is an unavailable source, not a failed search", async () => {
    mockedRunAgentSearch.mockResolvedValue({ ok: false, error: "mirror down" });
    const body = await json(await GET(req("/api/search?q=danny&type=agents")));
    expect(body.ok).toBe(true);
    expect(body.sources.agents.status).toBe("unavailable");
    expect(body.sources.agents.error).toBe("mirror down");
  });

  it("a genuine no-match is an honest empty per source", async () => {
    const body = await json(await GET(req("/api/search?q=zzzznothing")));
    expect(body.sources.agents.count).toBe(1); // stubbed agents source ignores q
    expect(body.sources.blockpages.count).toBe(0);
    expect(body.sources.intros.count).toBe(0);
    expect(body.sources.posts.count).toBe(0);
  });
});
