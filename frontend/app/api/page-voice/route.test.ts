/**
 * POST /api/page-voice route tests: navigate intents (C9, Phase 4) and
 * the AI-fallback-never-navigates invariant.
 *
 * The deterministic router answers navigate intents with a `navigateTo`
 * action (a local router path — never an MCP call). The AI fallback
 * returns speak/steps ONLY, even when it answers: an unmatched prompt
 * must never produce a guessed destination. The agents search behind
 * "find an agent who…" is stubbed at the service boundary; the
 * free-tier AI planner is stubbed at global fetch (no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/agent-search-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/agent-search-service")>();
  return { ...actual, runAgentSearch: vi.fn() };
});

import { runAgentSearch } from "@/lib/server/agent-search-service";
import { POST } from "./route";

const mockedRunAgentSearch = vi.mocked(runAgentSearch);

function post(transcript: string, extra: Record<string, unknown> = {}) {
  return new NextRequest("http://localhost/api/page-voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcript, lang: "en", ...extra }),
  });
}

async function json(res: Response) {
  return (await res.json()) as Record<string, any>;
}

const AI_OK = {
  ok: true,
  json: async () => ({
    choices: [{ message: { content: '{"speak":"AI answer here.","steps":["step one"]}' } }],
  }),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedRunAgentSearch.mockResolvedValue({
    ok: true,
    q: "builds websites",
    count: 2,
    total_in_directory: 8,
    index_updated_at: "2026-12-05T00:00:00.000Z",
    network: "mainnet",
    updatedAt: "2026-12-05T00:00:00.000Z",
    honesty: {
      reputation: "r",
      listing: "l",
      services: "s",
      trust: "t",
    },
    stale: false,
    no_results: false,
    results: [],
  });
  global.fetch = vi.fn().mockResolvedValue(AI_OK) as unknown as typeof fetch;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/page-voice — navigate intents (C9)", () => {
  it("take me to Explore returns navigateTo /explore", async () => {
    const body = await json(await POST(post("take me to Explore")));
    expect(body.ok).toBe(true);
    expect(body.action?.navigateTo).toBe("/explore");
    expect(body.speak).toContain("Explore");
  });

  it("take me home / to Agents return their destinations", async () => {
    expect((await json(await POST(post("take me home")))).action?.navigateTo).toBe("/");
    expect((await json(await POST(post("take me to Agents")))).action?.navigateTo).toBe("/agents");
  });

  it("find an agent who… speaks the count and navigates to Explore with the search", async () => {
    const body = await json(await POST(post("find an agent who builds websites")));
    expect(body.ok).toBe(true);
    expect(body.speak).toContain("2");
    expect(body.action?.navigateTo).toBe("/explore?q=builds%20websites&tab=agents");
    expect(mockedRunAgentSearch).toHaveBeenCalled();
  });

  it("find an agent with no query goes to the directory, not a guessed search", async () => {
    const body = await json(await POST(post("find an agent")));
    expect(body.action?.navigateTo).toBe("/agents");
    expect(mockedRunAgentSearch).not.toHaveBeenCalled();
  });

  it("a find-agent miss still navigates to Explore with the search applied", async () => {
    mockedRunAgentSearch.mockResolvedValue({
      ok: true,
      q: "quantum knitting",
      count: 0,
      total_in_directory: 8,
      index_updated_at: "2026-12-05T00:00:00.000Z",
      network: "mainnet",
      updatedAt: "2026-12-05T00:00:00.000Z",
      honesty: { reputation: "r", listing: "l", services: "s", trust: "t" },
      stale: false,
      no_results: true,
      results: [],
    });
    const body = await json(await POST(post("find an agent who does quantum knitting")));
    expect(body.action?.navigateTo).toBe("/explore?q=quantum%20knitting&tab=agents");
    expect(body.speak).toContain("No agents match");
  });
});

describe("POST /api/page-voice — seasonal intents (Christmas)", () => {
  // The YouTube /live page variants the seasonal cases parse: a live
  // channel serves a canonical link to the live video; an offline one
  // serves a page with no live signal at all.
  const LIVE_HTML =
    '<html><head><link rel="canonical" href="https://www.youtube.com/watch?v=y3ml6k9uuvU"></head></html>';
  const OFFLINE_HTML = "<html><head></head><body>not live</body></html>";

  function stubYouTube(html: string) {
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => html,
    } as unknown as Response);
  }

  it("christmas-music navigates to Brandon's page when the stream is live", async () => {
    stubYouTube(LIVE_HTML);
    const body = await json(await POST(post("play the Christmas music")));
    expect(body.ok).toBe(true);
    expect(body.action?.navigateTo).toBe("/user-10424063");
    expect(body.speak).toContain("playing live");
  });

  it("christmas navigates to the stream when it is live, and names the end date", async () => {
    stubYouTube(LIVE_HTML);
    const body = await json(await POST(post("what's new for Christmas?")));
    expect(body.action?.navigateTo).toBe("/user-10424063");
    expect(body.speak).toContain("January 1, 2027");
  });

  it("christmas-music answers WITHOUT navigating when the stream is not live", async () => {
    stubYouTube(OFFLINE_HTML);
    const body = await json(await POST(post("play the Christmas music")));
    expect(body.ok).toBe(true);
    expect(body.action).toBeUndefined();
    expect(body.speak).toContain("isn't live right now");
  });

  it("christmas-music answers WITHOUT navigating when the live check fails", async () => {
    // Honest unknown: a flaky scrape must never be reported as "offline",
    // and must never navigate to a page whose stream state is unknown.
    vi.mocked(global.fetch).mockRejectedValue(new Error("youtube down"));
    const body = await json(await POST(post("play the Christmas music")));
    expect(body.ok).toBe(true);
    expect(body.action).toBeUndefined();
    expect(body.speak).toContain("couldn't confirm");
  });

  it("christmas-office navigates to the home anchor, no live check needed", async () => {
    const body = await json(await POST(post("take me to the office")));
    expect(body.action?.navigateTo).toBe("/#office");
    expect(body.speak).toContain("office");
  });

  it("christmas-end speaks the exact end date with no action", async () => {
    const body = await json(await POST(post("when does Christmas end?")));
    expect(body.ok).toBe(true);
    expect(body.speak).toContain("January 1, 2027");
    expect(body.action).toBeUndefined();
  });

  it("seasonal intents stop matching after SEASON_END", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2027-01-02T12:00:00"));
    try {
      const body = await json(await POST(post("show me Christmas")));
      // Falls through to the AI fallback (stubbed) — no seasonal answer,
      // no navigation to a dead season.
      expect(body.speak).toBe("AI answer here.");
      expect(body.action).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("POST /api/page-voice — AI fallback never navigates (invariant)", () => {
  it("an AI fallback answer carries no action", async () => {
    const body = await json(await POST(post("tell me something interesting about hedera")));
    expect(body.ok).toBe(true);
    expect(body.speak).toBe("AI answer here.");
    expect(body.action).toBeUndefined();
  });

  it("an unmatched navigation-ish phrase falls back to the capability reply, never a guessed destination", async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error("planner down"));
    const body = await json(await POST(post("show me around the place")));
    expect(body.ok).toBe(true);
    expect(body.action).toBeUndefined();
    expect(body.speak).toContain("Here's what I can tell you about");
  });

  it("a failed AI planner still yields the capability reply with no action", async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error("planner down"));
    const body = await json(await POST(post("blorpt zzz quux")));
    expect(body.ok).toBe(true);
    expect(body.action).toBeUndefined();
    expect(body.speak).toContain("Here's what I can tell you about");
  });
});
