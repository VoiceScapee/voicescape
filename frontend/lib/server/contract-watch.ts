/**
 * Contract renewal watch — live Hedera mainnet status for the two
 * Voicescape contracts (Registry 0.0.10854058, Tips 0.0.10854060).
 *
 * Reads the official mirror node — GET /api/v1/contracts/{id} for the
 * live expiration_timestamp / auto_renew_account, GET /api/v1/accounts/{id}
 * for the live balance (the contracts endpoint carries no balance), and
 * GET /api/v1/network/exchangerate for the live HBAR price that turns
 * the documented $0.026 / 90-day renewal fee into HBAR. Nothing here is
 * a hardcoded date: the UI reads this payload, so the copy cannot go
 * stale again the way CONTRACT_EXPIRY ("Wed Dec 9, 2026 19:09 UTC") did.
 *
 * Facts (audit-verified Dec 9, 2026 on the mirror node): both contracts
 * expire Dec 9, 2026 19:09 UTC, auto_renew_account null, exactly 1.0 HBAR
 * each, first renewal ever (created Sep 10, 2026), ~0.52 HBAR per 90 days,
 * 30-day grace if auto-renew fails. The monitor re-derives every one of
 * those from live data on each poll — it never asserts them.
 *
 * Fail-soft by design: ANY error returns { live: false } — the embed
 * shows "renewal status unavailable" and keeps the last good state.
 * Never invent an expiry, a balance, or a fee.
 */
import { MIRROR_BASE, REGISTRY_ID, TIPS_ID } from "@/lib/server/chain-stats";

const FETCH_TIMEOUT_MS = 8_000;

/**
 * Hedera docs: a contract auto-renews for $0.026 per 90-day period.
 * (Audit-verified Dec 9, 2026.) The HBAR cost moves with the exchange
 * rate, so it is computed live from /network/exchangerate below.
 */
export const RENEWAL_FEE_USD = 0.026;
export const RENEWAL_PERIOD_SECONDS = 7_776_000; // 90 days

/**
 * Fallback renewal fee in HBAR when the live exchange rate cannot be
 * read (audit-verified Dec 9, 2026: ~0.52 HBAR at the then-current
 * rate). Flagged as "documented-estimate" in the payload, never
 * presented as a live number.
 */
export const DOCUMENTED_RENEWAL_FEE_HBAR = 0.52;

export type ContractRenewalStatus = "ok" | "watch" | "urgent" | "expired" | "unknown";

export interface ContractRenewal {
  id: string;
  name: "Registry" | "Tips";
  /** Live expiration_timestamp from /contracts/{id}, ISO string. */
  expiresAt: string | null;
  /** Same timestamp as unix seconds, for tests and arithmetic. */
  expirationTimestamp: number | null;
  /** "Mar 9, 2027" — pre-formatted server-side so the client renders strings only. */
  expiresDisplay: string | null;
  balanceHbar: number | null;
  autoRenewAccount: string | null;
  autoRenewPeriodSeconds: number | null;
  daysToExpiry: number | null;
  renewalFeeHbar: number | null;
  renewalFeeSource: "live-rate" | "documented-estimate" | null;
  coversRenewal: boolean | null;
  status: ContractRenewalStatus;
}

export interface ContractWatchPayload {
  live: boolean;
  checkedAt: string;
  registry: ContractRenewal;
  tips: ContractRenewal;
  overallStatus: ContractRenewalStatus;
  /** One plain-English sentence a human can read. */
  summary: string;
}

const DAY_MS = 86_400_000;

export function formatRenewalDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatHbar(n: number): string {
  const rounded = Math.round(n * 10_000) / 10_000;
  return String(rounded);
}

function severity(s: ContractRenewalStatus): number {
  switch (s) {
    case "expired":
      return 4;
    case "urgent":
      return 3;
    case "watch":
      return 2;
    case "ok":
      return 1;
    default:
      return 0;
  }
}

export function worstStatus(a: ContractRenewalStatus, b: ContractRenewalStatus): ContractRenewalStatus {
  return severity(a) >= severity(b) ? a : b;
}

/**
 * Overall status for the pair: the worst real status wins, but an
 * unknown contract is never masked by the other's "ok" — a half-known
 * watch is "unknown", not "ok".
 */
