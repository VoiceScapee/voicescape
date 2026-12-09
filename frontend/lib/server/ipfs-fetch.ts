/**
 * Server-side multi-gateway IPFS page-JSON fetch (shared helper).
 *
 * One fetch implementation for every server-side read of page JSON:
 * `lib/server/agents-directory.ts` (directory builder) and
 * `lib/server/publish.js` (`fetchPageJson`) both use this. Do not add a
 * third server-side IPFS fetch — extend this one.
 *
 * Page-JSON cache (directory-build-timeout fix, 2026-11-29): a page's
 * bytes are addressed by CID, and a CID's bytes never change — so a
 * fetched page JSON is cached in KV keyed by CID (`agents:pagejson:<cid>:v2`,
 * 7-day TTL) and every later read of the same CID is a cache hit instead
 * of a multi-gateway fetch. Measured 2026-11-29: a cold directory build
 * paid 9.7–12.9 s PER agent on IPFS (gateways 1–2 fail first, pinata
 * serves slow), which alone nearly consumed the 15 s build budget.
 * The cache removes that leg from every build after the first fetch per
 * CID; a new page CID still pays one slow fetch, then is cached too.
 * A corrupt cache entry falls through to the gateways (and is
 * overwritten), never served. Fail-open: a broken cache read/write
 * never fails the fetch — the gateways are the fallback.
 *
 * CID VERIFICATION (audit M10/G1, Dec 9 2026): fetched bytes are
 * verified against the requested CID (`lib/ipfs-cid.ts` — the bytes are
 * re-derived to the CID, UnixFS single-chunk model, proven live against
 * danny's pinned page) BEFORE they are cached. A gateway serving
 * well-formed wrong JSON is treated as a failed gateway and tried next;
 * it is never cached and never served as that CID's page. Bytes that
 * cannot be verified (unparseable CID, non-sha2-256 hash, a file over
 * one UnixFS chunk, a json()-only body with no raw bytes) are still
 * served — availability — but never cached. Cache key v2 exists because
 * v1 entries were written without verification and must never be read
 * again: bumping the version invalidates every pre-fix entry, so each
 * CID pays exactly one cold fetch after this ships, then caches verified.
 *
 * Gateway strategy — pinata first (audit G2, Dec 9 2026; generalizing
 * the Boardy desk fix, which passed pinata as a per-caller firstGateway
 * for `loadBlockpage` only): try `gateway.pinata.cloud` first, then
 * `NEXT_PUBLIC_IPFS_GATEWAY`, then `cloudflare-ipfs.com`. Measured
 * Dec 9 from this VM: ipfs.io 403s and cloudflare connection-fails on
 * every cold read of our pages, pinata serves in ~5–6 s. The old order
 * (ipfs.io, cloudflare, pinata) paid ~2 s on two dead gateways before
 * reaching the one that serves. `ipfs.io` rate-limits aggressively from
 * shared egress (seen from this VM; Vercel egress is the same class of
 * problem), so a single-gateway read silently fails where the
 * pinata-first read succeeds. That was the directory bug: the old
 * single-gateway fetch returned null on any failure and the directory
 * surfaced `capabilities: []` for agents whose page JSON really does
 * carry capability tags (bacon, 2026-11-29).
 *
 * Per-gateway timeout: 15 s, matching the client path
 * (`IPFS_GATEWAY_TIMEOUT_MS` in `lib/ipfs.ts`). Body cap: 1 MB,
 * matching the pin cap (`DEFAULT_MAX_PAGE_JSON_BYTES` in
 * `lib/server/publish.js` / `MAX_PAGE_JSON_BYTES` in `lib/ipfs.ts`) —
 * the server never pins a page larger than this, so a gateway serving
 * more is bogus or abused.
 *
 * Negative cache (audit G10, Dec 9 2026): when every gateway fails for
 * a CID, the failure is remembered for ~5 minutes
 * (`PAGE_JSON_NEGATIVE_TTL_MS`) and the next request for that CID
 * fails fast with the same error instead of re-paying a multi-gateway
 * fan-out (3 × up-to-15 s) on a CID that just failed everywhere. The
 * marker expires by KV TTL, so a later request retries for real; a
 * positive cache entry always wins over a marker. The marker stores
 * only the failure message — no page bytes, no caller identity.
 *
 * Server-only: this module runs in Node (route handlers, MCP tools).
 * The browser path stays in `lib/ipfs.ts` — do not import this there.
 */

import { getKvStore } from "./store";
import { verifyCidBytes } from "../ipfs-cid";

/** Pinata serves our pages while the other public gateways fail cold
 * reads — it is always tried first (audit G2, Dec 9 2026). */
