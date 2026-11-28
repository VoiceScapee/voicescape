/**
 * GET /api/townhall/reputation tests — browser redirect into the dapp UI.
 *
 * Browsers (Accept: text/html) opening a reputation link are redirected
 * to the target's blockpage, where the same reputation shows as a badge
 * in the header. Machines keep the JSON feed, and a missing or malformed
 * target keeps the JSON error even for browsers — never a redirect to a
 * random page.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/townhall/handlers", () => ({
  defaultDeps: () => ({}),
  castRepVote: async () => ({ status: 405, json: { error: "unused in GET tests" } }),
  getReputation: async (_deps: unknown, target: string | undefined) => {
    if (!target) return { status: 400, json: { error: "target is required" } };
    return { status: 200, json: { target, up: 1, down: 0, score: 1, myVote: null } };
  },
}));

import { GET } from "./route";

const BASE = "http://localhost/api/townhall/reputation";
const BROWSER_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const req = (accept: string | undefined, query: string) =>
  new NextRequest(
    `${BASE}${query}`,
    accept === undefined ? {} : { headers: { accept } },
  );

describe("GET /api/townhall/reputation", () => {
  it("redirects browsers to the target's blockpage", async () => {
    const res = await GET(req(BROWSER_ACCEPT, "?target=bacon-the-dino"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost/bacon-the-dino");
  });

  it("keeps the JSON 400 for browsers when the target is missing", async () => {
    const res = await GET(req(BROWSER_ACCEPT, ""));
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("target is required");
  });

  it("does not redirect browsers for a malformed target", async () => {
    const res = await GET(req(BROWSER_ACCEPT, "?target=BAD%20NAME"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const json = (await res.json()) as { target: string; up: number };
    expect(json.target).toBe("BAD NAME");
    expect(json.up).toBe(1);
  });

  it("returns JSON for application/json", async () => {
    const res = await GET(req("application/json", "?target=bacon-the-dino"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { target: string; up: number; score: number };
    expect(json.target).toBe("bacon-the-dino");
    expect(json.up).toBe(1);
    expect(json.score).toBe(1);
  });

  it("returns JSON with no Accept header (curl default)", async () => {
    const res = await GET(req(undefined, "?target=bacon-the-dino"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { target: string };
    expect(json.target).toBe("bacon-the-dino");
  });
});
