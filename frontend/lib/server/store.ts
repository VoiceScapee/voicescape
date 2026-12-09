/**
 * Voicescape — shared key/value store for cross-instance state.
 *
 * The quotas, replay registries, nonce claims, and IP rate limits must be
 * correct across server restarts AND across N server instances. This module
 * provides one minimal atomic surface both backends implement:
 *
 *   - incr(key, ttlMs)      → atomic INCR; sets TTL when the key is created
 *   - setNx(key, val, ttlMs) → atomic claim-or-reject (SET … NX PX)
 *   - set(key, val, ttlMs)  → overwrite with TTL
 *   - get(key)              → value or null
 *   - mget(keys)            → batch read (optional; callers fall back to get)
 *   - del(key)              → release a claim
 *   - clearPrefix(prefix)   → test/dev helper (SCAN+DEL on Redis)
 *
 * Backends (checked in this order):
 *   - Valkey (self-hosted, Redis protocol): when VALKEY_URL (or REDIS_URL)
 *     is set. Valkey is the open-source Redis fork (BSD-3-Clause). Connect
 *     via `ioredis`. This is the Hedera-first / $0 self-hosted path — run
 *     Valkey in a single container next to the app (e.g. Coolify one-click).
 *   - Upstash Redis (REST): when UPSTASH_REDIS_REST_URL and
 *     UPSTASH_REDIS_REST_TOKEN are both set. Plain HTTPS fetch, no extra
 *     dependency. Upstash free tier (verified 2026-09-10): 500K commands /
 *     month, 256 MB, no credit card required.
 *   - In-memory: when none of the above vars are set. Zero setup, correct
 *     on a single instance; a restart wipes state and a second instance
 *     does not share it. One loud boot warning says so.
 *
 * Economics note: store transport errors THROW (fail closed). A quota that
 * cannot be checked must not silently become unlimited — the route answers
 * 503 instead. The in-memory fallback is only chosen when the operator
 * explicitly left the vars unset (single-instance / dev mode).
 */

export interface KvStore {
  /** Atomic increment. Sets `ttlMs` expiry when the key is created. Returns the new count. */
  incr(key: string, ttlMs: number): Promise<number>;
  /** Atomic claim-or-reject: true when this caller created the key. TTL applies from creation. */
  setNx(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** Overwrite with TTL. */
  set(key: string, value: string, ttlMs: number): Promise<void>;
  /** Value, or null when missing/expired. */
  get(key: string): Promise<string | null>;
  /**
   * Batch read: values in key order, null for missing/expired. Optional —
   * callers fall back to one get() per key when a backend omits it, so
   * older hand-rolled fakes keep working. All shipped backends implement it.
   */
  mget?(keys: string[]): Promise<(string | null)[]>;
  /** Delete. */
  del(key: string): Promise<void>;
  /** Delete every key starting with `prefix` (tests/dev). */
  clearPrefix(prefix: string): Promise<void>;
}

function assertTtl(ttlMs: number, what: string): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new Error(`[store] ${what}: ttlMs must be a positive integer, got ${ttlMs}`);
  }
}

/* ------------------------------------------------------------------ */
/* In-memory backend (single instance / dev)                           */
/* ------------------------------------------------------------------ */

interface MemEntry {
  value: string;
  count: number;
  expiresAtMs: number;
}

class MemoryKvStore implements KvStore {
  private readonly entries = new Map<string, MemEntry>();

