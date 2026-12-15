/**
 * Crawler store tests — mocked fetch, no network.
 *
 * Verifies the Upstash REST command sequence recordCrawlerHit sends:
 * INCR + conditional PEXPIRE per counter, first-seen set-if-absent,
 * last-seen overwrite, and the best-effort path index (written only when
 * the path is new). Also verifies fail-open behavior: no env vars means
 * no fetch calls at all, and a store error never rejects.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CRAWLER_GATE_LIMIT_PER_IP_PER_DAY,
  CRAWLER_PATHS_INDEX_CAP,
} from "./crawlers";
import { __resetCrawlerPathIndexCache, hashClientIp, recordCrawlerHit, upstashEnv } from "./crawlers-store";
import { CRAWLER_PATHS_INDEX_KEY } from "./crawlers";

type Call = { url: string; body: unknown };

function installFetch(handler: (args: unknown[]) => unknown): Call[] {
  const calls: Call[] = [];
  const mock = vi.fn(async (url: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, body });
    const result = handler(Array.isArray(body) ? body : []);
    return {
      ok: true,
      json: async () => ({ result }),
    } as Response;
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

beforeEach(() => {
    __resetCrawlerPathIndexCache();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("upstashEnv", () => {
  it("returns null when either var is missing", () => {
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    expect(upstashEnv()).toBeNull();
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    expect(upstashEnv()).toBeNull();
  });

  it("trims and strips trailing slashes", () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io///");
    expect(upstashEnv()).toEqual({
      url: "https://example.upstash.io",
      token: "test-token",
    });
  });
});

describe("recordCrawlerHit", () => {
  it("writes counters, first/last seen, and a new path index entry", async () => {
    const calls = installFetch((args) => {
      if (args[0] === "INCR") return 1;
      if (args[0] === "GET") return null;
      if (args[0] === "SET" && args.includes("NX")) return "OK";
      return "OK";
    });

    await recordCrawlerHit({ bot: "GPTBot", path: "/llms.txt" }, "2026-10-21");

    const bodies = calls.map((c) => c.body as unknown[]);
    expect(bodies).toContainEqual(["INCR", "crawler:v1:day:2026-10-21:bot:GPTBot"]);
    expect(bodies).toContainEqual([
      "PEXPIRE",
      "crawler:v1:day:2026-10-21:bot:GPTBot",
      30 * 24 * 3600 * 1000,
    ]);
    expect(bodies).toContainEqual([
      "INCR",
      "crawler:v1:day:2026-10-21:path:%2Fllms.txt",
    ]);
    expect(bodies).toContainEqual([
      "SET",
      "crawler:v1:bot:GPTBot:first",
      "2026-10-21",
      "PX",
      365 * 24 * 3600 * 1000,
      "NX",
    ]);
    expect(bodies).toContainEqual([
      "SET",
      "crawler:v1:bot:GPTBot:last",
      "2026-10-21",
      "PX",
      365 * 24 * 3600 * 1000,
    ]);
    const indexSet = bodies.find(
      (b) => b[0] === "SET" && b[1] === CRAWLER_PATHS_INDEX_KEY,
    ) as unknown[];
    expect(JSON.parse(indexSet[2] as string)).toEqual(["/llms.txt"]);
  });

  it("skips PEXPIRE when the counter already existed, and skips the index write when the path is known", async () => {
    const calls = installFetch((args) => {
      if (args[0] === "INCR") return 5;
      if (args[0] === "GET") return JSON.stringify(["/llms.txt"]);
      return "OK";
    });

    await recordCrawlerHit({ bot: "GPTBot", path: "/llms.txt" }, "2026-10-21");

    const bodies = calls.map((c) => c.body as unknown[]);
    expect(bodies.filter((b) => b[0] === "PEXPIRE")).toEqual([]);
    expect(
      bodies.filter((b) => b[0] === "SET" && b[1] === CRAWLER_PATHS_INDEX_KEY),
    ).toEqual([]);
  });

  it("makes no fetch calls when Upstash is not configured", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const calls = installFetch(() => 1);
    await recordCrawlerHit({ bot: "GPTBot", path: "/" }, "2026-10-21");
    expect(calls).toEqual([]);
  });

  it("never rejects, even when the store is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("boom");
      }),
    );
    await expect(
      recordCrawlerHit({ bot: "GPTBot", path: "/" }, "2026-10-21"),
    ).resolves.toBeUndefined();
  });

  it("hashes the client IP (never the raw IP) for the gate key", async () => {
    const hash = await hashClientIp("203.0.113.7");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("203.0.113.7");
    expect(await hashClientIp("203.0.113.7")).toBe(hash);
    expect(await hashClientIp("198.51.100.42")).not.toBe(hash);
  });

  it("gates one IP at N recorded hits/day and drops the rest", async () => {
    const counts = new Map<string, number>();
    const calls = installFetch((args) => {
      if (args[0] === "INCR") {
        const key = String(args[1]);
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      }
      if (args[0] === "GET") return null;
      return "OK";
    });

    for (let i = 0; i < CRAWLER_GATE_LIMIT_PER_IP_PER_DAY + 1; i++) {
      await recordCrawlerHit(
        { bot: "GPTBot", path: "/llms.txt" },
        "2026-10-21",
        "203.0.113.7",
      );
    }

    const bodies = calls.map((c) => c.body as unknown[]);
    // Exactly N bot-counter writes: the (N+1)th hit is dropped at the gate.
    expect(
      bodies.filter(
        (b) => b[0] === "INCR" && b[1] === "crawler:v1:day:2026-10-21:bot:GPTBot",
      ),
    ).toHaveLength(CRAWLER_GATE_LIMIT_PER_IP_PER_DAY);
    // A different IP gets its own fresh gate budget.
    await recordCrawlerHit(
      { bot: "GPTBot", path: "/llms.txt" },
      "2026-10-21",
      "198.51.100.42",
    );
    const bodies2 = calls.map((c) => c.body as unknown[]);
    expect(
      bodies2.filter(
        (b) => b[0] === "INCR" && b[1] === "crawler:v1:day:2026-10-21:bot:GPTBot",
      ),
    ).toHaveLength(CRAWLER_GATE_LIMIT_PER_IP_PER_DAY + 1);
  });

  it("fails open past the gate when the gate check itself errors", async () => {
    const calls = installFetch((args) => {
      if (args[0] === "INCR" && String(args[1]).includes(":gate:")) {
        throw new Error("gate down");
      }
      if (args[0] === "INCR") return 1;
      if (args[0] === "GET") return null;
      return "OK";
    });

    await recordCrawlerHit(
      { bot: "GPTBot", path: "/llms.txt" },
      "2026-10-21",
      "203.0.113.7",
    );

    const bodies = calls.map((c) => c.body as unknown[]);
    expect(bodies).toContainEqual([
      "INCR",
      "crawler:v1:day:2026-10-21:bot:GPTBot",
    ]);
  });

  it("does not mint a path-day counter once the path index is full", async () => {
    const fullIndex = JSON.stringify(
      Array.from({ length: CRAWLER_PATHS_INDEX_CAP }, (_, i) => `/page-${i}`),
    );
    const calls = installFetch((args) => {
      if (args[0] === "INCR") return 1;
      if (args[0] === "GET") return fullIndex;
      return "OK";
    });

    await recordCrawlerHit(
      { bot: "GPTBot", path: "/brand-new-path" },
      "2026-10-21",
    );

    const bodies = calls.map((c) => c.body as unknown[]);
    // Bot counter + first/last-seen still recorded; no new path key.
    expect(bodies).toContainEqual([
      "INCR",
      "crawler:v1:day:2026-10-21:bot:GPTBot",
    ]);
    expect(
      bodies.filter(
        (b) =>
          b[0] === "INCR" &&
          String(b[1]).includes(":path:%2Fbrand-new-path"),
      ),
    ).toEqual([]);
    expect(
      bodies.filter((b) => b[0] === "SET" && b[1] === CRAWLER_PATHS_INDEX_KEY),
    ).toEqual([]);
  });
});