export const PINATA_GATEWAY = "https://gateway.pinata.cloud/ipfs/";

/** Max page-JSON body we will read from a gateway: 1 MB. */
export const MAX_IPFS_PAGE_JSON_BYTES = 1 * 1024 * 1024;

/** Per-gateway timeout: a stalled gateway must never hang the caller. */
export const IPFS_FETCH_TIMEOUT_MS = 15_000;

/**
 * KV key for a cached page JSON. Keyed by CID only — the bytes for a
 * CID are immutable, so no gateway or caller qualifier is needed.
 * v2: v1 entries were cached WITHOUT CID verification (audit M10/G1)
 * and must never be read again — the version bump invalidates them.
 * Only verified bytes are ever written under v2.
 */
export function pageJsonCacheKey(cid: string): string {
  return `agents:pagejson:${cid}:v2`;
}

/**
 * How long a fetched page JSON is cached (7 days). The content is
 * immutable by CID — a page update publishes under a NEW CID — so a
 * long TTL cannot serve stale page data; it only bounds KV growth.
 */
export const PAGE_JSON_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * KV key for a negative-cache marker on a CID whose page-JSON fetch
 * failed on every gateway. Same `agents:pagejson:` prefix as the
 * positive cache, so the same clearPrefix calls clean both.
 */
export function pageJsonNegativeCacheKey(cid: string): string {
  return `agents:pagejson:${cid}:neg`;
}

/**
 * How long a failed page-JSON fetch stays negatively cached (5
 * minutes, audit G10). Long enough to stop a hot retry loop on a dead
 * CID — a directory build or a repeated page load re-requesting the
 * same CID fails fast instead of re-paying the gateway fan-out — and
 * short enough that a recovered gateway is retried soon. The marker
 * expires by KV TTL; nothing has to delete it.
 */
export const PAGE_JSON_NEGATIVE_TTL_MS = 5 * 60_000;

/** The stored negative-marker shape: when it failed, and why. */
interface PageJsonNegativeMarker {
  at: number;
  error: string;
}

/**
 * Read the failure message a negative marker holds for this CID, or
 * null when there is none. Fail-open: a broken cache read or a corrupt
 * marker falls through to the gateways, never a failure of its own.
 */
async function readNegativeMarker(cid: string): Promise<string | null> {
  let raw: string | null;
  try {
    raw = await getKvStore().get(pageJsonNegativeCacheKey(cid));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const marker = JSON.parse(raw) as Partial<PageJsonNegativeMarker>;
    return typeof marker?.error === "string" && marker.error ? marker.error : null;
  } catch {
    return null;
  }
}

/**
 * Remember a failed fetch for this CID for ~5 minutes. Best-effort: a
 * missed write is not an error — the caller still gets the real
 * failure, and the next request simply retries the gateways.
 */
async function writeNegativeMarker(cid: string, error: string): Promise<void> {
  try {
    await getKvStore().set(
      pageJsonNegativeCacheKey(cid),
      JSON.stringify({ at: Date.now(), error } satisfies PageJsonNegativeMarker),
      PAGE_JSON_NEGATIVE_TTL_MS,
    );
  } catch {
    /* a missed negative-cache write is not an error */
  }
}

/**
 * Gateway URL prefixes (each ending in "/"), in try order. Pinata
 * first — it is the gateway that serves our pages (measured Dec 9:
 * ipfs.io 403s, cloudflare fails, pinata ~5–6 s) — then the configured
 * gateway, then cloudflare. Duplicates are removed so a configured
 * gateway equal to a fallback is tried once.
 */
export function ipfsGateways(): string[] {
  const configured = process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? "https://ipfs.io/ipfs/";
  const list = [PINATA_GATEWAY, configured, "https://cloudflare-ipfs.com/ipfs/"];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const g of list) {
    const gw = g.endsWith("/") ? g : `${g}/`;
    if (seen.has(gw)) continue;
    seen.add(gw);
    out.push(gw);
  }
  return out;
}

export interface IpfsFetchAttempt {
  /** Gateway URL prefix that was tried. */
  gateway: string;
  ok: boolean;
  /** Why this gateway failed (absent on success). */
  error?: string;
}

export interface IpfsFetchResult {
  /** The parsed page JSON. */
  data: unknown;
  /** The gateway that served it. */
  gateway: string;
  /** One entry per gateway tried, in order (for server-log diagnostics). */
  attempts: IpfsFetchAttempt[];
  /**
   * True when the served bytes re-derived to the requested CID before
   * being returned (and, on a gateway fetch, before being cached).
   * False means the bytes were served unverified — an unparseable CID,
   * an unsupported hash, a multi-chunk file, or a json()-only body —
   * and were NOT written to the cache. A cache hit is always verified:
   * only verified bytes are ever cached (v2 keys).
   */
  verified: boolean;
}

