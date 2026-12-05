/**
 * Voicescape — JSON-pin dedupe for /api/pin.
 *
 * Problem (verified 2026-12-05): every POST /api/pin with a page document
 * consumed one `pin:json` quota unit BEFORE pinning, unconditionally. A
 * retry after a timeout, or a double-click on Publish, re-pinned the
 * byte-identical draft and burned a second unit — even though Pinata's
 * pinJSONToIPFS is content-addressed and returns the SAME CID for the
 * same bytes. The quota burn was pure waste.
 *
 * Fix: key on the SHA-256 of the exact request bytes (there is no draft
 * ID in the pin path — the builder stamps no timestamp at publish, so an
 * unchanged draft re-sends byte-identical JSON). Before spending quota:
 *
 *   1. `get` the dedupe key — a hit returns the cached { cid, provider }
 *      with no quota consumed and no Pinata call.
 *   2. On a miss, atomically claim the key with `setNx` ("inflight",
 *      60 s TTL). A concurrent identical pin loses the claim and polls
 *      the key briefly for the winner's result instead of burning its
 *      own quota unit. If the poll times out it falls through to the
 *      normal path (same as today's behavior for that request).
 *   3. The winner consumes quota, pins, then overwrites the key with
 *      the result (7-day TTL). A cached CID is always the right answer
 *      for identical bytes — content addressing guarantees it — so the
 *      TTL is only a storage bound, not a correctness window.
 *   4. On any failure after the claim (quota 429, pin error) the
 *      placeholder is deleted so a later retry is not stuck polling.
 *
 * Scope: JSON page-doc pins only. Audio pins have no stable client-side
 * content key in this route and are untouched.
 *
 * The cache never bypasses validation: the route looks the key up only
 * AFTER the content filter + schema gate pass, and only validated,
 * successfully pinned content is ever stored.
 */

import { createHash } from "node:crypto";
import { getKvStore, type KvStore } from "./store";

/** Dedupe-key namespace. Test-only clear wipes this prefix. */
export const PIN_DEDUPE_PREFIX = "vs:pin-dedupe:json:";

/** Cached pin results live 7 days. See module doc: the CID for identical
 *  bytes never changes, so this is a storage bound, not a freshness one. */
export const PIN_DEDUPE_TTL_MS = 7 * 24 * 3600 * 1000;

/** An in-flight claim expires quickly so a failed pin never blocks a
 *  retry for longer than a minute (failures also delete the key). */
export const PIN_DEDUPE_INFLIGHT_TTL_MS = 60_000;

/** How long a losing caller waits for the winner's result before falling
 *  through to a normal pin (its own quota unit, same as today). */
export const PIN_DEDUPE_WAIT_MS = 10_000;

/** Poll interval while waiting for the winner's result. */
const PIN_DEDUPE_POLL_MS = 100;

const INFLIGHT = "inflight";

export interface PinDedupeResult {
  cid: string;
  provider: string;
}

/** SHA-256 hex of the exact request bytes — the dedupe identity. */
export function pinDedupeHash(rawBody: string): string {
  return createHash("sha256").update(rawBody, "utf8").digest("hex");
}

export function pinDedupeKey(quotaKey: string, rawBody: string): string {
  return `${PIN_DEDUPE_PREFIX}${quotaKey}:${pinDedupeHash(rawBody)}`;
}

function parseCached(raw: string | null): PinDedupeResult | null {
  if (!raw || raw === INFLIGHT) return null;
  try {
    const v = JSON.parse(raw) as Partial<PinDedupeResult>;
    if (typeof v.cid === "string" && v.cid.length > 0 && typeof v.provider === "string") {
      return { cid: v.cid, provider: v.provider };
    }
  } catch {
    /* corrupt entry — treat as a miss */
  }
  return null;
}

/**
 * Look up a cached pin result. Returns null on a miss, an in-flight
 * claim, or a corrupt entry. Never throws — a cache failure must not
 * break pinning.
 */
export async function lookupPinDedupe(
  kv: KvStore,
  quotaKey: string,
  rawBody: string,
): Promise<PinDedupeResult | null> {
  try {
    return parseCached(await kv.get(pinDedupeKey(quotaKey, rawBody)));
  } catch {
    return null;
  }
}

/**
 * Claim the dedupe key for this caller (atomic: exactly one concurrent
 * caller wins). Returns true when this caller owns the pin.
 */
export async function claimPinDedupe(
  kv: KvStore,
  quotaKey: string,
  rawBody: string,
): Promise<boolean> {
  try {
    return await kv.setNx(pinDedupeKey(quotaKey, rawBody), INFLIGHT, PIN_DEDUPE_INFLIGHT_TTL_MS);
  } catch {
    // Cache unreachable: proceed as the owner (fail OPEN for the claim
    // itself — the quota gate downstream still bounds platform spend).
    return true;
  }
}

/**
 * Wait briefly for another caller that won the claim to publish its
 * result. Returns the result when it lands, null on timeout (caller
 * falls through to a normal pin). Never throws.
 */
export async function waitPinDedupe(
  kv: KvStore,
  quotaKey: string,
  rawBody: string,
  budgetMs: number = PIN_DEDUPE_WAIT_MS,
): Promise<PinDedupeResult | null> {
  const key = pinDedupeKey(quotaKey, rawBody);
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      const hit = parseCached(await kv.get(key));
      if (hit) return hit;
    } catch {
      return null;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, PIN_DEDUPE_POLL_MS));
  }
}

/**
 * Store a successful pin result. Best-effort: never throws, so a cache
 * failure never fails a pin that already succeeded.
 */
export async function storePinDedupe(
  kv: KvStore,
  quotaKey: string,
  rawBody: string,
  result: PinDedupeResult,
): Promise<void> {
  try {
    await kv.set(
      pinDedupeKey(quotaKey, rawBody),
      JSON.stringify({ cid: result.cid, provider: result.provider }),
      PIN_DEDUPE_TTL_MS,
    );
  } catch {
    /* cache write is best-effort */
  }
}

/**
 * Release an in-flight claim after a failure (quota 429, pin error) so
 * a later retry does not poll against a stale placeholder. Never throws.
 */
export async function releasePinDedupe(
  kv: KvStore,
  quotaKey: string,
  rawBody: string,
): Promise<void> {
  try {
    await kv.del(pinDedupeKey(quotaKey, rawBody));
  } catch {
    /* placeholder expires on its own in 60 s */
  }
}

/** Test-only: empty every pin-dedupe entry. */
export async function clearPinDedupe(kv: KvStore = getKvStore()): Promise<void> {
  await kv.clearPrefix(PIN_DEDUPE_PREFIX);
}
