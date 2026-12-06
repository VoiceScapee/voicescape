/**
 * Holiday-registration index — username → { registeredAt, txId }.
 *
 * The holiday badges are computed from a page's on-chain registration
 * timestamp, so the blockpage render needs that timestamp without
 * paying a mirror-node scan per request. This index is the answer:
 *
 * - ONE KV key (`holiday-registrations:v1`) holds the whole map — the
 *   blockpage server path reads one key per render, never a scan.
 * - It is built from the directory's own `scanRegisteredUsernames`
 *   replay (ALL registrations, not just agents — a human page earns
 *   badges exactly like an agent page) and refreshed on the directory
 *   schedule: the directory route refreshes it fire-and-forget after
 *   every fresh build (see app/api/agents/directory/route.ts).
 * - Each entry also carries the registerPage transaction id, derived
 *   from the mirror node (`/transactions?timestamp=<record ts>` —
 *   the record timestamp IS the tx consensus timestamp). The tx id
 *   is what the receipt link points at on HashScan. A lookup that
 *   fails leaves txId null — the receipt then falls back to the
 *   mirror-node record URL (see lib/holiday-badges.ts) — and a
 *   refresh that fails leaves the previous index in place. Badges
 *   degrade; the render never does.
 *
 * Fail-open everywhere: no entry for a username means "no proof",
 * and the renderer shows no badges — never a guess, never an error.
 */
import { getActiveChain } from "../chains";
import {
  contractIdString,
  scanRegisteredUsernames,
} from "./agents-directory";
import { getKvStore } from "./store";

export const HOLIDAY_REGISTRATION_INDEX_KEY = "holiday-registrations:v1";

/** The index lives 24 h in KV; the directory rebuild refreshes it sooner. */
const INDEX_TTL_MS = 24 * 60 * 60 * 1000;
/** In-process read cache so a render burst does not re-read KV per page. */
const MEMORY_CACHE_TTL_MS = 10 * 60 * 1000;
/** One mirror read per registration while deriving tx ids. */
const TX_LOOKUP_TIMEOUT_MS = 5_000;
const TX_LOOKUP_CONCURRENCY = 8;

export interface HolidayRegistration {
  /** Mirror consensus timestamp of the registerPage call (e.g. "1789350068.813732104"). */
  registeredAt: string;
  /** "0.0.N-seconds-nanos", or null when the lookup failed (mirror-URL receipt fallback). */
  txId: string | null;
}

export type HolidayRegistrationMap = Record<string, HolidayRegistration>;

function mirrorBaseForChain(): string | null {
  const key = getActiveChain().key;
  if (key === "hedera-mainnet") return "https://mainnet.mirrornode.hedera.com";
  // EVM chains: no free contract-call feed with calldata — say so honestly.
  return null;
}

let cachedMap: HolidayRegistrationMap | null = null;
let cachedAt = 0;

/** Test helper: drop the in-process cache so the next read hits KV. */
export function clearHolidayRegistrationCache(): void {
  cachedMap = null;
  cachedAt = 0;
}

/**
 * Validate a stored index blob. Anything malformed is dropped entry by
 * entry — a corrupt row must never take the whole index (or the render)
 * down with it.
 */
export function parseRegistrationIndex(raw: string): HolidayRegistrationMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const map: HolidayRegistrationMap = {};
  for (const [username, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!username || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as { registeredAt?: unknown; txId?: unknown };
    if (typeof entry.registeredAt !== "string" || entry.registeredAt === "") continue;
    map[username] = {
      registeredAt: entry.registeredAt,
      txId: typeof entry.txId === "string" && entry.txId !== "" ? entry.txId : null,
    };
  }
  return map;
}

/**
 * One read per render (in-process cached for 10 min). Returns null when
 * the index has no record for this username — "no proof", never a guess.
 */
export async function getHolidayRegistration(
  username: string,
): Promise<HolidayRegistration | null> {
  const now = Date.now();
  if (!cachedMap || now - cachedAt > MEMORY_CACHE_TTL_MS) {
    try {
      const raw = await getKvStore().get(HOLIDAY_REGISTRATION_INDEX_KEY);
      cachedMap = raw ? parseRegistrationIndex(raw) : {};
      cachedAt = now;
    } catch {
      return null;
    }
  }
  return cachedMap[username] ?? null;
}

/**
 * Build the map from scan rows + derived tx ids. Rows without a
 * timestamp carry no proof and are left out entirely.
 */
export function buildRegistrationMap(
  rows: { username: string; registeredAt: string | null }[],
  txIds: Map<string, string | null>,
): HolidayRegistrationMap {
  const map: HolidayRegistrationMap = {};
  for (const row of rows) {
    if (!row.username || !row.registeredAt) continue;
    map[row.username] = {
      registeredAt: row.registeredAt,
      txId: txIds.get(row.username) ?? null,
    };
  }
  return map;
}

/**
 * Derive a registration's transaction id from the mirror node. The
 * record timestamp IS the tx consensus timestamp, so the timestamp
 * query returns exactly that one transaction — the entity_id guard
 * proves it is a Registry call before the id is trusted.
 */
export async function deriveRegistrationTxId(
  mirrorBase: string,
  contractId: string,
  registeredAt: string,
): Promise<string | null> {
  try {
    const url =
      `${mirrorBase}/api/v1/transactions?timestamp=${encodeURIComponent(registeredAt)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(TX_LOOKUP_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      transactions?: { transaction_id?: string; entity_id?: string; result?: string }[];
    };
    const tx = (data.transactions ?? []).find(
      (t) => t.entity_id === contractId && t.result === "SUCCESS",
    );
    return tx?.transaction_id ?? null;
  } catch {
    return null;
  }
}

/**
 * Rebuild the index from the live scan and store it in KV. When `rows`
 * is given (the directory build's own scan) no second scan is paid;
 * otherwise the scan runs here. Fire-and-forget from the directory
 * route — a failure returns null and leaves the previous index in
 * place; badges degrade, the directory build never does.
 */
export async function refreshHolidayRegistrationIndex(
  registryAddress: string,
  rows?: { username: string; registeredAt: string | null }[],
): Promise<HolidayRegistrationMap | null> {
  const mirrorBase = mirrorBaseForChain();
  if (!mirrorBase) return null;
  const contractId = contractIdString(registryAddress);
  let scanned = rows;
  if (!scanned) {
    try {
      scanned = await scanRegisteredUsernames(registryAddress);
    } catch {
      return null;
    }
  }
  // Derive tx ids in bounded parallel batches — one extra mirror read
  // per registration, all independent. A failed lookup leaves txId
  // null (mirror-URL receipt fallback); it never blocks the index.
  const txIds = new Map<string, string | null>();
  for (let i = 0; i < scanned.length; i += TX_LOOKUP_CONCURRENCY) {
    const batch = scanned.slice(i, i + TX_LOOKUP_CONCURRENCY);
    const found = await Promise.all(
      batch.map(async (row) => {
        if (!row.registeredAt) return [row.username, null] as const;
        return [
          row.username,
          await deriveRegistrationTxId(mirrorBase, contractId, row.registeredAt),
        ] as const;
      }),
    );
    for (const [username, txId] of found) txIds.set(username, txId);
  }
  const map = buildRegistrationMap(scanned, txIds);
  try {
    await getKvStore().set(HOLIDAY_REGISTRATION_INDEX_KEY, JSON.stringify(map), INDEX_TTL_MS);
    cachedMap = map;
    cachedAt = Date.now();
  } catch {
    return null;
  }
  return map;
}
