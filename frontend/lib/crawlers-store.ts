/**
 * Crawler tracker store — fetch-only Upstash REST client.
 *
 * EDGE-SAFE BY DESIGN. This file deliberately does NOT import
 * lib/server/store.ts: that module imports ioredis at top level, which
 * cannot run in the Edge runtime where middleware executes. Instead this
 * file speaks the same Upstash REST protocol directly (INCR + conditional
 * PEXPIRE, SET with PX/NX, GET, pipeline) with plain fetch — the same
 * command semantics as UpstashKvStore, minus the Node dependency.
 *
 * Production uses Upstash (see .env.production.example: only the Upstash
 * REST vars are documented there; VALKEY_URL is the self-hosted
 * alternative, not the production path). If neither Upstash var is set,
 * every function here becomes a silent no-op — the tracker fails open
 * and the visitor's response is never affected.
 *
 * AUDIT H5 (2026-12-03) — write-amplifier guards in recordCrawlerHit:
 *   (a) per-IP daily gate: at most CRAWLER_GATE_LIMIT_PER_IP_PER_DAY
 *       recorded hits per IP per UTC day (keyed by SHA-256 of the IP,
 *       never the raw IP); further hits are dropped before any counter
 *       write. A gate-check failure fails open (the later writes fail
 *       the same way when the store is down).
 *   (c) path-key bound: a path-day counter is only created for a path
 *       admitted to the global path index (capped at
 *       CRAWLER_PATHS_INDEX_CAP distinct paths). Once the index is full,
 *       no new path-day keys are minted — at most 1000 distinct paths,
 *       so at most 1000 new path-day keys per day and at most
 *       1000 x 30 days live at once given the 30-day TTL. The bot
 *       counter and first/last-seen are still recorded for capped paths.
 *
 * KNOWN REMAINING GAP (H5 routing half): these writes still go direct
 * Upstash REST, NOT through getKvStore()/Valkey. getKvStore() is not
 * safely callable from middleware/Edge: lib/server/store.ts imports
 * ioredis at top level, which cannot run in the Edge runtime. Routing
 * through the shared store needs an edge-safe (fetch-only) KvStore
 * backend or moving the tracker out of middleware — not done here.
 *
 * KNOWN LIMIT: if production ever sets VALKEY_URL *without* Upstash
 * vars, middleware writes stop (no REST endpoint to write to) while the
 * stats route falls back to the Valkey-backed store and reads empty.
 * That split shows up immediately as flat-zero 6-hour snapshots — the
 * deploy checklist must confirm Upstash vars are set and VALKEY_URL is
 * unset. If both are ever set, the stats route reads Upstash first (see
 * the stats route), so writes and reads stay on the same backend.
 */

import {
  CRAWLER_COUNTER_TTL_MS,
  CRAWLER_GATE_LIMIT_PER_IP_PER_DAY,
  CRAWLER_GATE_TTL_MS,
  CRAWLER_META_TTL_MS,
  CRAWLER_PATHS_INDEX_CAP,
  CRAWLER_PATHS_INDEX_KEY,
  botDayKey,
  botFirstKey,
  botLastKey,
  crawlerGateKey,
  pathDayKey,
  sanitizePath,
  type CrawlerSignal,
} from "./crawlers";

export interface UpstashEnv {
  url: string;
  token: string;
}

export function upstashEnv(): UpstashEnv | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  return url && token ? { url, token } : null;
}

async function upstashCmd<T>(env: UpstashEnv, ...args: (string | number)[]): Promise<T> {
  const res = await fetch(env.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    throw new Error(`[crawlers] Upstash request failed with HTTP ${res.status}`);
  }
  const json = (await res.json()) as { result?: T; error?: string };
  if (json.error) throw new Error(`[crawlers] Upstash error: ${json.error}`);
  return json.result as T;
}

async function upstashGet(env: UpstashEnv, key: string): Promise<string | null> {
  return upstashCmd<string | null>(env, "GET", key);
}

/**
 * Pipeline GET for many keys, chunked. Returns a map of key -> value
 * (null when missing). Falls back to sequential GETs if the pipeline
 * endpoint errors — slower, still correct.
 */
export async function upstashGetMany(
  env: UpstashEnv,
  keys: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (keys.length === 0) return out;
  const CHUNK = 500;
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    try {
      const res = await fetch(`${env.url}/pipeline`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ commands: chunk.map((k) => ["GET", k]) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as { result?: string | null }[];
      chunk.forEach((k, idx) => out.set(k, rows[idx]?.result ?? null));
    } catch {
      for (const k of chunk) {
        try {
          out.set(k, await upstashGet(env, k));
        } catch {
          out.set(k, null);
        }
      }
    }
  }
  return out;
}

/**
 * SHA-256 of a client IP for the per-IP gate key. The raw IP is never
 * stored — only this hash, in a key that expires after one day. Uses
 * Web Crypto (available in the Edge runtime and Node 18+); falls back
 * to a non-cryptographic FNV-1a hash only when subtle crypto is
 * unavailable, so the gate still functions (a fallback hash is still
 * not the raw IP).
 */