export interface FetchPageJsonFromIpfsOptions {
  /** Hard byte cap on the response body. Defaults to 1 MB. */
  maxBytes?: number;
  /** Per-gateway timeout in ms. Defaults to 15 s. */
  timeoutMs?: number;
  /**
   * Full gateway URL prefix (with trailing slash) to try FIRST, ahead of
   * the default list — e.g. a caller-supplied `IPFS_GATEWAY` host.
   * The default gateways are still tried after it.
   */
  firstGateway?: string;
  /**
   * Skip the KV read for this CID and fetch live from the gateways —
   * the `?fresh=1` path (desk, 2026-12-09). A CID's bytes are
   * immutable, so the cache cannot serve stale page data — but a fresh
   * read must not be short-circuited by any entry at all, and a
   * caller that asked for live wants gateway truth, not a hit. The
   * fresh result is still written back, so the cache stays warm with
   * correct data for the next plain read.
   */
  skipCache?: boolean;
}

/**
 * Read a gateway response body with a hard byte cap. Prefers a streaming
 * read so an oversize body is abandoned mid-stream; falls back to
 * `text()` with a post-read length check, then to `json()` for fetch
 * implementations without a body stream (test doubles). Throws when the
 * cap is exceeded.
 *
 * Returns `raw: true` when the text is the gateway's exact bytes (stream
 * or text() path) — those bytes can be CID-verified. The json() fallback
 * returns `raw: false`: the text is a re-serialization of parsed JSON,
 * not the pinned bytes, so it can never verify and must never be cached.
 */
async function readCappedText(
  res: Response,
  cid: string,
  maxBytes: number,
): Promise<{ text: string; raw: boolean }> {
  const declared = res.headers?.get?.("content-length");
  if (declared != null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new Error(`IPFS response too large (${n} bytes; max ${maxBytes}) for ${cid}`);
    }
  }
  const stream = (res as Response & { body?: ReadableStream<Uint8Array> | null }).body;
  if (stream && typeof stream.getReader === "function") {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            throw new Error(`IPFS response too large (over ${maxBytes} bytes) for ${cid}`);
          }
          chunks.push(value);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already closed — ignore */
      }
    }
    const all = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.byteLength;
    }
    return { text: new TextDecoder().decode(all), raw: true };
  }
  if (typeof res.text === "function") {
    const text = await res.text();
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw new Error(`IPFS response too large (over ${maxBytes} bytes) for ${cid}`);
    }
    return { text, raw: true };
  }
  if (typeof (res as Response & { json?: unknown }).json === "function") {
    const data = await (res as unknown as { json: () => Promise<unknown> }).json();
    const text = JSON.stringify(data);
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw new Error(`IPFS response too large (over ${maxBytes} bytes) for ${cid}`);
    }
    return { text, raw: false };
  }
  throw new Error(`IPFS gateway response for ${cid} has no readable body`);
}

/**
 * Fetch and parse page JSON for a CID, trying each gateway in order
 * until one serves valid JSON under the byte cap whose bytes re-derive
 * to the CID (audit M10/G1 — a gateway serving well-formed wrong JSON
 * is skipped like any other failure and never cached). Throws the last
 * gateway's error when every gateway fails — the caller decides whether
 * that is fatal or a per-entry degradation (the directory treats it as
 * a per-entry `page_fetch_failed`, never as an empty directory). The
 * failure is also negatively cached for ~5 minutes (audit G10): a
 * repeat request for the same CID within the window re-throws the same
 * error without touching the gateways; after the window it retries.
 * Only verified bytes are written to the KV cache; unverifiable bytes
 * are served but not cached (see `verified` on the result).
 */