  private read(key: string, nowMs: number): MemEntry | null {
    const e = this.entries.get(key);
    if (!e) return null;
    if (e.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      return null;
    }
    return e;
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    assertTtl(ttlMs, "incr");
    const nowMs = Date.now();
    const e = this.read(key, nowMs);
    if (!e) {
      this.entries.set(key, { value: "1", count: 1, expiresAtMs: nowMs + ttlMs });
      return 1;
    }
    e.count += 1;
    e.value = String(e.count);
    return e.count;
  }

  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    assertTtl(ttlMs, "setNx");
    const nowMs = Date.now();
    if (this.read(key, nowMs)) return false;
    this.entries.set(key, { value, count: 1, expiresAtMs: nowMs + ttlMs });
    return true;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    assertTtl(ttlMs, "set");
    const nowMs = Date.now();
    const prev = this.read(key, nowMs);
    this.entries.set(key, { value, count: prev ? prev.count : 1, expiresAtMs: nowMs + ttlMs });
  }

  async get(key: string): Promise<string | null> {
    const e = this.read(key, Date.now());
    return e ? e.value : null;
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    const nowMs = Date.now();
    return keys.map((k) => {
      const e = this.read(k, nowMs);
      return e ? e.value : null;
    });
  }

  async del(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async clearPrefix(prefix: string): Promise<void> {
    for (const k of this.entries.keys()) {
      if (k.startsWith(prefix)) this.entries.delete(k);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Upstash Redis backend (REST, zero dependencies)                      */
/* ------------------------------------------------------------------ */

class UpstashKvStore implements KvStore {
  private readonly restUrl: string;
  private readonly token: string;

  constructor(restUrl: string, token: string) {
    this.restUrl = restUrl.replace(/\/+$/, "");
    this.token = token;
  }

  private async cmd<T = unknown>(...args: (string | number)[]): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.restUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(args),
      });
    } catch (e) {
      throw new Error(
        `[store] Upstash request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      throw new Error(`[store] Upstash request failed with HTTP ${res.status}`);
    }
    let json: { result?: T; error?: string };
    try {
      json = (await res.json()) as { result?: T; error?: string };
    } catch {
      throw new Error("[store] Upstash returned a non-JSON response");
    }
    if (json.error) throw new Error(`[store] Upstash error: ${json.error}`);
    return json.result as T;
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    assertTtl(ttlMs, "incr");
    const count = await this.cmd<number>("INCR", key);
    // Only the creator sets the TTL (INCR is atomic, so exactly one caller
    // sees 1). The TTL can race a crash, but every key we incr carries a
    // time-window in its name (UTC day / window epoch), so a TTL-less key
    // is simply never read again — it cannot leak into the next window.
    if (count === 1) {
      await this.cmd("PEXPIRE", key, ttlMs);
    }
    return count;
  }

  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    assertTtl(ttlMs, "setNx");
    const result = await this.cmd<string | null>("SET", key, value, "PX", ttlMs, "NX");
    return result === "OK";
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    assertTtl(ttlMs, "set");
    await this.cmd("SET", key, value, "PX", ttlMs);
  }

  async get(key: string): Promise<string | null> {
    return this.cmd<string | null>("GET", key);
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    return this.cmd<(string | null)[]>("MGET", ...keys);
  }

  async del(key: string): Promise<void> {
    await this.cmd("DEL", key);
  }

  async clearPrefix(prefix: string): Promise<void> {
    let cursor = "0";
    do {
      const [next, keys] = await this.cmd<[string, string[]]>(
        "SCAN",
        cursor,
        "MATCH",
        `${prefix}*`,
        "COUNT",
        100,
      );
      cursor = next;
      if (keys.length > 0) {
        await this.cmd("DEL", ...keys);
      }
    } while (cursor !== "0");
  }
}

/* ------------------------------------------------------------------ */
/* Valkey backend (self-hosted, open source, Redis protocol)           */
/* ------------------------------------------------------------------ */

import { Redis } from "ioredis";

class ValkeyKvStore implements KvStore {
  private readonly redis: Redis;

  constructor(url: string) {
    this.redis = new Redis(url, {
      // Don't open a socket at construction — connect on first command so
      // a misconfigured VALKEY_URL fails closed on first use, not at import.
      lazyConnect: true,
      // Fail fast: commands reject after a few retries instead of hanging.
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });
    // ioredis rethrows connection errors as uncaught exceptions when there
    // is no 'error' listener. Keep one so failures surface as command
    // rejections (fail closed) instead of crashing the process.
    this.redis.on("error", (e: unknown) => {
      console.error(
        `[store] Valkey connection error: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
  }

  private async run<T>(fn: (r: Redis) => Promise<T>, what: string): Promise<T> {
    try {
      return await fn(this.redis);
    } catch (e) {
      throw new Error(
        `[store] Valkey ${what} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    assertTtl(ttlMs, "incr");
    return this.run(async (r) => {
      const count = await r.incr(key);
      // Same "creator sets TTL" pattern as the Upstash backend: INCR is
      // atomic, so exactly one caller sees 1. Every key we incr carries a
      // time-window in its name (UTC day / window epoch), so a TTL-less key
      // is simply never read again.
      if (count === 1) await r.pexpire(key, ttlMs);
      return count;
    }, "incr");
  }

  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    assertTtl(ttlMs, "setNx");
    return this.run(async (r) => {
      const result = await r.set(key, value, "PX", ttlMs, "NX");
      return result === "OK";
    }, "setNx");
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    assertTtl(ttlMs, "set");
    await this.run(async (r) => {
      await r.set(key, value, "PX", ttlMs);
    }, "set");
  }

  async get(key: string): Promise<string | null> {
    return this.run((r) => r.get(key), "get");
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    return this.run((r) => r.mget(...keys), "mget");
  }

  async del(key: string): Promise<void> {
    await this.run(async (r) => {
      await r.del(key);
    }, "del");
  }

  async clearPrefix(prefix: string): Promise<void> {
    await this.run(async (r) => {
      let cursor = "0";
      do {
        const [next, keys] = await r.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
        cursor = next;
        if (keys.length > 0) await r.del(...keys);
      } while (cursor !== "0");
    }, "clearPrefix");
  }
}

/* ------------------------------------------------------------------ */
/* Command counting (Upstash daily budget guard, G16/M9)               */
/* ------------------------------------------------------------------ */

/**
 * Shared daily command counter key. Every KvStore call the app makes is
 * (approximately) one Upstash/Valkey command, so a counting wrapper
 * around the singleton (below) gives the global daily total the budget
 * guard reads — no second tracking system, no new service.
 *
 * Approximation, stated plainly: one wrapper call counts as one
 * command. Upstash `incr` on a fresh key also runs PEXPIRE (+1), and
 * `clearPrefix` runs SCAN+DEL loops (many), so the true provider count
 * runs slightly above this counter. The guard's default budget leaves
 * headroom for that (see lib/server/budget-guard.ts).
 */
export const BUDGET_COMMANDS_KEY_PREFIX = "vs:budget:commands:";
export const BUDGET_COMMANDS_KEY_TTL_MS = 48 * 60 * 60_000; // 48h — covers the UTC day + a grace day
/** Flush the in-process tally to the shared key after this many commands. */
export const BUDGET_FLUSH_EVERY_COMMANDS = 100;

export function budgetCommandsKey(day: string): string {
  return `${BUDGET_COMMANDS_KEY_PREFIX}${day}`;
}

/** UTC day string (YYYY-MM-DD) for the budget key. */
export function budgetDay(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Counts KvStore calls and flushes the tally to the shared daily key
 * every BUDGET_FLUSH_EVERY_COMMANDS commands. One flush is ONE provider
 * command (a single INCR) that stands for 100 counted commands — the
 * guard multiplies the stored value by 100, so the overhead is ~1%
 * and the undercount is bounded (≤99 unflushed commands per instance
 * per process lifetime). The flush writes through the inner store
 * directly, never through this wrapper, so it cannot recurse.
 * A failed flush is swallowed: counting is best-effort, the guard
 * reads whatever landed and sheds on doubt.
 */
class CountingKvStore implements KvStore {
  private readonly inner: KvStore;
  private pending = 0;

  constructor(inner: KvStore) {
    this.inner = inner;
  }

  private note(): void {
    this.pending += 1;
    if (this.pending >= BUDGET_FLUSH_EVERY_COMMANDS) {
      this.pending = 0;
      // Fire-and-forget: a slow/flaky flush must never block the caller.
      void this.inner
        .incr(budgetCommandsKey(budgetDay()), BUDGET_COMMANDS_KEY_TTL_MS)
        .catch(() => {
          /* counting is best-effort — the guard sheds on doubt */
        });
    }
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    this.note();
    return this.inner.incr(key, ttlMs);
  }

  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    this.note();
    return this.inner.setNx(key, value, ttlMs);
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    this.note();
    await this.inner.set(key, value, ttlMs);
  }

  async get(key: string): Promise<string | null> {
    this.note();
    return this.inner.get(key);
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    this.note();
    if (typeof this.inner.mget === "function") return this.inner.mget(keys);
    const out: (string | null)[] = [];
    for (const k of keys) out.push(await this.inner.get(k));
    return out;
  }

  async del(key: string): Promise<void> {
    this.note();
    await this.inner.del(key);
  }

  async clearPrefix(prefix: string): Promise<void> {
    this.note();
    await this.inner.clearPrefix(prefix);
  }
}

/* ------------------------------------------------------------------ */
/* Backend selection (singleton)                                       */
/* ------------------------------------------------------------------ */

let singleton: KvStore | null = null;
let announced = false;

/** Which backend the singleton resolved to (tests/dev introspection). */
export function storeBackendKind(): "valkey" | "upstash" | "memory" {
  if (valkeyUrl()) return "valkey";
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  return url && token ? "upstash" : "memory";
}

/** VALKEY_URL wins; REDIS_URL is accepted as a generic alias. */
function valkeyUrl(): string {
  return (process.env.VALKEY_URL ?? process.env.REDIS_URL ?? "").trim();
}

/**
 * Process-wide shared store. Valkey when VALKEY_URL (or REDIS_URL) is set,
 * Upstash when both REST vars are set, otherwise in-memory with a single
 * loud boot warning.
 */
export function getKvStore(): KvStore {
  if (!singleton) {
    const vurl = valkeyUrl();
    const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").trim();
    const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
    let backend: KvStore;
    if (vurl) {
      backend = new ValkeyKvStore(vurl);
    } else if (url && token) {
      backend = new UpstashKvStore(url, token);
    } else {
      if ((url || token) && !announced) {
        console.warn(
          "[store] WARNING: only one of UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN is set — " +
            "falling back to the in-memory store. Set both for shared quota state.",
        );
      }
      backend = new MemoryKvStore();
    }
    // The budget guard (G16/M9) counts provider commands through this
    // wrapper — one flush command per 100 counted calls. The wrapper
    // delegates everything, so quota/replay behavior is unchanged.
    singleton = new CountingKvStore(backend);
    if (!announced) {
      announced = true;
      if (backend instanceof MemoryKvStore) {
        console.warn(
          "[store] WARNING: using the in-memory quota/replay store — quotas and replay protection " +
            "reset on restart and are NOT shared across instances. Set VALKEY_URL (self-hosted " +
            "Valkey, open source) or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (free " +
            "tier, no credit card) before multi-instance deployment.",
        );
      } else if (backend instanceof ValkeyKvStore) {
        console.info("[store] shared quota/replay store: self-hosted Valkey (open source).");
      } else {
        console.info("[store] shared quota/replay store: Upstash Redis (REST).");
      }
    }
  }
  return singleton;
}

/** Test/dev helper: build a store directly. */
export function createMemoryKvStore(): KvStore {
  return new MemoryKvStore();
}

/** Test/dev helper: build a Valkey-backed store directly (needs a server). */
export function createValkeyKvStore(url: string): KvStore {
  return new ValkeyKvStore(url);
}

/** Test helper: reset the singleton so env changes take effect. */
export function resetKvStoreSingleton(): void {
  singleton = null;
  announced = false;
}
