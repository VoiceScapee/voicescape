/**
 * Tests for mcp-usage-stats: anonymous aggregate counters.
 * Fake in-memory KvStore — no network, no real store.
 */
import { describe, it, expect } from "vitest";
import type { KvStore } from "./store";
import {
  recordMcpToolCall,
  getMcpUsageStats,
  getMcpToolCounts,
  KNOWN_MCP_TOOLS,
} from "./mcp-usage-stats";

function fakeStore() {
  const map = new Map<string, string>();
  const ttls = new Map<string, number>();
  const store: KvStore = {
    async get(k: string) { return map.get(k) ?? null; },
    async mget(keys: string[]) { return keys.map((k) => map.get(k) ?? null); },
    async set(k: string, v: string, ttlMs: number) { map.set(k, v); ttls.set(k, ttlMs); },
    async del(k: string) { map.delete(k); },
    async incr(k: string, ttlMs: number) {
      const n = (parseInt(map.get(k) ?? "0", 10) || 0) + 1;
      map.set(k, String(n));
      if (!ttls.has(k)) ttls.set(k, ttlMs);
      return n;
    },
    async setNx(k: string, v: string, ttlMs: number) {
      if (map.has(k)) return false;
      map.set(k, v); ttls.set(k, ttlMs);
      return true;
    },
    async clearPrefix(prefix: string) {
      for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k);
    },
  };
  return { store, map, ttls };
}

const DAY = new Date().toISOString().slice(0, 10);