export async function fetchPageJsonFromIpfs(
  cid: string,
  options: FetchPageJsonFromIpfsOptions = {},
): Promise<IpfsFetchResult> {
  const maxBytes = options.maxBytes ?? MAX_IPFS_PAGE_JSON_BYTES;
  const timeoutMs = options.timeoutMs ?? IPFS_FETCH_TIMEOUT_MS;

  // Content-addressed cache first: a CID's bytes never change, so a hit
  // skips the gateway fan-out entirely. A corrupt entry falls through
  // to the gateways (and is overwritten below), never served. A fresh
  // read (skipCache) skips this lookup entirely and goes to the
  // gateways — the caller asked for live, not for a hit. v2 keys
  // hold verified bytes only (see module doc) — a hit is verified.
  if (!options.skipCache) {
    try {
      const cached = await getKvStore().get(pageJsonCacheKey(cid));
      if (cached) {
        const data: unknown = JSON.parse(cached);
        return {
          data,
          gateway: "kv-cache",
          attempts: [{ gateway: "kv-cache", ok: true }],
          verified: true,
        };
      }
    } catch {
      /* a broken cache read falls through to the gateways, not a failure */
    }
  }

  // Negative cache (audit G10): a CID that failed on every gateway
  // recently fails fast with the same error instead of re-paying the
  // gateway fan-out. A positive entry above always wins over a marker.
  const negativeError = await readNegativeMarker(cid);
  if (negativeError) {
    throw new Error(`${negativeError} (negative cache: not retried within 5 minutes of the failed fetch)`);
  }

  const gateways = options.firstGateway
    ? [
        options.firstGateway.endsWith("/") ? options.firstGateway : `${options.firstGateway}/`,
        ...ipfsGateways(),
      ].filter((g, i, arr) => arr.indexOf(g) === i)
    : ipfsGateways();

  const attempts: IpfsFetchAttempt[] = [];
  let lastError: Error | null = null;
  for (const gw of gateways) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${gw}${cid}`, {
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        lastError = new Error(`IPFS fetch failed (HTTP ${res.status}) for ${cid} via ${gw}`);
        attempts.push({ gateway: gw, ok: false, error: lastError.message });
        continue;
      }
      // Bounded read: an oversize body is skipped like any other gateway
      // failure; the next gateway is tried.
      const { text, raw } = await readCappedText(res, cid, maxBytes);
      // An empty body is not a page — skip the gateway like any other
      // failure (a consumed/empty stream must never be served as JSON).
      if (!text.trim()) {
        lastError = new Error(`IPFS gateway returned an empty body for ${cid} via ${gw}`);
        attempts.push({ gateway: gw, ok: false, error: lastError.message });
        continue;
      }
      // Gateway returned HTML (error page) instead of JSON — try next.
      if (text.trimStart().startsWith("<")) {
        lastError = new Error(`IPFS gateway returned HTML for ${cid} via ${gw}`);
        attempts.push({ gateway: gw, ok: false, error: lastError.message });
        continue;
      }
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        lastError = new Error(`IPFS gateway returned invalid JSON for ${cid} via ${gw}`);
        attempts.push({ gateway: gw, ok: false, error: lastError.message });
        continue;
      }
      // CID verification (audit M10/G1): the served bytes must re-derive
      // to the requested CID before they are trusted or cached. A
      // mismatch is a failed gateway — try the next one, never serve or
      // cache these bytes as this CID's page. Unverifiable bytes (no raw
      // body, unparseable CID, unsupported hash, multi-chunk file) are
      // still served for availability but never cached.
      let verified = false;
      if (raw) {
        const check = await verifyCidBytes(cid, new TextEncoder().encode(text));
        if (check.status === "mismatch") {
          lastError = new Error(
            `IPFS gateway served bytes that do not match CID ${cid} via ${gw} (bytes re-derive to ${check.actual})`,
          );
          attempts.push({ gateway: gw, ok: false, error: lastError.message });
          continue;
        }
        verified = check.status === "verified";
      }
      attempts.push({ gateway: gw, ok: true });
      // Best-effort cache write — but ONLY for verified bytes. The next
      // read of this CID skips the gateways. The write happens even when
      // the caller raced away (a timed-out caller still primes the cache
      // for the next build). Unverified bytes are never cached: a
      // well-formed wrong page must not become a 7-day KV entry.
      if (verified) {
        try {
          await getKvStore().set(
            pageJsonCacheKey(cid),
            JSON.stringify(data),
            PAGE_JSON_CACHE_TTL_MS,
          );
        } catch {
          /* a missed cache write is not an error */
        }
      }
      return { data, gateway: gw, attempts, verified };
    } catch (e) {
      lastError =
        e instanceof DOMException && e.name === "AbortError"
          ? new Error(`IPFS gateway timed out after ${timeoutMs / 1000}s for ${cid} via ${gw}`)
          : e instanceof Error
            ? e
            : new Error(String(e));
      attempts.push({ gateway: gw, ok: false, error: lastError.message });
    } finally {
      clearTimeout(timer);
    }
  }
  // Every gateway failed: remember the failure for ~5 minutes (audit
  // G10) so the next request for this CID fails fast instead of
  // re-paying the fan-out, then throw the last gateway's error.
  const failure = lastError ?? new Error(`IPFS fetch failed for ${cid}`);
  await writeNegativeMarker(cid, failure.message);
  throw failure;
}
