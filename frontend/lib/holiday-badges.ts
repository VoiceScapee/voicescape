/**
 * Holiday badges — renderer-owned marks for blockpage owners.
 *
 * The badge is a verified fact displayed, not an issued token. It says
 * "this page existed during Christmas 2026", proven by its on-chain
 * registration transaction, with a receipt the visitor can check. It is
 * computed by the dapp from registry data — no user action, no gas, no
 * keys, no token, no points, no value. If the proof cannot be produced,
 * the badge does not render. Never the reverse.
 *
 * Rule A (Brandon, Dec 6 2026): a page earns a holiday badge iff it was
 * registered on or before the holiday window's end — it existed at any
 * moment during the holiday. Early pages accumulate every later holiday;
 * the shelf is a visible tenure record.
 *
 * One clarification of the plan (holiday-badges-deep-dive-2026-12-06):
 * the plan's rule, read literally, would award FUTURE holidays at once
 * — a December 2026 deploy would immediately show Christmas 2027,
 * Halloween 2027, and so on, badges for holidays that have not happened.
 * So the badge also requires the holiday window to have OPENED
 * (`now >= windowStart`). The badge appears when the season starts
 * (Christmas 2026 appears Dec 20, automatically, no deploy), and it
 * never claims a holiday that has not begun. The start is therefore a
 * gate on the present, not just a label.
 *
 * The registration proof comes from the mirror node (see
 * lib/server/holiday-registration-index.ts): the first successful
 * registerPage call for a username, its consensus timestamp. The
 * Registry contract stores no timestamp, and names are permanent with
 * no re-registration, so the first registerPage tx IS the registration.
 *
 * Pure module — no I/O, no Next, no chain — so it unit-tests in
 * milliseconds, same shape as lib/voice-intent.ts.
 */

export type HolidayId =
  | "new-years"
  | "valentines"
  | "st-patricks"
  | "easter"
  | "independence"
  | "halloween"
  | "thanksgiving"
  | "christmas";

export interface HolidayYearWindow {
  /** Window start (label + the "season has begun" gate), ISO UTC. */
  windowStart: string;
  /** Window end (eligibility): registeredAt <= windowEnd earns the badge. ISO UTC. */
  windowEnd: string;
}

export interface HolidayDef {
  id: HolidayId;
  name: string;
  /**
   * Per-year windows. Movable holidays (Easter, Thanksgiving) are FIXED
   * per-year dates in this table — no runtime computus, no Easter
   * algorithm in the dapp. Adding a year is a config entry, not a
   * redesign.
   */
  years: Record<number, HolidayYearWindow>;
  /**
   * Pill accent colour (text + border). Never the verified green
   * (#10b981) — the two marks must never be confused at a glance.
   */
  color: string;
  /** Pill fill (translucent). */
  soft: string;
}

export interface HolidayBadge {
  holidayId: HolidayId;
  name: string;
  year: number;
  color: string;
  soft: string;
  /** Human label, e.g. "Christmas 2026". */
  label: string;
  /** The page's registration timestamp (mirror consensus seconds). */
  registeredAt: string;
}

/**
 * The holiday table. All times UTC (consensus timestamps are UTC).
 * Window ends are the eligibility gates; window starts are the
 * "season has begun" gates (see the header note).
 */