export async function hashClientIp(ip: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest(
      "SHA-256",
      new TextEncoder().encode(ip),
    );
    return [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  let h = 0x811c9dc5;
  for (const ch of ip) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return `fnv1a-${(h >>> 0).toString(16)}`;
}

/**
 * Record one AI-system signal. Fail-open: any error (missing env, store
 * down, malformed data) is swallowed by the caller — and also here, so
 * a rejected promise can never surface into a visitor's response.
 *
 * Writes per admitted signal: per-IP gate counter (1 INCR, + PEXPIRE on
 * first sighting that day), bot counter, path counter (PEXPIRE only on
 * first sighting, mirroring UpstashKvStore.incr), first-seen
 * (set-if-absent), last-seen (overwrite), and the global path index
 * (best-effort: two concurrent first-sights of one path may race,
 * counters stay correct).
 *
 * @param clientIp — best-effort client IP from the request headers
 * (middleware only). When supplied, the per-IP daily gate applies and
 * the hit is dropped once the IP exceeds
 * CRAWLER_GATE_LIMIT_PER_IP_PER_DAY recorded hits that day. When
 * omitted, the gate is skipped (e.g. non-middleware callers).
 */
let pathIndexCache: { raw: string | null; at: number } | null = null;
/** Test hook: drop the in-instance path-index cache. */
export function __resetCrawlerPathIndexCache(): void { pathIndexCache = null; }

export async function recordCrawlerHit(
  signal: CrawlerSignal,
  day: string,
  clientIp?: string,
): Promise<void> {
  const env = upstashEnv();
  if (!env) return;
  const path = sanitizePath(signal.path);
  try {
    // (a) Per-IP daily gate — one Upstash INCR before any counter write.
    // A gate failure fails open: the store is down, so the counter writes
    // below fail the same way and the hit is lost either way.
    if (clientIp) {
      try {
        const gateKey = crawlerGateKey(day, await hashClientIp(clientIp));
        const gateCount = await upstashCmd<number>(env, "INCR", gateKey);
        if (gateCount === 1) {
          await upstashCmd(env, "PEXPIRE", gateKey, CRAWLER_GATE_TTL_MS);
        }
        if (gateCount > CRAWLER_GATE_LIMIT_PER_IP_PER_DAY) return;
      } catch {
        // Fail open — fall through to the counter writes.
      }
    }
    // (c) Read the path index FIRST: a path-day counter is only created
    // for a path admitted to the (capped) index, which bounds distinct
    // path-day keys. Paths already in the index are always admitted.
    // Stay-up Dec15: path index cached in-instance 10min (was 1 GET/hit).
    const nowMs = Date.now();
    const raw = pathIndexCache && nowMs - pathIndexCache.at < 600_000
      ? pathIndexCache.raw
      : await upstashGet(env, CRAWLER_PATHS_INDEX_KEY);
    pathIndexCache = { raw, at: nowMs };
    let paths: string[] = [];
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        paths = parsed.filter((p): p is string => typeof p === "string");
      }
    } catch {
      paths = [];
    }
    const pathKnown = paths.includes(path);
    const pathAdmitted = pathKnown || paths.length < CRAWLER_PATHS_INDEX_CAP;
    const botKey = botDayKey(day, signal.bot);
    const botCount = await upstashCmd<number>(env, "INCR", botKey);
    if (botCount === 1) {
      await upstashCmd(env, "PEXPIRE", botKey, CRAWLER_COUNTER_TTL_MS);
    }
    if (pathAdmitted) {
      const pKey = pathDayKey(day, path);
      const pathCount = await upstashCmd<number>(env, "INCR", pKey);
      if (pathCount === 1) {
        await upstashCmd(env, "PEXPIRE", pKey, CRAWLER_COUNTER_TTL_MS);
      }
    }
    // Stay-up Dec15: first/last-seen are day strings — only the first
    // hit of the day changes them (was 2 SETs on every hit).
    if (botCount === 1) {
      await upstashCmd(env, "SET", botFirstKey(signal.bot), day, "PX", CRAWLER_META_TTL_MS, "NX");
      await upstashCmd(env, "SET", botLastKey(signal.bot), day, "PX", CRAWLER_META_TTL_MS);
    }
    if (!pathKnown && pathAdmitted) {
      paths.push(path);
      if (paths.length > CRAWLER_PATHS_INDEX_CAP) {
        paths = paths.slice(-CRAWLER_PATHS_INDEX_CAP);
      }
      pathIndexCache = null;
      await upstashCmd(
        env,
        "SET",
        CRAWLER_PATHS_INDEX_KEY,
        JSON.stringify(paths),
        "PX",
        CRAWLER_META_TTL_MS,
      );
    }
  } catch {
    // Fail-open: a store failure must never break, delay, or alter the
    // visitor's response. The hit is simply lost; counters stay correct.
  }
}
