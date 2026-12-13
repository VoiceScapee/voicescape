import { describe, expect, it, vi } from "vitest";
import { SnapshotCache, degradedHeaders } from "./stayup";

describe("degradedHeaders", () => {
  it("prints honest status + snapshot time for agents", () => {
    const h = degradedHeaders("degraded", 1_700_000_000_000);
    expect(h["X-System-Status"]).toBe("degraded");
    expect(h["X-Snapshot-Timestamp"]).toBe(new Date(1_700_000_000_000).toISOString());
    expect(h["Cache-Control"]).toContain("stale-if-error");
  });
  it("normal mode carries no stale-if-error", () => {
    expect(degradedHeaders("normal")["Cache-Control"]).toBeUndefined();
  });
});

describe("SnapshotCache", () => {
  const empty = (v: string[]) => v.length === 0;

  it("cache-poison: empty refresh never overwrites last-good", async () => {
    const c = new SnapshotCache<string[]>(empty, () => 1000);
    await c.refresh(async () => ["a"]);
    const r = await c.refresh(async () => []);
    expect(r.value).toEqual(["a"]);
    expect(r.mode).toBe("degraded");
  });

  it("stale-if-error: upstream failure serves last-good degraded", async () => {
    const c = new SnapshotCache<string[]>(empty, () => 1000);
    await c.refresh(async () => ["a"]);
    const r = await c.refresh(async () => {
      throw new Error("503");
    });
    expect(r).toMatchObject({ value: ["a"], mode: "degraded" });
  });

  it("rethrows when nothing good was ever captured", async () => {
    const c = new SnapshotCache<string[]>(empty);
    await expect(
      c.refresh(async () => {
        throw new Error("503");
      }),
    ).rejects.toThrow("503");
  });

  it("single-flight: concurrent refreshes share one upstream call", async () => {
    const c = new SnapshotCache<string[]>(empty);
    const load = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return ["x"];
    });
    const [a, b] = await Promise.all([c.refresh(load), c.refresh(load)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a.value).toEqual(b.value);
  });
});

describe("SnapshotCache max-age/prewarm (Jan chaos)", () => {
  const empty = (v: string[]) => v.length === 0;
  it("expired snapshot is never served degraded", async () => {
    let t = 0;
    const c = new SnapshotCache<string[]>(empty, () => t, { maxAgeMs: 1000 });
    await c.refresh(async () => ["a"]);
    t = 2000;
    expect(c.peek()).toBeNull();
    expect(c.ready()).toBe(false);
    await expect(c.refresh(async () => { throw new Error("503"); })).rejects.toThrow("503");
  });
  it("seed baseline serves degraded within max-age", () => {
    const c = new SnapshotCache<string[]>(empty, () => 500, { maxAgeMs: 1000, seed: { value: ["base"], atMs: 0 } });
    expect(c.peek()?.value).toEqual(["base"]);
    expect(c.ready()).toBe(true);
  });
  it("prewarm swallows failure, reports readiness", async () => {
    const c = new SnapshotCache<string[]>(empty);
    expect(await c.prewarm(async () => { throw new Error("down"); })).toBe(false);
    expect(await c.prewarm(async () => ["x"])).toBe(true);
  });
});