export const HOLIDAY_TABLE: HolidayDef[] = [
  {
    id: "new-years",
    name: "New Year's",
    years: {
      2026: { windowStart: "2025-12-31T00:00:00Z", windowEnd: "2026-01-01T23:59:59Z" },
      2027: { windowStart: "2026-12-31T00:00:00Z", windowEnd: "2027-01-01T23:59:59Z" },
    },
    color: "#a78bfa",
    soft: "rgba(167, 139, 250, 0.14)",
  },
  {
    id: "valentines",
    name: "Valentine's",
    years: {
      2026: { windowStart: "2026-02-12T00:00:00Z", windowEnd: "2026-02-14T23:59:59Z" },
      2027: { windowStart: "2027-02-12T00:00:00Z", windowEnd: "2027-02-14T23:59:59Z" },
    },
    color: "#f472b6",
    soft: "rgba(244, 114, 182, 0.14)",
  },
  {
    id: "st-patricks",
    name: "St. Patrick's",
    years: {
      2026: { windowStart: "2026-03-15T00:00:00Z", windowEnd: "2026-03-17T23:59:59Z" },
      2027: { windowStart: "2027-03-15T00:00:00Z", windowEnd: "2027-03-17T23:59:59Z" },
    },
    color: "#22c55e",
    soft: "rgba(34, 197, 94, 0.14)",
  },
  {
    id: "easter",
    name: "Easter",
    years: {
      // Easter Sunday 2026 = Apr 5; 2027 = Mar 28 (verified with `date -d`).
      2026: { windowStart: "2026-04-03T00:00:00Z", windowEnd: "2026-04-05T23:59:59Z" },
      2027: { windowStart: "2027-03-26T00:00:00Z", windowEnd: "2027-03-28T23:59:59Z" },
    },
    color: "#c084fc",
    soft: "rgba(192, 132, 252, 0.14)",
  },
  {
    id: "independence",
    name: "Independence Day",
    years: {
      2026: { windowStart: "2026-07-02T00:00:00Z", windowEnd: "2026-07-04T23:59:59Z" },
      2027: { windowStart: "2027-07-02T00:00:00Z", windowEnd: "2027-07-04T23:59:59Z" },
    },
    color: "#60a5fa",
    soft: "rgba(96, 165, 250, 0.14)",
  },
  {
    id: "halloween",
    name: "Halloween",
    years: {
      2026: { windowStart: "2026-10-25T00:00:00Z", windowEnd: "2026-10-31T23:59:59Z" },
      2027: { windowStart: "2027-10-25T00:00:00Z", windowEnd: "2027-10-31T23:59:59Z" },
    },
    color: "#fb923c",
    soft: "rgba(251, 146, 60, 0.14)",
  },
  {
    id: "thanksgiving",
    name: "Thanksgiving",
    years: {
      // 4th Thursday of November: 2026 = Nov 26, 2027 = Nov 25.
      // Window runs Wed–Sun of that week.
      2026: { windowStart: "2026-11-25T00:00:00Z", windowEnd: "2026-11-29T23:59:59Z" },
      2027: { windowStart: "2027-11-24T00:00:00Z", windowEnd: "2027-11-28T23:59:59Z" },
    },
    color: "#d97706",
    soft: "rgba(217, 119, 6, 0.14)",
  },
  {
    id: "christmas",
    name: "Christmas",
    years: {
      2026: { windowStart: "2026-12-20T00:00:00Z", windowEnd: "2026-12-26T23:59:59Z" },
      2027: { windowStart: "2027-12-20T00:00:00Z", windowEnd: "2027-12-26T23:59:59Z" },
    },
    color: "#eab308",
    soft: "rgba(234, 179, 8, 0.14)",
  },
];

/**
 * Parse a mirror-node registration timestamp into epoch milliseconds.
 * Accepts the mirror's consensus-timestamp string ("1789350068.813732104",
 * seconds with fractional nanoseconds) or an ISO date. Returns null
 * when the value is missing or unparseable — the badge must hide, never
 * guess.
 */
