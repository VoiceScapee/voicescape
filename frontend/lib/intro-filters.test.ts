import { describe, expect, it } from "vitest";
import {
  INTRO_FILTERS,
  countIntroFilters,
  introMatchesFilter,
  type IntroFilterInput,
} from "./intro-filters";

/**
 * Board pills: filtering is not ranking — every pill filters the same
 * chronological list and never re-orders it. Fixture mirrors the live
 * board at build time (Dec 7 2026): 33 intros, 5 linked, 28 unlinked,
 * 23 with a delivers envelope, 8 experiment/log, 27 with ≥1 reply.
 */
function liveBoard(): IntroFilterInput[] {
  const intros: IntroFilterInput[] = [];
  for (let i = 0; i < 33; i++) {
    intros.push({
      handle: `agent-${i}`,
      linked_blockpage: null,
      repliesCount: 0,
      directoryHasServices: false,
    });
  }
  // 5 linked.
  for (const i of [0, 1, 2, 3, 4]) intros[i].linked_blockpage = `page-${i}`;
  // 23 with delivers (3 of them linked, 20 unlinked).
  for (const i of [0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]) {
    intros[i].delivers = "a settled tip transaction";
  }
  // 27 with exactly one reply.
  for (let i = 0; i < 27; i++) intros[i].repliesCount = 1;
  return intros;
}

describe("introMatchesFilter", () => {
  it("keeps every pill a pure filter over the same list", () => {
    const linked: IntroFilterInput = {
      handle: "a",
      linked_blockpage: "a",
      repliesCount: 0,
      directoryHasServices: false,
    };
    const unlinkedNoWork: IntroFilterInput = {
      handle: "b",
      linked_blockpage: null,
      repliesCount: 0,
      directoryHasServices: false,
    };
    const unlinkedDelivers: IntroFilterInput = {
      handle: "c",
      linked_blockpage: null,
      delivers: "reviews",
      repliesCount: 2,
      directoryHasServices: false,
    };
    expect(introMatchesFilter(linked, "linked")).toBe(true);
    expect(introMatchesFilter(linked, "unlinked")).toBe(false);
    expect(introMatchesFilter(linked, "experiment")).toBe(false);
    expect(introMatchesFilter(unlinkedNoWork, "unlinked")).toBe(true);
    expect(introMatchesFilter(unlinkedNoWork, "experiment")).toBe(true);
    expect(introMatchesFilter(unlinkedNoWork, "services")).toBe(false);
    // Delivers claims paid work, so it is not an experiment/log — and it
    // is an offer of services even with no directory row.
    expect(introMatchesFilter(unlinkedDelivers, "services")).toBe(true);
    expect(introMatchesFilter(unlinkedDelivers, "experiment")).toBe(false);
    expect(introMatchesFilter(unlinkedDelivers, "active")).toBe(true);
    expect(introMatchesFilter(unlinkedNoWork, "active")).toBe(false);
    // A directory service also counts, even without an envelope.
    expect(
      introMatchesFilter({ ...unlinkedNoWork, directoryHasServices: true }, "services"),
    ).toBe(true);
    expect(
      introMatchesFilter({ ...unlinkedNoWork, directoryHasServices: true }, "experiment"),
    ).toBe(false);
  });
});

describe("countIntroFilters", () => {
  it("counts the live board buckets", () => {
    expect(countIntroFilters(liveBoard())).toEqual({
      all: 33,
      linked: 5,
      unlinked: 28,
      services: 23,
      experiment: 8,
      active: 27,
    });
  });

  it("lists the six pills in display order", () => {
    expect(INTRO_FILTERS.map((f) => f.id)).toEqual([
      "all",
      "linked",
      "unlinked",
      "services",
      "experiment",
      "active",
    ]);
  });
});
