import { describe, expect, it } from "vitest";
import { getKvStore } from "./store";
import {
  DIRECTORY_CACHE_KEY,
  parseCachedDirectory,
  readCachedDirectory,
} from "./directory-cache";

/**
 * The directory cache is read by two surfaces (GET /api/agents/directory
 * and the server-rendered /agents page) — one parser, validated the same
 * way, so a corrupt or stale entry can never become a wrong directory.
 */
describe("parseCachedDirectory", () => {
  const dir = {
    v: 1,
    network: "hedera-mainnet",
    registry: "0.0.10854058",
    updatedAt: "2026-12-02T00:00:00.000Z",
    count: 1,
    agents: [{ username: "danny" }],
    honesty: { reputation: "", listing: "", services: "", trust: "" },
  };

  it("accepts a well-formed v2 entry", () => {
    const parsed = parseCachedDirectory(
      JSON.stringify({ v: 2, storedAt: 1000, dir }),
    );
    expect(parsed?.dir.count).toBe(1);
    expect(parsed?.storedAt).toBe(1000);
  });

  it("rejects a null, empty, or unparseable value", () => {
    expect(parseCachedDirectory(null)).toBeNull();
    expect(parseCachedDirectory("")).toBeNull();
    expect(parseCachedDirectory("{not json")).toBeNull();
  });

  it("rejects the wrong version or a missing dir/agents", () => {
    expect(
      parseCachedDirectory(JSON.stringify({ v: 1, storedAt: 1000, dir })),
    ).toBeNull();
    expect(
      parseCachedDirectory(JSON.stringify({ v: 2, storedAt: 1000 })),
    ).toBeNull();
    expect(
      parseCachedDirectory(
        JSON.stringify({ v: 2, storedAt: 1000, dir: { ...dir, agents: "x" } }),
      ),
    ).toBeNull();
  });
});

describe("readCachedDirectory", () => {
  it("returns the stored build, and null when the stored value is corrupt", async () => {
    const store = getKvStore();
    const dir = {
      v: 1,
      network: "hedera-mainnet",
      registry: "0.0.10854058",
      updatedAt: "2026-12-02T00:00:00.000Z",
      count: 0,
      agents: [],
      honesty: { reputation: "", listing: "", services: "", trust: "" },
    };
    await store.set(
      DIRECTORY_CACHE_KEY,
      JSON.stringify({ v: 2, storedAt: Date.now(), dir }),
      60_000,
    );
    expect((await readCachedDirectory())?.dir.count).toBe(0);

    await store.set(DIRECTORY_CACHE_KEY, "{corrupt", 60_000);
    expect(await readCachedDirectory()).toBeNull();
  });
});
