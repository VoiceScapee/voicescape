/**
 * GET /api/townhall/leaderboard tests — public read, no auth.
 * Browsers (Accept: text/html) are redirected to the dapp Leaderboard
 * page; machines keep the JSON feed.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/townhall/badges", () => ({
  defaultDepsForBadges: () => ({ hcs: {} }),
  computeLeaderboard: async () => [
    { username: "alice", wallet: "0xaaa", score: 42, badgeCount: 1, topBadge: null },
    { username: "bob", wallet: null, score: 10, badgeCount: 0, topBadge: null },
  ],
}));

import { GET } from "./route";

const URL = "http://localhost/api/townhall/leaderboard";
const BROWSER_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const jsonReq = () =>
  new NextRequest(URL, { headers: { accept: "application/json" } });
const browserReq = () =>
  new NextRequest(URL, { headers: { accept: BROWSER_ACCEPT } });
const bareReq = () => new NextRequest(URL);

describe("GET /api/townhall/leaderboard", () => {
  it("returns 200 with leaders — no session required", async () => {
    const res = await GET(jsonReq());
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      leaders: { username: string; score: number; badgeCount: number }[];
    };
    expect(json.leaders).toHaveLength(2);
    expect(json.leaders[0]!.username).toBe("alice");
    expect(json.leaders[0]!.score).toBe(42);
  });

  it("returns JSON with no Accept header (curl default)", async () => {
    const res = await GET(bareReq());
    expect(res.status).toBe(200);
    const json = (await res.json()) as { leaders: unknown[] };
    expect(json.leaders).toHaveLength(2);
  });

  it("redirects browsers to the dapp Leaderboard page", async () => {
    const res = await GET(browserReq());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost/leaderboard");
  });
});
