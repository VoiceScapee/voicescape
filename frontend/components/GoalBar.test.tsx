/**
 * GoalBar + useFundingGoal regression tests (source assertions, repo
 * pattern).
 *
 * Dec 9 2026 human polish — visible fundraiser error state: when the
 * goal read fails and there is no last-known goal, GoalBar used to
 * render nothing, indistinguishable from "no goal set". It now renders
 * the failure with a retry. A hung read used to leave it rendering
 * nothing forever; both fetches now time out so the error state is
 * reachable.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const barSrc = readFileSync(join(here, "GoalBar.tsx"), "utf8");
const hookSrc = readFileSync(join(here, "..", "hooks", "useFundingGoal.ts"), "utf8");

describe("GoalBar — visible fundraiser error state", () => {
  it("renders the failure (with retry) when the goal read failed with no last-known goal", () => {
    expect(barSrc).toContain("if (!goal && goalUnreadable)");
    expect(barSrc).toContain("Couldn&apos;t check the funding goal");
    expect(barSrc).toContain('role="alert"');
    expect(barSrc).toContain("retry");
    expect(barSrc).toContain("onClick={() => void refresh()}");
  });

  it("still renders nothing for a genuinely goal-less page", () => {
    expect(barSrc).toContain("if (!goal) return null;");
  });

  it("still renders nothing while loading — no fabricated 0 before the total arrives", () => {
    expect(barSrc).toContain("if (loading) return null;");
  });
});

describe("useFundingGoal — reads time out so the error state is reachable", () => {
  it("caps the goal and earnings reads at 15s", () => {
    expect(hookSrc).toContain("AbortSignal.timeout(15_000)");
  });

  it("exposes refresh for the GoalBar retry", () => {
    expect(hookSrc).toContain("refresh: () => Promise<void>");
    expect(hookSrc).toContain("goalUnreadable, refresh");
  });
});
