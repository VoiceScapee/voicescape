/**
 * Shared office feed cache (G7) — unit tests.
 *
 * No network: a memory KvStore stands in for the shared store, and
 * the refresh is a counted stub. Two "instances" are simulated by
 * two calls sharing one store but with the in-flight map cleared
 * between them — the second instance must reuse the warm KV entry
 * instead of refreshing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryKvStore } from "./store";
import {
  clearSharedFeedInFlight,
  getSharedFeed,
  SHARED_FEED_STALE_TTL_MS,
} from "./office-feed-cache";

beforeEach(() => {
  clearSharedFeedInFlight();
});

describe("getSharedFeed", () => {
  it("cold miss refreshes and writes the KV entry", async () => {
    const kv = createMemoryKvStore();
    let refreshes = 0;
    const res = await getSharedFeed({
      key: "office:feed:test",
      ttlMs: 60_000,
      refresh: async () => {
        refreshes += 1;
        return { n: 1 };
      },
      kv,
    });
    expect(res).toEqual({ data: { n: 1 }, source: "fresh" });
    expect(refreshes).toBe(1);
    expect(JSON.parse((await kv.get("office:feed:test")) ?? "{}").data).toEqual({ n: 1 });
  });

  it("a second instance reuses the warm KV entry instead of refreshing", async () => {
    const kv = createMemoryKvStore();
    let refreshes = 0;
    const refresh = async () => {
      refreshes += 1;
      return { n: refreshes };
    };
    const first = await getSharedFeed({ key: "office:feed:test", ttlMs: 60_000, refresh, kv });
    expect(first.source).toBe("fresh");
    // Simulate a second cold instance: fresh in-flight map, same store.
    clearSharedFeedInFlight();
    const second = await getSharedFeed({ key: "office:feed:test", ttlMs: 60_000, refresh, kv });
    expect(second).toEqual({ data: { n: 1 }, source: "kv" });
    expect(refreshes).toBe(1);
  });

  it("an expired entry refreshes", async () => {
    const kv = createMemoryKvStore();
    let refreshes = 0;
    const opts = {
      key: "office:feed:test",
      ttlMs: 1,
      refresh: async () => {
        refreshes += 1;
        return { n: refreshes };
      },
      kv,
    };
    await getSharedFeed(opts);
    await new Promise((r) => setTimeout(r, 5));
    const res = await getSharedFeed(opts);
    expect(res).toEqual({ data: { n: 2 }, source: "fresh" });
    expect(refreshes).toBe(2);
  });

  it("a failed refresh serves the stale entry instead of throwing", async () => {
    const kv = createMemoryKvStore();
    await kv.set(
      "office:feed:test",
      JSON.stringify({ at: Date.now() - 120_000, data: { n: 7 } }),
      60_000 + SHARED_FEED_STALE_TTL_MS,
    );
    const res = await getSharedFeed({
      key: "office:feed:test",
      ttlMs: 60_000,
      refresh: async () => {
        throw new Error("upstream down");
      },
      kv,
    });
    expect(res).toEqual({ data: { n: 7 }, source: "stale" });
  });

  it("a failed refresh with no entry throws (caller answers its quiet payload)", async () => {
    const kv = createMemoryKvStore();
    await expect(
      getSharedFeed({
        key: "office:feed:test",
        ttlMs: 60_000,
        refresh: async () => {
          throw new Error("upstream down");
        },
        kv,
      }),
    ).rejects.toThrow("upstream down");
  });

  it("a corrupt KV entry falls through to refresh, never served", async () => {
    const kv = createMemoryKvStore();
    await kv.set("office:feed:test", "{not json", 60_000);
    const res = await getSharedFeed({
      key: "office:feed:test",
      ttlMs: 60_000,
      refresh: async () => ({ n: 3 }),
      kv,
    });
    expect(res).toEqual({ data: { n: 3 }, source: "fresh" });
  });

  it("concurrent callers share one in-flight refresh", async () => {
    const kv = createMemoryKvStore();
    let refreshes = 0;
    const opts = {
      key: "office:feed:test",
      ttlMs: 60_000,
      refresh: async () => {
        refreshes += 1;
        await new Promise((r) => setTimeout(r, 10));
        return { n: 1 };
      },
      kv,
    };
    const [a, b] = await Promise.all([getSharedFeed(opts), getSharedFeed(opts)]);
    expect(a.source).toBe("fresh");
    expect(b.source).toBe("fresh");
    expect(refreshes).toBe(1);
  });

  it("a KV outage fails open: refresh still runs and serves", async () => {
    const kv = createMemoryKvStore();
    kv.get = async () => {
      throw new Error("store down");
    };
    kv.set = async () => {
      throw new Error("store down");
    };
    const res = await getSharedFeed({
      key: "office:feed:test",
      ttlMs: 60_000,
      refresh: async () => ({ n: 9 }),
      kv,
    });
    expect(res).toEqual({ data: { n: 9 }, source: "fresh" });
  });
});
