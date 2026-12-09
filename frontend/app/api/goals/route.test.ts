/**
 * GET /api/goals — a KV/read failure must answer 503, never { goal: null }.
 * A null goal would silently hide an existing goal (and its tip-flow
 * pause) from the blockpage.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ throwing: false, goalJson: null as string | null }));

vi.mock("@/lib/server/store", () => ({
  getKvStore: () => ({
    get: async () => {
      if (mocks.throwing) throw new Error("down");
      return mocks.goalJson;
    },
    set: async () => {},
    del: async () => {},
    incr: async () => 0,
    setNx: async () => true,
    clearPrefix: async () => {},
  }),
}));

import { GET } from "./route";

const GOAL_JSON = JSON.stringify({
  username: "creator1",
  owner: "0x" + "aa".repeat(20),
  targetHbar: 100,
  title: "Fund",
  baselineHbar: 10,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

function get(username: string): NextRequest {
  return new NextRequest(`http://localhost/api/goals?username=${encodeURIComponent(username)}`);
}

beforeEach(() => {
  mocks.throwing = false;
  mocks.goalJson = null;
});

describe("GET /api/goals", () => {
  it("returns the stored goal", async () => {
    mocks.goalJson = GOAL_JSON;
    const res = await GET(get("creator1"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { goal?: { username?: string; targetHbar?: number } };
    expect(json.goal?.username).toBe("creator1");
    expect(json.goal?.targetHbar).toBe(100);
  });

  it("returns { goal: null } when no goal exists", async () => {
    const res = await GET(get("nobody"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { goal?: unknown };
    expect(json.goal).toBeNull();
  });

  it("returns 503 — never { goal: null } — when the read fails", async () => {
    mocks.throwing = true;
    const res = await GET(get("creator1"));
    expect(res.status).toBe(503);
    const json = (await res.json()) as { goal?: unknown; error?: string };
    expect(json.goal).toBeUndefined();
    expect(typeof json.error).toBe("string");
  });
});