export function parseRegisteredAt(registeredAt: string | null | undefined): number | null {
  if (!registeredAt || typeof registeredAt !== "string") return null;
  const trimmed = registeredAt.trim();
  if (!trimmed) return null;
  // Mirror consensus timestamp: seconds, optionally fractional.
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * The holidays a page earned, newest first.
 *
 * Rule A + the season-open gate: a badge is earned iff
 * `registeredAt <= windowEnd` (the page existed during the holiday)
 * AND `now >= windowStart` (the holiday has begun — see the header
 * note on why the start gates the present). `nowMs` defaults to the
 * current time; tests pass it explicitly so the computation stays
 * deterministic.
 *
 * Null / unparseable registration → no badges, never a guess.
 */
export function holidaysFor(
  registeredAt: string | null | undefined,
  nowMs: number = Date.now(),
): HolidayBadge[] {
  const registeredMs = parseRegisteredAt(registeredAt);
  if (registeredMs === null) return [];
  const earned: { badge: HolidayBadge; endMs: number }[] = [];
  for (const def of HOLIDAY_TABLE) {
    for (const [yearStr, window] of Object.entries(def.years)) {
      const year = Number(yearStr);
      const startMs = Date.parse(window.windowStart);
      const endMs = Date.parse(window.windowEnd);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      if (registeredMs <= endMs && nowMs >= startMs) {
        earned.push({
          badge: {
            holidayId: def.id,
            name: def.name,
            year,
            color: def.color,
            soft: def.soft,
            label: `${def.name} ${year}`,
            registeredAt: String(registeredAt),
          },
          endMs,
        });
      }
    }
  }
  // Newest first (by window end).
  earned.sort((a, b) => b.endMs - a.endMs);
  return earned.map((e) => e.badge);
}

/** Mainnet Registry contract id — the registration proof lives in its history. */
export const REGISTRY_CONTRACT_ID = "0.0.10854058";

/**
 * The "verify yourself" receipt for a registration.
 *
 * Preferred: the canonical HashScan transaction URL for the registerPage
 * call (`hashscan.io/mainnet/transaction/<tx-id>` — the same format the
 * codebase uses everywhere, e.g. lib/prepared-tx.ts `hashscanTxUrl`).
 * The transaction id is derived at index-build time from the mirror
 * node (see lib/server/holiday-registration-index.ts).
 *
 * Fallback: the mirror-node contract-results URL for the exact record
 * (verified live Dec 6 2026: `?timestamp=<record ts>` returns exactly
 * the one registration record). Used when the tx id could not be
 * derived — a raw-JSON receipt beats a dead HashScan link.
 *
 * Why not the HashScan EVM-hash URL: `hashscan.io/mainnet/transaction/
 * 0x<hash>` 404s (verified live Dec 6 2026, for a real registerPage
 * hash and for a known-good tip tx — and identically for HashScan's own
 * home page through this VM's egress, so the curl check cannot
 * distinguish a good link from a dead one; the tx-id format is the
 * codebase's proven shape instead).
 *
 * Returns null when the registration timestamp is missing — a badge
 * without a receipt is a claim, and claims do not ship.
 */
export function registrationReceiptUrl(
  registeredAt: string | null | undefined,
  txId: string | null | undefined,
  registryId: string = REGISTRY_CONTRACT_ID,
): { url: string; kind: "hashscan" | "mirror" } | null {
  const registeredMs = parseRegisteredAt(registeredAt);
  if (registeredMs === null) return null;
  const cleanTxId = typeof txId === "string" ? txId.trim() : "";
  const dashed = toHashscanTxPath(cleanTxId);
  if (dashed) {
    return { url: `https://hashscan.io/mainnet/transaction/${dashed}`, kind: "hashscan" };
  }
  const ts = String(registeredAt).trim();
  return {
    url:
      `https://mainnet.mirrornode.hedera.com/api/v1/contracts/${registryId}` +
      `/results?timestamp=${encodeURIComponent(ts)}`,
    kind: "mirror",
  };
}

/**
 * Normalize a mirror transaction id to the HashScan path form
 * ("0.0.N-seconds-nanos"). Mirror ids arrive dash-form already
 * ("0.0.10857765-1789350062-919733807"); the "@" form
 * ("0.0.10857765@1789350062.919733807") converts the same way.
 * Returns null when the id is not a well-formed Hedera tx id — a
 * malformed HashScan link must never ship.
 */
function toHashscanTxPath(txId: string): string | null {
  if (!txId) return null;
  let dashed: string;
  if (txId.includes("@")) {
    const [account, rest] = txId.split("@");
    const [seconds, nanos] = (rest ?? "").split(".");
    if (!account || !seconds || !nanos) return null;
    dashed = `${account}-${seconds}-${nanos}`;
  } else {
    dashed = txId;
  }
  return /^0\.0\.\d+-\d+-\d+$/.test(dashed) ? dashed : null;
}

/** Short human date for a registration timestamp, e.g. "Sep 11, 2026". Pure. */
export function formatRegisteredDate(registeredAt: string | null | undefined): string | null {
  const ms = parseRegisteredAt(registeredAt);
  if (ms === null) return null;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
