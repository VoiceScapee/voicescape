/**
 * Human-polish regression tests (Dec 9 2026, audit branch 9).
 *
 * - Hero wordmark contrast: the gradient wordmark's stops are computed
 *   against the hero background here (not just asserted as strings) —
 *   every stop must clear WCAG 2.2 AA 4.5:1, so the wordmark passes
 *   even if it ever renders small.
 * - Inspector label: the desk inspector's one-line plain summary is
 *   not instructions — its label says "What it does".
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const globals = readFileSync(join(here, "..", "app", "globals.css"), "utf8");
const uiJs = readFileSync(join(here, "..", "public", "runtime", "ui.js"), "utf8");

/** WCAG relative luminance + contrast ratio, same math as the audit. */
function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

describe("hero wordmark contrast ≥ 4.5:1 on #090b12", () => {
  it("every stop of the text-safe hero gradient clears 4.5:1", () => {
    const rule = globals.match(/\.vs-hero-gradient-text \{[^}]*background: linear-gradient\(118deg, ([^)]+)\)/);
    expect(rule).not.toBeNull();
    const stops = (rule?.[1] ?? "").match(/#[0-9a-f]{6}/gi) ?? [];
    expect(stops).toHaveLength(3);
    for (const stop of stops) {
      expect(contrast(stop.slice(1), "090b12")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the old lightest stop failed 4.5:1 — the regression this pins", () => {
    expect(contrast("8259EF", "090b12")).toBeLessThan(4.5);
  });

  it("uses the text-safe gradient, not the shared brand gradient (white-on-gradient avatars need the darker stops)", () => {
    expect(globals).toContain("--vs-hedera-gradient: linear-gradient(118deg, #8259ef 0%, #4f46e5 44%, #0031ff 100%)");
    const heroBlock = globals.match(/\.vs-hero-gradient-text \{[^}]*\}/)?.[0] ?? "";
    expect(heroBlock).not.toContain("var(--vs-hedera-gradient)");
  });
});

describe("desk inspector label — 'What it does', not 'View instructions'", () => {
  it("renames the disclosure for the one-line plain summary", () => {
    expect(uiJs).toContain("<summary>What it does</summary>");
    expect(uiJs).not.toContain("View instructions");
  });
});