describe("mcp-usage-stats", () => {
  it("counts total, per-tool, and per-day on each call", async () => {
    const { store, map, ttls } = fakeStore();
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("treasury_stats", { store });

    expect(map.get("mcp:stats:calls:total")).toBe("3");
    expect(map.get("mcp:stats:calls:tool:verify_tip")).toBe("2");
    expect(map.get("mcp:stats:calls:tool:treasury_stats")).toBe("1");
    expect(map.get(`mcp:stats:calls:day:${DAY}`)).toBe("3");
    // 30-day TTL on every key.
    expect(ttls.get("mcp:stats:calls:total")).toBe(30 * 24 * 3_600_000);
  });

  it("reads back aggregates with zeros for missing keys", async () => {
    const { store } = fakeStore();
    await recordMcpToolCall("lookup_blockpage", { store });
    const s = await getMcpUsageStats({ store });
    expect(s.total).toBe(1);
    expect(s.byDay[DAY]).toBe(1);

    const counts = await getMcpToolCounts(["lookup_blockpage", "verify_tip"], { store });
    expect(counts).toEqual({ lookup_blockpage: 1, verify_tip: 0 });
  });

  it("sanitizes tool names and never throws on store failure", async () => {
    const { store, map } = fakeStore();
    await recordMcpToolCall("weird;name\x00", { store });
    expect(map.get("mcp:stats:calls:tool:weirdname")).toBe("1");

    const broken: KvStore = {
      ...store,
      incr: async () => { throw new Error("kv down"); },
      get: async () => { throw new Error("kv down"); },
      // Reads prefer mget when the store offers it, so a down store
      // must fail there too — otherwise the stats would read fine.
      mget: async () => { throw new Error("kv down"); },
    };
    await recordMcpToolCall("verify_tip", { store: broken }); // no throw
    const s = await getMcpUsageStats({ store: broken });
    expect(s.total).toBe(0);
    expect(await getMcpToolCounts(["x"], { store: broken })).toEqual({ x: 0 });
  });

  // NOTE: 30s timeout — importing mcp-tool-registry takes ~15s in this
  // environment (pre-existing on master, verified 2026-10-09; not branch-caused).
  // The 5s default flakes here. Assertion itself is untouched.
  it("KNOWN_MCP_TOOLS matches the tools the registry actually registers", async () => {
    const { registerTools } = await import("./mcp-tool-registry");
    const names: string[] = [];
    const stub = {
      registerTool: (name: string) => {
        names.push(name);
      },
      registerResource: () => {},
    };
    registerTools(stub as never);
    expect([...names].sort()).toEqual([...KNOWN_MCP_TOOLS].sort());
  }, 30000);

  // Dec 10 2026 quickstart fix: the discovery set must be a subset of
  // the registry — no more hardcoded drift between what tools/list
  // advertises and what tools/call serves. The 13 discoverable tools
  // are the entry set; the full registry is 78 callable by name.
  it("DISCOVERABLE_TOOLS is a 13-tool subset of the registered tools", async () => {
    const [{ registerTools }, { DISCOVERABLE_TOOLS }] = await Promise.all([
      import("./mcp-tool-registry"),
      import("./mcp-discoverable-tools"),
    ]);
    const names: string[] = [];
    const stub = {
      registerTool: (name: string) => {
        names.push(name);
      },
      registerResource: () => {},
    };
    registerTools(stub as never);
    const registered = new Set(names);
    expect(DISCOVERABLE_TOOLS.size).toBe(13);
    expect(names.length).toBe(78);
    for (const tool of DISCOVERABLE_TOOLS) {
      expect(registered.has(tool)).toBe(true);
    }
  }, 30000);

  it("getMcpUsageStats reports per-tool counts for tools with calls", async () => {
    const { store } = fakeStore();
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("lookup_blockpage", { store });
    const s = await getMcpUsageStats({ store });
    expect(s.byTool).toEqual({ verify_tip: 2, lookup_blockpage: 1 });
  });

  it("total is the sum of the per-day counters, not the standalone total key", async () => {
    // The standalone total counter's TTL is set once at creation, so it
    // spans a different 30 days than the day keys — a stale total of 100
    // next to day keys summing to 3 must report 3, never 100.
    const { store, map } = fakeStore();
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("lookup_blockpage", { store });
    map.set("mcp:stats:calls:total", "100");
    const s = await getMcpUsageStats({ store });
    expect(s.total).toBe(3);
    expect(s.total).toBe(Object.values(s.byDay).reduce((a, b) => a + b, 0));
  });

  it("recordMcpToolCall writes a per-tool-per-day key for today", async () => {
    const { store, map } = fakeStore();
    await recordMcpToolCall("verify_tip", { store });
    await recordMcpToolCall("verify_tip", { store });
    expect(map.get(`mcp:stats:calls:tool-day:verify_tip:${DAY}`)).toBe("2");
    // Legacy keys are still written alongside.
    expect(map.get("mcp:stats:calls:tool:verify_tip")).toBe("2");
    expect(map.get(`mcp:stats:calls:day:${DAY}`)).toBe("2");
  });

  it("byTool sums the last 30 days of per-tool-per-day keys, ignoring the legacy per-tool key", async () => {
    // Simulates a tool whose first call was 30+ days ago: its legacy
    // aggregate key holds 500 calls from a window that no longer matches
    // the last 30 days, while only 4 of them fall in-window.
    const { store, map } = fakeStore();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10);
    map.set("mcp:stats:calls:tool:verify_tip", "500");
    map.set(`mcp:stats:calls:tool-day:verify_tip:${DAY}`, "3");
    map.set(`mcp:stats:calls:tool-day:verify_tip:${yesterday}`, "1");
    map.set(`mcp:stats:calls:tool-day:verify_tip:${old}`, "496");
    map.set(`mcp:stats:calls:day:${DAY}`, "3");
    map.set(`mcp:stats:calls:day:${yesterday}`, "1");
    const s = await getMcpUsageStats({ store });
    expect(s.byTool).toEqual({ verify_tip: 4 });
    expect(s.total).toBe(4);
    expect(s.total).toBe(Object.values(s.byTool).reduce((a, b) => a + b, 0));
    expect(s.total).toBe(Object.values(s.byDay).reduce((a, b) => a + b, 0));
  });

  it("byTool reads only tool-day keys, so pre-fix history is not recovered", async () => {
    // A tool with ONLY a legacy aggregate key (no tool-day keys yet)
    // reports 0 in byTool. Honest limitation: the tool-day keys start
    // at deploy, so byTool undercounts until 30 days of them accumulate.
    const { store, map } = fakeStore();
    map.set("mcp:stats:calls:tool:verify_tip", "500");
    map.set(`mcp:stats:calls:day:${DAY}`, "2");
    const s = await getMcpUsageStats({ store });
    expect(s.byTool).toEqual({});
    expect(s.total).toBe(2);
  });

  it("getMcpToolCounts uses the same 30-day window as byTool", async () => {
    const { store, map } = fakeStore();
    map.set("mcp:stats:calls:tool:verify_tip", "500");
    map.set(`mcp:stats:calls:tool-day:verify_tip:${DAY}`, "3");
    const counts = await getMcpToolCounts(["verify_tip", "lookup_blockpage"], { store });
    expect(counts).toEqual({ verify_tip: 3, lookup_blockpage: 0 });
  });

  it("falls back to one get() per key when the store has no mget", async () => {
    const { store, map } = fakeStore();
    await recordMcpToolCall("verify_tip", { store });
    const noMget: KvStore = { ...store, mget: undefined };
    const s = await getMcpUsageStats({ store: noMget });
    expect(s.byTool).toEqual({ verify_tip: 1 });
    expect(s.total).toBe(1);
    expect(map.get(`mcp:stats:calls:tool-day:verify_tip:${DAY}`)).toBe("1");
  });
});