export function overallContractStatus(a: ContractRenewalStatus, b: ContractRenewalStatus): ContractRenewalStatus {
  if (a === "expired" || b === "expired") return "expired";
  if (a === "urgent" || b === "urgent") return "urgent";
  if (a === "watch" || b === "watch") return "watch";
  if (a === "unknown" || b === "unknown") return "unknown";
  return "ok";
}

/**
 * Turn the mirror node's current exchange rate into the HBAR cost of
 * one 90-day renewal: $0.026 at the live HBAR price. Returns null when
 * the rate body is unusable, so the caller falls back to the documented
 * estimate instead of inventing a price.
 */
export function renewalFeeHbarFromRate(body: unknown): number | null {
  const rate = (body ?? {}) as {
    current_rate?: { hbar_equivalent?: number; cent_equivalent?: number };
  };
  const hbarEq = rate.current_rate?.hbar_equivalent;
  const centEq = rate.current_rate?.cent_equivalent;
  if (
    typeof hbarEq !== "number" ||
    typeof centEq !== "number" ||
    !Number.isFinite(hbarEq) ||
    !Number.isFinite(centEq) ||
    hbarEq <= 0 ||
    centEq <= 0
  ) {
    return null;
  }
  const usdPerHbar = centEq / 100 / hbarEq;
  const fee = RENEWAL_FEE_USD / usdPerHbar;
  return Number.isFinite(fee) && fee > 0 ? fee : null;
}

export function statusFor(daysToExpiry: number | null, coversRenewal: boolean | null): ContractRenewalStatus {
  if (daysToExpiry == null) return "unknown";
  if (daysToExpiry < 0) return "expired";
  if (coversRenewal === false) return "urgent";
  if (daysToExpiry <= 7) return "urgent";
  if (daysToExpiry <= 30) return "watch";
  return "ok";
}

export function parseContract(
  id: string,
  name: "Registry" | "Tips",
  contractBody: unknown,
  accountBody: unknown,
  renewalFeeHbar: number | null,
  renewalFeeSource: "live-rate" | "documented-estimate" | null,
  nowMs: number,
): ContractRenewal {
  const c = (contractBody ?? {}) as {
    expiration_timestamp?: string | number;
    auto_renew_account?: string | null;
    auto_renew_period?: number;
  };
  const a = (accountBody ?? {}) as { balance?: { balance?: number } };
  const expSeconds =
    typeof c.expiration_timestamp === "string" || typeof c.expiration_timestamp === "number"
      ? Number.parseFloat(String(c.expiration_timestamp))
      : Number.NaN;
  const expirationTimestamp = Number.isFinite(expSeconds) ? expSeconds : null;
  const expiresAt = expirationTimestamp != null ? new Date(expirationTimestamp * 1000).toISOString() : null;
  const balanceTinybar = a.balance?.balance;
  const balanceHbar =
    typeof balanceTinybar === "number" && Number.isFinite(balanceTinybar) ? balanceTinybar / 100_000_000 : null;
  const daysToExpiry = expiresAt != null ? (new Date(expiresAt).getTime() - nowMs) / DAY_MS : null;
  const coversRenewal =
    balanceHbar != null && renewalFeeHbar != null ? balanceHbar >= renewalFeeHbar : null;
  return {
    id,
    name,
    expiresAt,
    expirationTimestamp,
    expiresDisplay: expiresAt != null ? formatRenewalDate(expiresAt) : null,
    balanceHbar,
    autoRenewAccount: typeof c.auto_renew_account === "string" ? c.auto_renew_account : null,
    autoRenewPeriodSeconds: typeof c.auto_renew_period === "number" ? c.auto_renew_period : null,
    daysToExpiry,
    renewalFeeHbar,
    renewalFeeSource,
    coversRenewal,
    status: statusFor(daysToExpiry, coversRenewal),
  };
}

function unknownContract(id: string, name: "Registry" | "Tips"): ContractRenewal {
  return {
    id,
    name,
    expiresAt: null,
    expirationTimestamp: null,
    expiresDisplay: null,
    balanceHbar: null,
    autoRenewAccount: null,
    autoRenewPeriodSeconds: null,
    daysToExpiry: null,
    renewalFeeHbar: null,
    renewalFeeSource: null,
    coversRenewal: null,
    status: "unknown",
  };
}

