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
// EVERGREEN defaults (Dec 7 2026 vibe pass: the old dark violet re-pin
// would render violet chrome inside blockpages while the shell around
// them is warm commons). If a future tweak moves a token, this file catches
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

  it("is warmer than round 1: candlelit cream, not snow-white minimal", () => {
    // Round 2 golden age warms #fdf8ef toward #f7efdd; the panel stays
    // the near-white #fffdf8 for card contrast.
    expect(token("bg")).toBe("#f7efdd");
    expect(token("panel")).toBe("#fffdf8");
    // Muted is warm umber now, not sage.
    expect(token("muted")).toBe("#6b5d4f");
    expect(contrast(token("muted"), token("bg"))).toBeGreaterThanOrEqual(4.5);
  });

  it("golden-age depth tokens exist and pass AA where they carry text", () => {
    // Burgundy velvet (under-layer) and bronze (the ONLY gold for small
    // text) both read on cream; antique gold + candle glow are display
    // only and must never appear as a text color.
    expect(token("vs-burgundy")).toBe("#7a1f2b");
    expect(token("vs-bronze")).toBe("#755a1d");
    const bg = token("bg");
    expect(contrast(token("vs-burgundy"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-bronze"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("vs-soft-link"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(css).not.toContain("color: #c9a24b");
    expect(css).not.toContain("color: #ffd97a");
    expect(css).not.toContain("color: #d4af37");
  });

  it("indigo and sage are gone from the golden-age palette", () => {
    // Round 1's minimalist leftovers: deep indigo eyebrow/badge chips
    // and sage muted text. Neither hex may appear anywhere in the skin
    // (the sovereignty guard re-pins to the evergreen defaults and never
    // used them either — the guard keeps its own --indigo token).
    expect(css).not.toContain("#3730a3");
    expect(css).not.toContain("#55665a");
    expect(token("vs-soft-link")).toBe("#8c2434");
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
    // Verified green (Dec 7 vibe pass, worker 3): one token, AA on
    // cream — the old bright-green literal was 2.22:1 as text.
    expect(token("vs-verified")).toBe("#047857");
    expect(contrast(token("vs-verified"), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("star fills read on the bright sky (non-text, 3:1)", () => {
    const bg = token("bg");
    expect(contrast("#b45309", bg)).toBeGreaterThanOrEqual(3);
    expect(contrast("#1e7a4e", bg)).toBeGreaterThanOrEqual(3);
  });

  it("sovereignty guard still re-pins blockpages to the evergreen defaults", () => {
    const guard = sovereignBlock();
    const guardToken = (name: string): string => {
      const m = guard.match(new RegExp(`--${name}:\\s*([^;]+);`));
      if (!m) throw new Error(`token --${name} not found in sovereignty guard`);
      return (m[1] ?? "").trim();
    };
    // Dec 7 2026 vibe pass: the guard used to re-pin to the dark violet
    // defaults (#090b12 / #fff / #cfc2ff / #ffe1a1 / #7cfc9a). The
    // evergreen shell is warm commons, so the guard now mirrors the
    // evergreen :root — violet chrome inside blockpages is the bug this
    // pins against. The page's own visuals still come from --pv-*.
    expect(guardToken("bg")).toBe("#f7efdd");
    expect(guardToken("text")).toBe("#17301f");
    expect(guardToken("vs-soft-link")).toBe("#8c2434");
    expect(guardToken("vs-gold-strong")).toBe("#92400e");
    expect(guardToken("vs-live-ok")).toBe("#166534");
    expect(guardToken("vs-glass")).toBe("rgba(255, 253, 248, 0.72)");
    // The guard's evergreen values still pass AA on cream (same values
    // the seasonal block proves above).
    expect(contrast(guardToken("vs-soft-link"), guardToken("bg"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(guardToken("vs-gold-strong"), guardToken("bg"))).toBeGreaterThanOrEqual(4.5);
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
    // Round 2: the non-purchased chip is bronze, not indigo.
    expect(css).toContain("color: #755a1d !important");
    // Both override colors pass AA on the cream background.
    const bg = token("bg");
    expect(contrast("#92400e", bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#755a1d", bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("christmas hero eyebrow (Dec 6 2026 — phone-check catch)", () => {
  it("deepens the kicker text so it reads on cream", () => {
    const i = css.indexOf('html[data-season="christmas"] .vs-eyebrow');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, i + 400);
    // Round 2: deep cranberry, not indigo.
    expect(block).toContain("color: #8c2434");
    expect(contrast("#8c2434", token("bg"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("christmas footer tree row (Dec 6 2026 round 2 — redo, not removal)", () => {
  it("is a lush layered tree row, not the flat pine strip", () => {
    const i = css.indexOf('[data-season-page="home"] body::before');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, i + 6000);
    // Layered greens + gold star + cranberry baubles + gold garland.
    expect(block).toContain("%2317301f");
    expect(block).toContain("%23177245");
    expect(block).toContain("%23d4af37");
    expect(block).toContain("%238c2434");
    expect(block).toContain("%23c9a24b");
    expect(block).toContain("460px 110px repeat-x");
    // The sky survives behind the strip.
    expect(block).toContain("var(--xmas-sky)");
  });
});

describe("christmas splash tree + presents (Dec 6 2026 round 2)", () => {
  it("styles the presents row with 44px tap targets and a visible focus ring", () => {
    expect(css).toContain(".xmas-presents");
    expect(css).toContain(".xmas-present");
    expect(css).toContain("min-width: 44px");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain(".xmas-present:focus-visible");
    expect(css).toContain("outline: 3px solid #92400e");
  });

  it("gives the tree lights a staggered warm-white twinkle, static on reduced motion", () => {
    expect(css).toContain("@keyframes xmasTreeTwinkle");
    expect(css).toContain(".xmas-tree-g2");
    expect(css).toContain(".xmas-tree-g3");
    expect(css).toContain("animation-delay: -0.9s");
    const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".xmas-tree-light");
    expect(reduced).toContain("animation: none");
  });

  it("reserves the decorative faces for greeting/caption only", () => {
    expect(css).toContain(".xmas-script");
    expect(css).toContain("var(--font-xmas-script");
    expect(css).toContain(".xmas-presents-caption");
    expect(css).toContain("var(--font-xmas-display");
  });

  it("keeps snow above the splash but below toasts and sheets", () => {
    // .xmas-snow z-index 60 beats the splash's 59 (Splash.tsx) and
    // stays below toasts (90) and the sheet backdrop (100) in
    // globals.css — flakes drift over the landing overlay without ever
    // covering an interactive overlay.
    const snow = css.slice(css.indexOf(".xmas-snow"), css.indexOf(".xmas-snow") + 300);
    expect(snow).toContain("z-index: 60");
  });
});

describe("christmas Danny's Vision night (Dec 6 2026 — godseye background)", () => {
  /** The .dv-page override block (no nested braces inside). */
  function dvPageBlock(): string {
    const i = css.indexOf('html[data-season="christmas"] .dv-page {');
    if (i < 0) throw new Error("godseye .dv-page override not found in christmas.css");
    return css.slice(i, css.indexOf("}", i));
  }

  it("re-skins the Vision page's own dark sky, scoped to the season", () => {
    expect(css).toContain('html[data-season="christmas"] .dv-scope');
    expect(css).toContain('html[data-season="christmas"] .dv-page');
    expect(css).toContain('html[data-season="christmas"] .dv-rain-sky');
  });

  it("stays a night: deep pine-black base, so the constellation keeps its contrast", () => {
    const block = dvPageBlock();
    expect(block).toContain("#06110c");
    expect(luminance("#06110c")).toBeLessThan(0.05);
    // The bright shell never leaks in: no cream base on this page.
    expect(block).not.toContain("#f7efdd");
  });

  it("is a Christmas night: candle-glow horizon, cranberry ember, ornament stars", () => {
    const block = dvPageBlock();
    // Warm gold horizon at the foot + cranberry ember glow.
    expect(block).toContain("rgba(255, 217, 122, 0.16)");
    expect(block).toContain("rgba(140, 36, 52, 0.22)");
    // Pine depth at the top + the engine's teal heart kept.
    expect(block).toContain("rgba(23, 114, 69, 0.22)");
    expect(block).toContain("rgba(13, 60, 54, 0.35)");
    // Ornament stars: gold + cranberry dots among the white starfield.
    expect(block).toContain("rgba(255, 217, 122, 0.7)");
    expect(block).toContain("rgba(212, 175, 55, 0.65)");
    expect(block).toContain("rgba(140, 36, 52, 0.75)");
  });

  it("keeps every Vision text color AA on the night (no gold as text)", () => {
    const night = "#06110c";
    // Body copy, accent title, muted labels — all from dannys-vision.css.
    expect(contrast("#e8f4f1", night)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#2dd4bf", night)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#8aa5a1", night)).toBeGreaterThanOrEqual(4.5);
    // Gold lives in glows and dots only — never a text color here.
    expect(dvPageBlock()).not.toMatch(/color\s*:/);
  });

  it("re-inks the rain sky panel to the same pine night", () => {
    const i = css.indexOf('html[data-season="christmas"] .dv-rain-sky');
    expect(i).toBeGreaterThan(-1);
    const block = css.slice(i, css.indexOf("}", i));
    expect(block).toContain("#06110c");
    expect(block).toContain("rgba(255, 217, 122, 0.14)");
  });
});
