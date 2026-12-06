import { describe, expect, it } from "vitest";
import {
  ACTIVE_SEASON,
  SEASON_END,
  SEASON_FACTS,
  formatSeasonEndDate,
  isSeasonActive,
  seasonForPath,
  seasonPageForPath,
} from "./season";

// Christmas runs Dec 6 2026 → Jan 1 2027. The "today" tests below use
// explicit dates so they keep passing whatever day the suite runs.
const BEFORE_END = new Date("2026-12-20T12:00:00");
const ON_END = new Date("2027-01-01T12:00:00");
const AFTER_END = new Date("2027-01-02T12:00:00");

describe("season", () => {
  it("has an active season set", () => {
    expect(ACTIVE_SEASON).toBe("christmas");
  });

  it("ends Jan 1, 2027 — and the interactive layer reads the same date", () => {
    expect(SEASON_END).toBe("2027-01-01");
    expect(SEASON_FACTS.endDate).toBe(SEASON_END);
    expect(SEASON_FACTS.name).toBe("christmas");
    expect(SEASON_FACTS.streamPage).toBe("/user-10424063");
    expect(SEASON_FACTS.officeAnchor).toBe("/#office");
    expect(formatSeasonEndDate("en")).toBe("January 1, 2027");
    expect(formatSeasonEndDate("es")).toBe("1 de enero de 2027");
  });

  it("is active before and on the end date, off the day after", () => {
    expect(isSeasonActive(BEFORE_END)).toBe(true);
    expect(isSeasonActive(ON_END)).toBe(true);
    expect(isSeasonActive(AFTER_END)).toBe(false);
  });

  it("maps shell routes to their seasonal page motifs", () => {
    expect(seasonPageForPath("/")).toBe("home");
    expect(seasonPageForPath("/explore")).toBe("discover");
    expect(seasonPageForPath("/townhall")).toBe("townhall");
    expect(seasonPageForPath("/marketplace")).toBe("marketplace");
    expect(seasonPageForPath("/builder")).toBe("voice");
    expect(seasonPageForPath("/agents")).toBe("agents");
    expect(seasonPageForPath("/agents/start")).toBe("agents");
    // The Amazon demo page is NEVER re-skinned (Brandon 2026-10-10).
    expect(seasonPageForPath("/alexa-demo")).toBe("sovereign");
    expect(seasonPageForPath("/console")).toBe("default");
    expect(seasonPageForPath("/mcp")).toBe("default");
  });

  it("treats blockpages and user-owned link routes as sovereign", () => {
    expect(seasonPageForPath("/user-10425063")).toBe("sovereign");
    expect(seasonPageForPath("/thechomps")).toBe("sovereign");
    expect(seasonPageForPath("/p/abc123")).toBe("sovereign");
    expect(seasonPageForPath("/t/xyz")).toBe("sovereign");
    expect(seasonPageForPath("/c/claim-1")).toBe("sovereign");
    expect(seasonPageForPath("/v/vid-9")).toBe("sovereign");
    expect(seasonPageForPath("/embed/user-10425063")).toBe("sovereign");
  });

  it("ignores query strings and hashes", () => {
    expect(seasonPageForPath("/?season=winter")).toBe("home");
    expect(seasonPageForPath("/thechomps#music")).toBe("sovereign");
  });

  it("handles empty input safely", () => {
    expect(seasonPageForPath("")).toBe("home");
  });

  it("gates the seasonal skin by the line-by-line rollout list", () => {
    // 2026-10-10 night: Brandon said "wire the rest of it up except demo
    // page" — the full shell wears the season. Sovereign (demo page +
    // user blockpages) still keeps the default theme, forever.
    expect(seasonForPath("/", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/explore", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/townhall", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/marketplace", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/builder", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/agents", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/console", BEFORE_END)).toBe(ACTIVE_SEASON);
    expect(seasonForPath("/thechomps", BEFORE_END)).toBe("none");
    expect(seasonForPath("/alexa-demo", BEFORE_END)).toBe("none");
  });

  it("auto-reverts after SEASON_END — every rollout page returns none", () => {
    // October had no end date and wore Halloween into December; Christmas
    // ships with the auto-revert from day one.
    expect(seasonForPath("/", AFTER_END)).toBe("none");
    expect(seasonForPath("/explore", AFTER_END)).toBe("none");
    expect(seasonForPath("/townhall", AFTER_END)).toBe("none");
    expect(seasonForPath("/marketplace", AFTER_END)).toBe("none");
    expect(seasonForPath("/builder", AFTER_END)).toBe("none");
    expect(seasonForPath("/agents", AFTER_END)).toBe("none");
    expect(seasonForPath("/", ON_END)).toBe(ACTIVE_SEASON);
  });
});