function contractFragment(c: ContractRenewal): string {
  if (c.status === "unknown" || c.expiresAt == null || c.expiresDisplay == null) {
    return `${c.name} renewal status is unavailable`;
  }
  if (c.status === "expired") return `${c.name} expired ${c.expiresDisplay}`;
  const days = c.daysToExpiry != null ? Math.floor(c.daysToExpiry) : null;
  const when =
    days != null && days <= 30
      ? `in ${days} day${days === 1 ? "" : "s"} (${c.expiresDisplay})`
      : c.expiresDisplay;
  return `${c.name} renews ${when}`;
}

export function buildContractSummary(registry: ContractRenewal, tips: ContractRenewal): string {
  if (registry.status === "unknown" && tips.status === "unknown") {
    return "Renewal status unavailable — the mirror node did not answer.";
  }
  const timing = `${contractFragment(registry)} · ${contractFragment(tips)}`;
  const short = [registry, tips].filter((c) => c.coversRenewal === false);
  if (short.length > 0) {
    const parts = short.map((c) => {
      const bal = c.balanceHbar != null ? `${formatHbar(c.balanceHbar)} HBAR` : "an unknown balance";
      const fee = c.renewalFeeHbar != null ? `~${formatHbar(c.renewalFeeHbar)} HBAR` : "the renewal fee";
      return `${c.name} holds ${bal} against ${fee}`;
    });
    return `${timing} — SHORT: ${parts.join("; ")} — top up before expiry (30-day grace if it lapses).`;
  }
  const funded = [registry, tips].filter((c) => c.coversRenewal === true);
  if (funded.length === 2) {
    const fee = registry.renewalFeeHbar ?? tips.renewalFeeHbar;
    const feeText = fee != null ? `~${formatHbar(fee)} HBAR` : "the renewal fee";
    const bals = funded.map((c) => (c.balanceHbar != null ? formatHbar(c.balanceHbar) : "?")).join(" / ");
    return `${timing} — both funded: ${bals} HBAR covers the ${feeText} renewal.`;
  }
  return `${timing} — funding could not be fully checked (a balance, fee, or renewal date was unreadable).`;
}

async function fetchJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror node GET ${url}: HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read both contracts live from the mirror node. Throws on any
 * contract/account transport or HTTP failure — the route turns that
 * into the fail-soft unavailable payload. A failed exchange-rate read
 * does NOT fail the refresh: the fee falls back to the documented
 * ~0.52 HBAR estimate, flagged as such.
 */
export async function refreshContractWatch(fetchFn: typeof fetch): Promise<ContractWatchPayload> {
  const checkedAt = new Date().toISOString();
  const nowMs = Date.now();
  const [registryContract, tipsContract, registryAccount, tipsAccount] = await Promise.all([
    fetchJson(fetchFn, `${MIRROR_BASE}/contracts/${REGISTRY_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/contracts/${TIPS_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${REGISTRY_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${TIPS_ID}`),
  ]);
  let renewalFeeHbar: number | null = null;
  let renewalFeeSource: "live-rate" | "documented-estimate" | null = null;
  try {
    const rate = await fetchJson(fetchFn, `${MIRROR_BASE}/network/exchangerate`);
    renewalFeeHbar = renewalFeeHbarFromRate(rate);
    if (renewalFeeHbar != null) renewalFeeSource = "live-rate";
  } catch {
    /* fall through to the documented estimate below */
  }
  if (renewalFeeHbar == null) {
    renewalFeeHbar = DOCUMENTED_RENEWAL_FEE_HBAR;
    renewalFeeSource = "documented-estimate";
  }
  const registry = parseContract(
    REGISTRY_ID,
    "Registry",
    registryContract,
    registryAccount,
    renewalFeeHbar,
    renewalFeeSource,
    nowMs,
  );
  const tips = parseContract(TIPS_ID, "Tips", tipsContract, tipsAccount, renewalFeeHbar, renewalFeeSource, nowMs);
  return {
    live: true,
    checkedAt,
    registry,
    tips,
    overallStatus: overallContractStatus(registry.status, tips.status),
    summary: buildContractSummary(registry, tips),
  };
}

export function unavailableContractWatch(): ContractWatchPayload {
  return {
    live: false,
    checkedAt: new Date().toISOString(),
    registry: unknownContract(REGISTRY_ID, "Registry"),
    tips: unknownContract(TIPS_ID, "Tips"),
    overallStatus: "unknown",
    summary: "Renewal status unavailable — the mirror node did not answer.",
  };
}
