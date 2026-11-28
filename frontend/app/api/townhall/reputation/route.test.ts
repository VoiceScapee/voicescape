/**
 * GET /api/townhall/reputation tests — browser redirect into the dapp UI.
 *
 * Browsers (Accept: text/html) opening a reputation link are redirected
 * to the target's blockpage, where the same reputation shows as a badge
 * in the header. The target is normalized to lowercase and resolved
 * against the on-chain Registry first: an unregistered name gets a JSON
 * 404 (no dead page), an unreachable registry fails open to the redirect
 * (the blockpage itself says the name doesn't exist). Machines keep the
 * JSON feed, and a missing or malformed target keeps the JSON error even
 * for browsers — never a redirect to a random page.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/server/townhall/handlers", () => ({
  defaultDeps: () => ({}),
  castRepVote: async () => ({ status: 405, json: { error: "unused in GET tests" } }),
  getReputation: async (_deps: unknown, target: string | undefined) => {
    if (!target) return { status: 400, json: { error: "target is required" } };
    return { status: 200, json: { target, up: 1, down: 0, score: 1, myVote: null } };
  },
}));

vi.mock("@/lib/server/townhall/registry-check", () => ({
  checkRegistration: vi.fn(async () => "registered" as const),
}));

import { checkRegistration } from "@/lib/server/townhall/registry-check";
import { GET } from "./route";

const mockCheckRegistration = vi.mocked(checkRegistration);

beforeEach(() => {
  mockCheckRegistration.mockClear();
  mockCheckRegistration.mockResolvedValue("registered");
});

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
    expect(mockCheckRegistration).toHaveBeenCalledWith("bacon-the-dino");
  });

  it("redirects browsers to the lowercase blockpage for an uppercase target", async () => {
    const res = await GET(req(BROWSER_ACCEPT, "?target=Bacon-The-Dino"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost/bacon-the-dino");
    expect(mockCheckRegistration).toHaveBeenCalledWith("bacon-the-dino");
  });

  it("returns JSON 404 for browsers when the name is not registered", async () => {
    mockCheckRegistration.mockResolvedValue("not-registered");
    const res = await GET(req(BROWSER_ACCEPT, "?target=no-such-page-here"));
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("unknown username");
  });

  it("redirects browsers when the registry is unreachable (fail open)", async () => {
    mockCheckRegistration.mockResolvedValue("unreachable");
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
    expect(mockCheckRegistration).not.toHaveBeenCalled();
  });

  it("does not redirect browsers for a malformed target", async () => {
    const res = await GET(req(BROWSER_ACCEPT, "?target=BAD%20NAME"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const json = (await res.json()) as { target: string; up: number };
    expect(json.target).toBe("BAD NAME");
    expect(json.up).toBe(1);
    expect(mockCheckRegistration).not.toHaveBeenCalled();
  });

  it("returns JSON for application/json", async () => {
    const res = await GET(req("application/json", "?target=bacon-the-dino"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { target: string; up: number; score: number };
    expect(json.target).toBe("bacon-the-dino");
    expect(json.up).toBe(1);
    expect(json.score).toBe(1);
    expect(mockCheckRegistration).not.toHaveBeenCalled();
  });

  it("returns JSON with no Accept header (curl default)", async () => {
    const res = await GET(req(undefined, "?target=bacon-the-dino"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { target: string };
    expect(json.target).toBe("bacon-the-dino");
    expect(mockCheckRegistration).not.toHaveBeenCalled();
  });

  it("returns JSON for application/json even for an unregistered name", async () => {
    mockCheckRegistration.mockResolvedValue("not-registered");
    const res = await GET(req("application/json", "?target=no-such-page-here"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const json = (await res.json()) as { target: string };
    expect(json.target).toBe("no-such-page-here");
    expect(mockCheckRegistration).not.toHaveBeenCalled();
  });
});
