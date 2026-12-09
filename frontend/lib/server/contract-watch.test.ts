import { describe, expect, it } from "vitest";
import {
  DOCUMENTED_RENEWAL_FEE_HBAR,
  buildContractSummary,
  formatRenewalDate,
  overallContractStatus,
  parseContract,
  refreshContractWatch,
  renewalFeeHbarFromRate,
  statusFor,
  unavailableContractWatch,
} from "./contract-watch";

/**
 * Fixtures are the live mirror-node values verified Dec 9, 2026
 * ~14:10 UTC (pre-renewal): both contracts expire Dec 9 19:09 UTC,
 * auto_renew_account null, 90-day period, created Sep 10, 2026.
 */
const NOW_MS = Date.UTC(2026, 11, 9, 14, 10, 0); // Dec 9, 2026 14:10 UTC

const REGISTRY_CONTRACT = {
  contract_id: "0.0.10854058",
  expiration_timestamp: "1796843375.978939105",
  auto_renew_account: null,
  auto_renew_period: 7776000,
  created_timestamp: "1789067375.978939105",
  deleted: false,
};
const TIPS_CONTRACT = {
  contract_id: "0.0.10854060",
  expiration_timestamp: "1796843384.253012743",
  auto_renew_account: null,
  auto_renew_period: 7776000,
  created_timestamp: "1789067384.253012743",
  deleted: false,
};
const ACCOUNT_1_HBAR = { balance: { balance: 100_000_000 } };
const EXCHANGE_RATE = { current_rate: { hbar_equivalent: 30000, cent_equivalent: 144840 } };

function stubFetch(map: Record<string, unknown>, failUrls: string[] = []) {
  return (async (url: string) => {
    if (failUrls.some((f) => url.includes(f))) throw new Error(`fetch failed: ${url}`);
    for (const [key, body] of Object.entries(map)) {
      if (url.includes(key)) return { ok: true, json: async () => body };
    }
    throw new Error(`unexpected url: ${url}`);
  }) as unknown as typeof fetch;
}

