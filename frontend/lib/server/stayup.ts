/**
 * January stay-up core (scope A, Dec 13 2026): degraded modes, honest
 * machine-readable status headers, and a last-good snapshot cache.
 *
 * Rules encoded here (Lab + Gemini polish):
 * - Reads fail open to a stale snapshot; writes fail closed elsewhere.
 * - Cache-poison guard: an empty/error refresh never overwrites a
 *   non-empty last-good snapshot.
 * - Single-flight: concurrent refreshes coalesce into one upstream call
 *   (recovery thundering-herd guard).
 * - Degraded state is printed honestly on every surface via headers,
 *   so agents querying MCP/API see the same truth as the web page.
 * Never snapshot session/DM/wallet/payment data — public reads only.
 */
export type SystemMode = "normal" | "degraded" | "fallback";

export function degradedHeaders(
  mode: SystemMode,
  snapshotAtMs?: number,
): Record<string, string> {
  const headers: Record<string, string> = { "X-System-Status": mode };
  if (snapshotAtMs !== undefined) {
    headers["X-Snapshot-Timestamp"] = new Date(snapshotAtMs).toISOString();
  }
  if (mode !== "normal") {
    headers["Cache-Control"] = "public, max-age=0, stale-if-error=300";
  }
  return headers;
}

export interface SnapshotResult<T> {
  value: T;
  mode: SystemMode;
  snapshotAtMs: number;
}

export interface SnapshotCacheOptions<T> {
  /** Max age served degraded; older = expired, never served. Default 24h. */
  maxAgeMs?: number;
  /** Bundled baseline snapshot (prewarm seed) with its capture time. */
  seed?: { value: T; atMs: number };
}

export const SNAPSHOT_DEFAULT_MAX_AGE_MS = 24 * 60 * 60_000;

export class SnapshotCache<T> {
  private lastGood: { value: T; atMs: number } | null = null;
  private inflight: Promise<T> | null = null;
  private readonly maxAgeMs: number;

  constructor(
    private readonly isEmpty: (value: T) => boolean,
    private readonly now: () => number = Date.now,
    opts: SnapshotCacheOptions<T> = {},
  ) {
    this.maxAgeMs = opts.maxAgeMs ?? SNAPSHOT_DEFAULT_MAX_AGE_MS;
    if (opts.seed && !isEmpty(opts.seed.value)) this.lastGood = { ...opts.seed };
  }

  private fresh(): { value: T; atMs: number } | null {
    if (!this.lastGood) return null;
    if (this.now() - this.lastGood.atMs > this.maxAgeMs) return null; // expired: honest 503 beats ancient data
    return this.lastGood;
  }

  /** True once a within-max-age snapshot exists (writes stay closed until then). */
  ready(): boolean { return this.fresh() !== null; }

  /** Prewarm on boot/deploy: refresh once, swallow failure, report readiness. */
  async prewarm(load: () => Promise<T>): Promise<boolean> {
    try { await this.refresh(load); } catch { /* cold + down: fallback stays honest */ }
    return this.ready();
  }

  /** Test/seed helper and explicit store of a known-good value. */
  put(value: T): void {
    if (this.isEmpty(value) && this.lastGood && !this.isEmpty(this.lastGood.value)) {
      return; // cache-poison guard
    }
    this.lastGood = { value, atMs: this.now() };
  }

  clear(): void { this.lastGood = null; }

  peek(): SnapshotResult<T> | null {
    const good = this.fresh();
    if (!good) return null;
    return { value: good.value, mode: "degraded", snapshotAtMs: good.atMs };
  }

  /**
   * Refresh via `load`, coalescing concurrent callers. On failure (or an
   * empty result that would poison a non-empty snapshot) serve last-good
   * as degraded; rethrow only when nothing good was ever captured.
   */
  async refresh(load: () => Promise<T>): Promise<SnapshotResult<T>> {
    if (!this.inflight) {
      this.inflight = load().finally(() => {
        this.inflight = null;
      });
    }
    try {
      const value = await this.inflight;
      const good = this.fresh();
      if (this.isEmpty(value) && good && !this.isEmpty(good.value)) {
        return { value: good.value, mode: "degraded", snapshotAtMs: good.atMs };
      }
      this.lastGood = { value, atMs: this.now() };
      return { value, mode: "normal", snapshotAtMs: this.lastGood.atMs };
    } catch (err) {
      const good = this.fresh();
      if (good) {
        return { value: good.value, mode: "degraded", snapshotAtMs: good.atMs };
      }
      throw err;
    }
  }
}
