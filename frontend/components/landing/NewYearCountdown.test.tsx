/**
 * Midnight countdown tests — Dec 6 2026 (Brandon).
 *
 * Pure-function tests for the target rule and the split, plus source
 * assertions for the LABELED copy contract (Dec 7 2026 vibe pass,
 * Brandon's call: the countdown stays AND gets labeled — it counts down
 * to the Jan 1 theme turnover). The old mystery-by-design contract
 * ("never explains what it is for") was reversed deliberately in the
 * same pass; do not re-mystify it. The clock dies with the season and
 * never shows a negative number.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { countdownParts, newYearTargetMs } from "./NewYearCountdown";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "NewYearCountdown.tsx"), "utf8");

describe("midnight countdown target", () => {
  it("targets local midnight at the start of Jan 1, 2027", () => {
    const target = new Date(newYearTargetMs());
    expect(target.getFullYear()).toBe(2027);
    expect(target.getMonth()).toBe(0);
    expect(target.getDate()).toBe(1);
    expect(target.getHours()).toBe(0);
    expect(target.getMinutes()).toBe(0);
    expect(target.getSeconds()).toBe(0);
  });

  it("is built in local time, not UTC — a UTC midnight would strike hours early or late for the visitor", () => {
    expect(newYearTargetMs()).toBe(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
  });
});

describe("countdownParts", () => {
  it("splits a future difference into days / hours / mins / secs", () => {
    const now = Date.parse("2026-12-06T12:00:00");
    const target = now + ((25 * 24 + 14) * 3_600 + 22 * 60 + 9) * 1_000;
    expect(countdownParts(target, now)).toEqual({
      days: 25,
      hours: 14,
      mins: 22,
      secs: 9,
      live: false,
    });
  });

  it("never goes negative — past the target it freezes at zero and reports live", () => {
    expect(countdownParts(1_000, 5_000)).toEqual({
      days: 0,
      hours: 0,
      mins: 0,
      secs: 0,
      live: true,
    });
  });

  it("reports live exactly at zero", () => {
    expect(countdownParts(1_000, 1_000).live).toBe(true);
    expect(countdownParts(1_000, 1_000).secs).toBe(0);
  });
});

describe("midnight countdown copy contract (source)", () => {
  it("labels the clock plainly: the Jan 1 theme turnover (Dec 7 vibe pass)", () => {
    expect(src).toContain("New look on Jan 1 — the holiday theme turns over.");
    expect(src).toContain("It's here — the new look is live.");
    expect(src).toContain("Countdown to the new look on January 1");
    // No cryptic whisper left: the old mystery copy is gone for good.
    expect(src).not.toContain("Something is coming.");
    expect(src).not.toContain("MYSTERY BY DESIGN");
  });

  it("uses only the already-translated unit labels — no new i18n key", () => {
    expect(src).toContain('t("landing.cdDays")');
    expect(src).toContain('t("landing.cdHours")');
    expect(src).toContain('t("landing.cdMins")');
    expect(src).toContain('t("landing.cdSecs")');
  });

  it("dies with the season — renders nothing once the season is over", () => {
    expect(src).toContain("isSeasonActive()");
    expect(src).toContain("if (!isSeasonActive()) return null;");
  });

  it("ticks every second", () => {
    expect(src).toMatch(/setInterval\(\(\) => setNow\(Date\.now\(\)\), 1000\)/);
  });

  it("is a timer for assistive tech without a live-region ticking spam", () => {
    expect(src).toContain('role="timer"');
    expect(src).toContain('aria-live="off"');
  });
});
