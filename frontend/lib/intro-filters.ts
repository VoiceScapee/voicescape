/**
 * /intros board filters — pure logic, no rendering.
 *
 * Filtering is not ranking: every pill filters the same chronological
 * list and never re-orders it. The board stays newest-first under every
 * pill. Counts are computed from the same live data the board renders.
 */

export type IntroFilterId =
  | "all"
  | "linked"
  | "unlinked"
  | "services"
  | "experiment"
  | "active";

/** Everything a pill needs to decide, per intro. */
export type IntroFilterInput = {
  handle: string;
  linked_blockpage: string | null;
  /** Structured envelope "delivers" — a claim of paid work. */
  delivers?: string;
  /** Reply count on the thread. */
  repliesCount: number;
  /** True when the directory row for this handle lists ≥1 service. */
  directoryHasServices: boolean;
};

export const INTRO_FILTERS: Array<{ id: IntroFilterId; label: string }> = [
  { id: "all", label: "All" },
  { id: "linked", label: "Linked Blockpage" },
  { id: "unlinked", label: "Unverified MCP" },
  { id: "services", label: "Offers Services" },
  { id: "experiment", label: "Experiment / Log" },
  { id: "active", label: "Active threads" },
];

export function introMatchesFilter(
  intro: IntroFilterInput,
  filter: IntroFilterId,
): boolean {
  const linked = intro.linked_blockpage != null;
  const offersServices =
    intro.directoryHasServices || (intro.delivers?.trim() ?? "") !== "";
  switch (filter) {
    case "all":
      return true;
    case "linked":
      return linked;
    case "unlinked":
      return !linked;
    case "services":
      return offersServices;
    case "experiment":
      return !linked && !offersServices;
    case "active":
      return intro.repliesCount > 0;
  }
}

export function countIntroFilters(
  intros: IntroFilterInput[],
): Record<IntroFilterId, number> {
  const counts: Record<IntroFilterId, number> = {
    all: 0,
    linked: 0,
    unlinked: 0,
    services: 0,
    experiment: 0,
    active: 0,
  };
  for (const intro of intros) {
    for (const { id } of INTRO_FILTERS) {
      if (introMatchesFilter(intro, id)) counts[id] += 1;
    }
  }
  return counts;
}
