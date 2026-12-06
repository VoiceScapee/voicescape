import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Bright Christmas palette — WCAG AA guard.
//
// Brandon, Dec 6 2026: "It shouldn't feel dark — this is the best time
// of year." The Christmas skin went from pine-black to Christmas
// morning (snow cream, deep pine, cranberry, deep gold). These tests
// read the shipped christmas.css and prove the bright palette is
// actually light AND actually legible — every text pair at 4.5:1 or
// better, and the sovereignty guard still re-pins blockpages to the
// dark defaults. If a future tweak moves a token, this file catches
// the contrast regression before it ships.

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "christmas.css"), "utf8");

/** First `--name: value;` in the file = the bright seasonal block
 * (the sovereignty guard repeats the same names later with dark
 * values). */
function token(name: string): string {
  const m = css.match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`token --${name} not found in christmas.css`);
  return (m[1] ?? "").trim();
}

/** The `[data-sovereign]` guard block, for re-pin assertions. (The full
 * selector — the header comment mentions [data-sovereign] in prose, so
 * a bare indexOf would land in the comment and read the bright tokens.) */
function sovereignBlock(): string {
  const i = css.indexOf('html[data-season="christmas"] [data-sovereign]');
  if (i < 0) throw new Error("sovereignty guard not found in christmas.css");
  return css.slice(i);
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("christmas bright palette (Dec 6 2026 — Christmas morning)", () => {
  it("is actually bright: snow-cream background, deep-pine ink", () => {
    expect(luminance(token("bg"))).toBeGreaterThan(0.7);
    expect(luminance(token("text"))).toBeLessThan(0.2);
    expect(token("bg")).not.toBe("#0a100d");
  });

  it("body text and muted text pass AA (4.5:1) on every surface", () => {
    const bg = token("bg");
    const panel = token("panel");
    const bg2 = token("bg2");
    for (const surface of [bg, panel, bg2]) {
      expect(contrast(token("text"), surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("muted"), surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("white CTA text passes AA on every stop of the deep gradient", () => {
    const gradient = token("gradient");
    const stops = gradient.match(/#[0-9a-f]{6}/gi) ?? [];
    expect(stops.length).toBeGreaterThanOrEqual(3);
    for (const stop of stops) {
      expect(contrast("#ffffff", stop)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("soft links, gold accents and status colors pass AA on cream", () => {
    const bg = token("bg");
    const panel2 = token("panel2");
    expect(contrast(token("vs-soft-link"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-gold-strong"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-accent"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-live-ok"), panel2)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-status-working"), panel2)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-status-waiting"), panel2)).toBeGreaterThanOrEqual(4.5);
  });

  it("star fills read on the bright sky (non-text, 3:1)", () => {
    const bg = token("bg");
    expect(contrast("#b45309", bg)).toBeGreaterThanOrEqual(3);
    expect(contrast("#1e7a4e", bg)).toBeGreaterThanOrEqual(3);
  });

  it("sovereignty guard still re-pins blockpages to the dark defaults", () => {
    const guard = sovereignBlock();
    const guardToken = (name: string): string => {
      const m = guard.match(new RegExp(`--${name}:\\s*([^;]+);`));
      if (!m) throw new Error(`token --${name} not found in sovereignty guard`);
      return (m[1] ?? "").trim();
    };
    expect(guardToken("bg")).toBe("#090b12");
    expect(guardToken("text")).toBe("#fff");
    expect(guardToken("vs-soft-link")).toBe("#cfc2ff");
    expect(guardToken("vs-gold-strong")).toBe("#ffe1a1");
    expect(guardToken("vs-live-ok")).toBe("#7cfc9a");
    expect(guardToken("vs-glass")).toBe("rgba(255, 255, 255, 0.055)");
  });
});

describe("christmas snowfall (Dec 6 2026 — research application)", () => {
  it("is a CSS-gated layer: hidden unless the Christmas season is active", () => {
    expect(css).toContain(".xmas-snow");
    expect(css).toContain('html[data-season="christmas"] .xmas-snow');
    // Base rule hides it; the season rule shows it.
    const base = css.slice(css.indexOf(".xmas-snow"), css.indexOf('html[data-season="christmas"] .xmas-snow'));
    expect(base).toContain("display: none");
  });

  it("never blocks taps and animates transform-only (GPU composited)", () => {
    const snow = css.slice(css.indexOf(".xmas-snow"));
    expect(snow).toContain("pointer-events: none");
    expect(css).toContain("@keyframes xmasSnowFall");
    const frames = css.slice(css.indexOf("@keyframes xmasSnowFall"), css.indexOf("@keyframes xmasSnowFall") + 400);
    expect(frames).toContain("translate3d");
    // No top/left animation inside the keyframes (that would trigger
    // layout every frame — the largo.dev baseline's core rule).
    expect(frames).not.toMatch(/top\s*:/);
    expect(frames).not.toMatch(/left\s*:/);
  });

  it("is off entirely under prefers-reduced-motion", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".xmas-snow");
    expect(reduced).toContain("display: none");
  });
});

describe("christmas BadgeRow override (Dec 6 2026 — inline-style escape hatch)", () => {
  it("deepens chip text on cream without touching the pinned dark hex", () => {
    expect(css).toContain('.th-badge-row [data-category="purchased"]');
    expect(css).toContain("color: #92400e !important");
    expect(css).toContain("color: #3730a3 !important");
    // Both override colors pass AA on the cream background.
    const bg = token("bg");
    expect(contrast("#92400e", bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#3730a3", bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("christmas hero eyebrow (Dec 6 2026 — phone-check catch)", () => {
  it("deepens the kicker text so it reads on cream", () => {
    const i = css.indexOf('html[data-season="christmas"] .vs-eyebrow');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, i + 400);
    expect(block).toContain("color: #3730a3");
    expect(contrast("#3730a3", token("bg"))).toBeGreaterThanOrEqual(4.5);
  });
});
