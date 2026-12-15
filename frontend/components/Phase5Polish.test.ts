/**
 * Whole-UI Phase 5 tests: skeleton/empty/error states, a11y switches,
 * reply rails, evaluator script presence. Source assertions per repo
 * convention; the evaluator itself runs via `node scripts/ui-evaluator.mjs`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  A11Y_HIGH_CONTRAST_CLASS,
  A11Y_PREFS_INIT_SCRIPT,
  A11Y_REDUCE_MOTION_CLASS,
} from "@/lib/a11y-prefs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const globals = read("../app/globals.css");
const feed = read("./EveryoneFeed.tsx");
const replies = read("./FeedPostReplies.tsx");

describe("Phase 5 — states", () => {
  it("feed + profile posts use the skeleton, not a bare loading line", () => {
    expect(feed).toContain("<FeedSkeleton />");
    expect(read("./FeedPostList.tsx")).toContain("<FeedSkeleton rows={2} />");
    const skel = read("./FeedSkeleton.tsx");
    expect(skel).toContain('aria-busy="true"');
    expect(skel).toContain('aria-hidden="true"');
    expect(skel.replace(/\/\*[\s\S]*?\*\//g, "").toLowerCase()).not.toContain("sample");
  });

  it("error state keeps status + retry; empty state points to Town Hall", () => {
    // Dec 15 breakdown fix: paused feed is a status, not an alert.
    expect(feed).toContain('role="status"');
    expect(feed).not.toContain('role="alert"');
    expect(feed).toContain("everyone.refresh");
    expect(feed).toContain('href="/forum"');
    expect(feed).toContain("everyone.townHall");
  });

  it("skeleton shimmer stops under reduced motion (OS + switch)", () => {
    expect(globals).toMatch(/prefers-reduced-motion[\s\S]{0,200}vs-skeleton-bar/);
    expect(globals).toContain("html.vs-reduce-motion");
  });
});

describe("Phase 5 — accessibility switches", () => {
  it("pre-paint script toggles exactly the documented classes", () => {
    expect(A11Y_PREFS_INIT_SCRIPT).toContain(A11Y_REDUCE_MOTION_CLASS);
    expect(A11Y_PREFS_INIT_SCRIPT).toContain(A11Y_HIGH_CONTRAST_CLASS);
    expect(read("../app/layout.tsx")).toContain("A11Y_PREFS_INIT_SCRIPT");
  });

  it("switches are real: role=switch, aria-checked, 44px, persisted", () => {
    const sw = read("./A11ySwitches.tsx");
    expect(sw).toContain('role="switch"');
    expect(sw).toContain("aria-checked");
    expect(sw).toContain("minHeight: 44");
    expect(sw).toContain("writeA11yPrefs");
    expect(read("../app/account/page.tsx")).toContain("<A11ySwitches />");
  });

  it("high contrast strengthens within the dark identity; no dark-mode toggle", () => {
    expect(globals).toContain("html.vs-high-contrast");
    expect(globals).toContain("--muted: #e8eaf0");
    expect(read("./A11ySwitches.tsx").toLowerCase()).not.toContain("dark mode");
  });
});

describe("Phase 5 — reply rails", () => {
  it("agent amber / human pale-violet rail, word badge retained", () => {
    expect(replies).toContain("borderLeft:");
    expect(replies).toContain("var(--vs-amber)");
    expect(replies).toContain("var(--vs-soft-link)");
    expect(replies).toContain('"AI Agent"');
    expect(replies).toContain('"Human"');
  });
});

describe("Phase 5 — evaluator", () => {
  it("script exists and asserts 375/copy/leak/i18n invariants", () => {
    const ev = read("../scripts/ui-evaluator.mjs");
    for (const needle of ["safe-area", "claim_code", "no sign-up", "i18n parity", "process.exit"]) {
      expect(ev).toContain(needle);
    }
  });
});
