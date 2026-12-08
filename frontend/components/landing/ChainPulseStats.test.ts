/**
 * ChainPulseStats component regression tests (source assertions, repo convention).
 *
 * The landing page's community-pulse strip must never show a dash glyph
 * while loading (splash-home plan §5) — a stranger reads "—" as "no
 * data". The static 98% card renders immediately (it needs no fetch),
 * and the hide-on-error contract stays: a failed fetch hides the strip.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "ChainPulseStats.tsx"), "utf8");

describe("ChainPulseStats (landing section)", () => {
  it("renders no dash glyph while loading — skeleton only", () => {
    // Scoped to the quoted string literal: comment prose may contain
    // em-dashes, but no rendered string may be a dash.
    expect(src).not.toContain('"—"');
    expect(src).toContain("vs-anim-shimmer");
  });

  it("the static 98% card never receives a loading state", () => {
    const idx = src.indexOf('value="98%"');
    expect(idx).toBeGreaterThanOrEqual(0);
    const card = src.slice(idx, src.indexOf("/>", idx));
    expect(card).toContain("loading={false}");
  });

  it("hide-on-error stays: a failed fetch hides the strip", () => {
    expect(src).toContain("if (failed) return null;");
  });
});
