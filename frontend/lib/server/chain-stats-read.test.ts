/**
 * Shared chain-stats read tests: the counting lanes, the 15-minute
 * module cache, the fresh bypass, and the fail-soft contract (any
 * mirror error → all lanes null, never a throw — the homepage shell
 * hides the proof block instead of showing invented numbers).
 *
 * The route-level behavior is covered end-to-end through GET in
 * app/api/chain/stats/route.test.ts; this file pins the shared reader
 * itself, so the homepage and the route can never drift apart.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

function page(
  results: Array<{ error_message?: string | null; function_parameters?: string | null }>,
): Response {
  return new Response(JSON.stringify({ results, links: { next: null } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Mirror stub: registry has 1 successful registerPage call (plus a
 * reverted one that must NOT count); tips has 1 successful tipPage
 * call plus 1 buyListing purchase (a settled payment, not a tip).
 */
function mirrorStub() {
  return vi.fn((url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("0.0.10854058")) {
      return Promise.resolve(
        page([
          { error_message: "", function_parameters: "0xc02fdb27dead" },
          { error_message: "0x08c379a0", function_parameters: "0xc02fdb27beef" },
        ]),
      );
    }
    if (u.includes("0.0.10854060")) {
      return Promise.resolve(
        page([
          { error_message: "", function_parameters: "0x8b0de5cbdead" },
          { error_message: "", function_parameters: "0x8e893f021234" },
        ]),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  });
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readChainStats", () => {
  it("counts the mirror lanes; x402 is null with no directory seed", async () => {
    vi.stubGlobal("fetch", mirrorStub());
    const { readChainStats } = await import("./chain-stats-read");
    const stats = await readChainStats();
    expect(stats.pages).toBe(1);
    expect(stats.tips).toBe(1);
    expect(stats.purchases).toBe(1);
    expect(stats.x402).toBeNull();
  });

  it("caches for 15 minutes: a second read inside the TTL makes no new mirror calls", async () => {
    const fetchMock = mirrorStub();
    vi.stubGlobal("fetch", fetchMock);
    const { readChainStats } = await import("./chain-stats-read");
    await readChainStats();
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    await readChainStats();
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("fresh:true bypasses the cache: a fresh read makes new mirror calls", async () => {
    const fetchMock = mirrorStub();
    vi.stubGlobal("fetch", fetchMock);
    const { readChainStats } = await import("./chain-stats-read");
    await readChainStats();
    const callsAfterFirst = fetchMock.mock.calls.length;
    await readChainStats({ fresh: true });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it("fails soft on a transport error: all lanes null, never a throw", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network down"))));
    const { readChainStats } = await import("./chain-stats-read");
    const stats = await readChainStats();
    expect(stats).toEqual({ pages: null, tips: null, purchases: null, x402: null });
  });

  it("fails soft on mirror HTTP errors (non-2xx): all lanes null, never a throw", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("bad", { status: 503 }))));
    const { readChainStats } = await import("./chain-stats-read");
    const stats = await readChainStats();
    expect(stats).toEqual({ pages: null, tips: null, purchases: null, x402: null });
  });
});
