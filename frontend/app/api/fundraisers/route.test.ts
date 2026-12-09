/**
 * GET /api/fundraisers — a board-index failure must answer 503, never a
 * 200 with an empty board (which the client would render as
 * "No fundraisers yet.").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ok: true,
  entries: [] as Array<{ username: string }>,
  throwing: false,
}));

vi.mock("@/lib/server/fundraisers", () => ({
  defaultFundraiserDeps: () => ({}),
  listFundraisers: async () => {
    if (mocks.throwing) throw new Error("down");
    return { fundraisers: mocks.entries, ok: mocks.ok };
  },
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.ok = true;
  mocks.entries = [];
  mocks.throwing = false;
});

describe("GET /api/fundraisers", () => {
  it("returns the board on success", async () => {
    mocks.entries = [{ username: "alice" }];
    const res = await GET();
    expect(res.status).toBe(200);
    const json = (await res.json()) as { fundraisers?: Array<{ username: string }> };
    expect(json.fundraisers).toEqual([{ username: "alice" }]);
  });

  it("returns 503 with an error when the board index cannot be read", async () => {
    mocks.ok = false;
    const res = await GET();
    expect(res.status).toBe(503);
    const json = (await res.json()) as { fundraisers?: unknown[]; error?: string };
    expect(json.fundraisers).toEqual([]);
    expect(typeof json.error).toBe("string");
  });

  it("returns 503 when the listing throws", async () => {
    mocks.throwing = true;
    const res = await GET();
    expect(res.status).toBe(503);
  });
});
