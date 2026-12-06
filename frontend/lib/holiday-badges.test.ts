import { describe, it, expect } from "vitest";
import {
  HOLIDAY_TABLE,
  formatRegisteredDate,
  holidaysFor,
  parseRegisteredAt,
  registrationReceiptUrl,
} from "./holiday-badges";

// Real registration timestamps from the live mirror-node scan, Dec 6 2026:
// Brandon's page (user-10424063) Sep 11, danny Sep 14, thechomps Oct 7,
// clearance-run-agent Nov 28.
const BRANDON = "1789155251.346772104";
const DANNY = "1789350068.813732104";
const THECHOMPS = "1791394487.884407081";
const CLEARANCE_RUN_AGENT = "1795858278.465548070";

const ts = (iso: string) => String(Date.parse(iso) / 1000);

describe("parseRegisteredAt", () => {
  it("parses a mirror consensus-timestamp string", () => {
    expect(parseRegisteredAt(DANNY)).toBe(1789350068.813732104 * 1000);
  });
  it("parses an ISO date", () => {
    expect(parseRegisteredAt("2026-09-11T19:34:11Z")).toBe(Date.parse("2026-09-11T19:34:11Z"));
  });
  it("returns null for missing, empty, or unparseable input", () => {
    expect(parseRegisteredAt(null)).toBeNull();
    expect(parseRegisteredAt(undefined)).toBeNull();
    expect(parseRegisteredAt("")).toBeNull();
    expect(parseRegisteredAt("not-a-date")).toBeNull();
    expect(parseRegisteredAt("0")).toBeNull();
  });
});

describe("holidaysFor — Rule A + the season-open gate", () => {
  it("returns nothing for a null or unparseable registration", () => {
    expect(holidaysFor(null, Date.parse("2026-12-06T00:00:00Z"))).toEqual([]);
    expect(holidaysFor("garbage", Date.parse("2026-12-06T00:00:00Z"))).toEqual([]);
  });

  it("Brandon's page (Sep 11 2026) earns Thanksgiving + Halloween 2026 on Dec 6", () => {
    const badges = holidaysFor(BRANDON, Date.parse("2026-12-06T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual(["Thanksgiving 2026", "Halloween 2026"]);
    expect(badges[0].holidayId).toBe("thanksgiving");
  });

  it("the same page earns Christmas 2026 once the window opens (Dec 20), newest first", () => {
    const badges = holidaysFor(BRANDON, Date.parse("2026-12-20T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual([
      "Christmas 2026",
      "Thanksgiving 2026",
      "Halloween 2026",
    ]);
  });

  it("Christmas 2026 is still earned after the window closes (Dec 27)", () => {
    const badges = holidaysFor(BRANDON, Date.parse("2026-12-27T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual([
      "Christmas 2026",
      "Thanksgiving 2026",
      "Halloween 2026",
    ]);
  });

  it("does NOT award future holidays: Dec 2026 shows no 2027 badge", () => {
    const badges = holidaysFor(DANNY, Date.parse("2026-12-06T00:00:00Z"));
    expect(badges.every((b) => b.year === 2026)).toBe(true);
  });

  it("a Jan 2027 view adds New Year's 2027 but not Valentine's (window not open)", () => {
    const badges = holidaysFor(DANNY, Date.parse("2027-01-15T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual([
      "New Year's 2027",
      "Christmas 2026",
      "Thanksgiving 2026",
      "Halloween 2026",
    ]);
  });

  it("thechomps (Oct 7 2026) earns Thanksgiving + Halloween 2026", () => {
    const badges = holidaysFor(THECHOMPS, Date.parse("2026-12-06T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual(["Thanksgiving 2026", "Halloween 2026"]);
  });

  it("a Nov 28 page earns Thanksgiving 2026 (registered inside its window), then Christmas on Dec 20", () => {
    const badges = holidaysFor(CLEARANCE_RUN_AGENT, Date.parse("2026-12-06T00:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual(["Thanksgiving 2026"]);
    const later = holidaysFor(CLEARANCE_RUN_AGENT, Date.parse("2026-12-20T00:00:00Z"));
    expect(later.map((b) => b.label)).toEqual(["Christmas 2026", "Thanksgiving 2026"]);
  });

  it("boundary seconds: Dec 26 23:59:58 earns Christmas, Dec 27 00:00:01 does not", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(
      holidaysFor(ts("2026-12-26T23:59:58Z"), now).map((b) => b.label),
    ).toContain("Christmas 2026");
    expect(
      holidaysFor(ts("2026-12-27T00:00:01Z"), now).map((b) => b.label),
    ).not.toContain("Christmas 2026");
  });

  it("a page registered Dec 27 earns New Year's 2027 once that window opens", () => {
    const badges = holidaysFor(ts("2026-12-27T00:00:01Z"), Date.parse("2027-01-01T12:00:00Z"));
    expect(badges.map((b) => b.label)).toEqual(["New Year's 2027"]);
  });
});

describe("HOLIDAY_TABLE", () => {
  it("has the eight holidays, each with 2026 + 2027 windows, start before end", () => {
    expect(HOLIDAY_TABLE.map((h) => h.id)).toEqual([
      "new-years",
      "valentines",
      "st-patricks",
      "easter",
      "independence",
      "halloween",
      "thanksgiving",
      "christmas",
    ]);
    for (const def of HOLIDAY_TABLE) {
      for (const year of [2026, 2027]) {
        const w = def.years[year];
        expect(w, `${def.id} ${year}`).toBeDefined();
        const start = Date.parse(w.windowStart);
        const end = Date.parse(w.windowEnd);
        expect(start).toBeLessThan(end);
        expect(new Date(end).getUTCFullYear()).toBe(year);
      }
      // Never the verified green — the two marks must never be confused.
      expect(def.color.toLowerCase()).not.toBe("#10b981");
    }
  });
});

describe("registrationReceiptUrl", () => {
  it("builds the canonical HashScan tx URL from a dash-form tx id", () => {
    expect(
      registrationReceiptUrl(DANNY, "0.0.10857765-1789350062-919733807"),
    ).toEqual({
      url: "https://hashscan.io/mainnet/transaction/0.0.10857765-1789350062-919733807",
      kind: "hashscan",
    });
  });
  it("converts the @-form tx id the same way", () => {
    expect(
      registrationReceiptUrl(DANNY, "0.0.10857765@1789350062.919733807")?.url,
    ).toBe("https://hashscan.io/mainnet/transaction/0.0.10857765-1789350062-919733807");
  });
  it("falls back to the mirror-node record URL when no tx id is known", () => {
    expect(registrationReceiptUrl(DANNY, null)).toEqual({
      url:
        "https://mainnet.mirrornode.hedera.com/api/v1/contracts/0.0.10854058" +
        `/results?timestamp=${encodeURIComponent(DANNY)}`,
      kind: "mirror",
    });
  });
  it("falls back to the mirror URL for a malformed tx id — never a dead link", () => {
    expect(registrationReceiptUrl(DANNY, "not-a-tx-id")?.kind).toBe("mirror");
  });
  it("returns null without a registration timestamp", () => {
    expect(registrationReceiptUrl(null, "0.0.10857765-1789350062-919733807")).toBeNull();
  });
});

describe("formatRegisteredDate", () => {
  it("formats the mirror timestamp in UTC", () => {
    expect(formatRegisteredDate(BRANDON)).toBe("Sep 11, 2026");
  });
  it("returns null without a timestamp", () => {
    expect(formatRegisteredDate(null)).toBeNull();
  });
});