describe("contract renewal watch — live mirror data, no hardcoded dates", () => {
  it("turns the live exchange rate into the HBAR renewal fee", () => {
    // $0.026 at $0.04828/HBAR (144840 cents per 30000 HBAR).
    expect(renewalFeeHbarFromRate(EXCHANGE_RATE)).toBeCloseTo(0.5385, 3);
    expect(renewalFeeHbarFromRate({})).toBeNull();
    expect(renewalFeeHbarFromRate({ current_rate: { hbar_equivalent: 0, cent_equivalent: 1 } })).toBeNull();
    expect(renewalFeeHbarFromRate(null)).toBeNull();
  });

  it("formats the renewal date in UTC", () => {
    expect(formatRenewalDate("2027-03-09T19:09:35.000Z")).toBe("Mar 9, 2027");
    expect(formatRenewalDate("2026-12-09T19:09:35.000Z")).toBe("Dec 9, 2026");
  });

  it("parses the Dec 9 pre-renewal fixture: urgent, funded, auto-renew null", () => {
    const fee = renewalFeeHbarFromRate(EXCHANGE_RATE) ?? DOCUMENTED_RENEWAL_FEE_HBAR;
    const c = parseContract("0.0.10854058", "Registry", REGISTRY_CONTRACT, ACCOUNT_1_HBAR, fee, "live-rate", NOW_MS);
    expect(c.expiresAt).toBe("2026-12-09T19:09:35.978Z");
    expect(c.expiresDisplay).toBe("Dec 9, 2026");
    expect(c.expirationTimestamp).toBeCloseTo(1796843375.979, 3);
    expect(c.balanceHbar).toBe(1);
    expect(c.autoRenewAccount).toBeNull();
    expect(c.autoRenewPeriodSeconds).toBe(7776000);
    expect(c.daysToExpiry).toBeCloseTo(0.208, 2);
    expect(c.coversRenewal).toBe(true);
    expect(c.renewalFeeSource).toBe("live-rate");
    // Hours from expiry: urgent, not ok.
    expect(c.status).toBe("urgent");
  });

  it("parses a renewed contract (90 days on) as ok", () => {
    const renewed = { ...REGISTRY_CONTRACT, expiration_timestamp: "1804619375.978939105" };
    const c = parseContract("0.0.10854058", "Registry", renewed, ACCOUNT_1_HBAR, 0.54, "live-rate", NOW_MS);
    expect(c.expiresDisplay).toBe("Mar 9, 2027");
    expect(c.daysToExpiry).toBeCloseTo(90.2, 1);
    expect(c.status).toBe("ok");
  });

  it("a balance below the fee is urgent even far from expiry", () => {
    const renewed = { ...REGISTRY_CONTRACT, expiration_timestamp: "1804619375.978939105" };
    const poor = { balance: { balance: 40_000_000 } };
    const c = parseContract("0.0.10854058", "Registry", renewed, poor, 0.54, "live-rate", NOW_MS);
    expect(c.balanceHbar).toBe(0.4);
    expect(c.coversRenewal).toBe(false);
    expect(c.status).toBe("urgent");
  });

  it("an expiry in the past is expired", () => {
    const past = { ...REGISTRY_CONTRACT, expiration_timestamp: "1796756975.978939105" };
    const c = parseContract("0.0.10854058", "Registry", past, ACCOUNT_1_HBAR, 0.54, "live-rate", NOW_MS);
    expect(c.status).toBe("expired");
    expect(c.daysToExpiry).toBeLessThan(0);
  });

  it("empty mirror bodies parse to unknown, never invented", () => {
    const c = parseContract("0.0.10854058", "Registry", {}, {}, null, null, NOW_MS);
    expect(c).toMatchObject({
      expiresAt: null,
      balanceHbar: null,
      daysToExpiry: null,
      coversRenewal: null,
      status: "unknown",
    });
  });

  it("status thresholds: watch inside 30 days, urgent inside 7", () => {
    expect(statusFor(45, true)).toBe("ok");
    expect(statusFor(30, true)).toBe("watch");
    expect(statusFor(8, true)).toBe("watch");
    expect(statusFor(7, true)).toBe("urgent");
    expect(statusFor(45, false)).toBe("urgent");
    expect(statusFor(-1, true)).toBe("expired");
    expect(statusFor(null, null)).toBe("unknown");
  });

  it("an unknown contract is never masked by the other's ok", () => {
    expect(overallContractStatus("ok", "unknown")).toBe("unknown");
    expect(overallContractStatus("ok", "ok")).toBe("ok");
    expect(overallContractStatus("watch", "unknown")).toBe("watch");
    expect(overallContractStatus("urgent", "ok")).toBe("urgent");
    expect(overallContractStatus("expired", "urgent")).toBe("expired");
  });

  it("summarizes two funded renewals in plain English", () => {
    const fee = renewalFeeHbarFromRate(EXCHANGE_RATE) ?? DOCUMENTED_RENEWAL_FEE_HBAR;
    const far = Date.UTC(2026, 11, 9, 14, 10, 0);
    const reg = parseContract(
      "0.0.10854058",
      "Registry",
      { ...REGISTRY_CONTRACT, expiration_timestamp: "1804619375.978939105" },
      ACCOUNT_1_HBAR,
      fee,
      "live-rate",
      far,
    );
    const tips = parseContract(
      "0.0.10854060",
      "Tips",
      { ...TIPS_CONTRACT, expiration_timestamp: "1804619384.253012743" },
      ACCOUNT_1_HBAR,
      fee,
      "live-rate",
      far,
    );
    const summary = buildContractSummary(reg, tips);
    expect(summary).toBe(
      "Registry renews Mar 9, 2027 · Tips renews Mar 9, 2027 — both funded: 1 / 1 HBAR covers the ~0.5385 HBAR renewal.",
    );
  });

  it("summarizes a short balance as SHORT with the grace note", () => {
    const reg = parseContract(
      "0.0.10854058",
      "Registry",
      { ...REGISTRY_CONTRACT, expiration_timestamp: "1804619375.978939105" },
      { balance: { balance: 40_000_000 } },
      0.54,
      "live-rate",
      NOW_MS,
    );
    const tips = parseContract(
      "0.0.10854060",
      "Tips",
      { ...TIPS_CONTRACT, expiration_timestamp: "1804619384.253012743" },
      ACCOUNT_1_HBAR,
      0.54,
      "live-rate",
      NOW_MS,
    );
    expect(buildContractSummary(reg, tips)).toContain("SHORT: Registry holds 0.4 HBAR against ~0.54 HBAR");
    expect(buildContractSummary(reg, tips)).toContain("30-day grace");
  });

  it("summarizes two unknowns as unavailable", () => {
    const reg = parseContract("0.0.10854058", "Registry", {}, {}, null, null, NOW_MS);
    const tips = parseContract("0.0.10854060", "Tips", {}, {}, null, null, NOW_MS);
    expect(buildContractSummary(reg, tips)).toBe("Renewal status unavailable — the mirror node did not answer.");
  });

  it("refreshes both contracts live from the mirror node", async () => {
    const fetchFn = stubFetch({
      "/contracts/0.0.10854058": REGISTRY_CONTRACT,
      "/contracts/0.0.10854060": TIPS_CONTRACT,
      "/accounts/0.0.10854058": ACCOUNT_1_HBAR,
      "/accounts/0.0.10854060": ACCOUNT_1_HBAR,
      "/network/exchangerate": EXCHANGE_RATE,
    });
    const payload = await refreshContractWatch(fetchFn);
    expect(payload.live).toBe(true);
    expect(payload.registry.id).toBe("0.0.10854058");
    expect(payload.tips.id).toBe("0.0.10854060");
    expect(payload.registry.balanceHbar).toBe(1);
    expect(payload.tips.balanceHbar).toBe(1);
    expect(payload.registry.renewalFeeSource).toBe("live-rate");
    expect(payload.registry.coversRenewal).toBe(true);
    // The fixture expiries are Dec 9, 2026; against real-world now the
    // monitor honestly reports "expired" once that date has passed, and
    // "renews" before it. Assert the summary reflects the live state
    // either way — never pin a pre-expiry wording.
    expect(payload.summary).toMatch(/Registry (renews|expired) Dec 9, 2026/);
    expect(payload.summary).toContain("Dec 9, 2026");
    expect(payload.summary).toContain("both funded");
    // Hours from expiry at real-world now: urgent or expired — never ok.
    expect(["urgent", "expired"]).toContain(payload.overallStatus);
  });

  it("a failed exchange-rate read falls back to the documented estimate, still live", async () => {
    const fetchFn = stubFetch(
      {
        "/contracts/0.0.10854058": REGISTRY_CONTRACT,
        "/contracts/0.0.10854060": TIPS_CONTRACT,
        "/accounts/0.0.10854058": ACCOUNT_1_HBAR,
        "/accounts/0.0.10854060": ACCOUNT_1_HBAR,
      },
      ["/network/exchangerate"],
    );
    const payload = await refreshContractWatch(fetchFn);
    expect(payload.live).toBe(true);
    expect(payload.registry.renewalFeeHbar).toBe(DOCUMENTED_RENEWAL_FEE_HBAR);
    expect(payload.registry.renewalFeeSource).toBe("documented-estimate");
    expect(payload.registry.coversRenewal).toBe(true);
  });

  it("a failed contract read throws so the route can fail soft", async () => {
    const fetchFn = stubFetch(
      {
        "/contracts/0.0.10854060": TIPS_CONTRACT,
        "/accounts/0.0.10854058": ACCOUNT_1_HBAR,
        "/accounts/0.0.10854060": ACCOUNT_1_HBAR,
        "/network/exchangerate": EXCHANGE_RATE,
      },
      ["/contracts/0.0.10854058"],
    );
    await expect(refreshContractWatch(fetchFn)).rejects.toThrow();
  });

  it("the unavailable payload is honest-null, never invented", () => {
    const p = unavailableContractWatch();
    expect(p.live).toBe(false);
    expect(p.overallStatus).toBe("unknown");
    expect(p.registry.status).toBe("unknown");
    expect(p.tips.status).toBe("unknown");
    expect(p.summary).toBe("Renewal status unavailable — the mirror node did not answer.");
  });
});
