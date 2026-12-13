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

export class SnapshotCache<T> {
  private lastGood: { value: T; atMs: number } | null = null;
  private inflight: Promise<T> | null = null;

  constructor(
    private readonly isEmpty: (value: T) => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** Test/seed helper and explicit store of a known-good value. */
  put(value: T): void {
    if (this.isEmpty(value) && this.lastGood && !this.isEmpty(this.lastGood.value)) {
      return; // cache-poison guard
    }
    this.lastGood = { value, atMs: this.now() };
  }

  peek(): SnapshotResult<T> | null {
    if (!this.lastGood) return null;
    return { value: this.lastGood.value, mode: "degraded", snapshotAtMs: this.lastGood.atMs };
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
      if (this.isEmpty(value) && this.lastGood && !this.isEmpty(this.lastGood.value)) {
        return { value: this.lastGood.value, mode: "degraded", snapshotAtMs: this.lastGood.atMs };
      }
      this.lastGood = { value, atMs: this.now() };
      return { value, mode: "normal", snapshotAtMs: this.lastGood.atMs };
    } catch (err) {
      if (this.lastGood) {
        return { value: this.lastGood.value, mode: "degraded", snapshotAtMs: this.lastGood.atMs };
      }
      throw err;
    }
  }
}
