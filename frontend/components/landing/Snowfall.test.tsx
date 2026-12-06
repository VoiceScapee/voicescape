import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Snowfall component — source assertions (repo convention): the layer is
// deterministic (no Math.random → no hydration mismatch), decorative
// only (aria-hidden), and mounted in the root layout so the Christmas
// CSS gate (html[data-season="christmas"]) controls its visibility.

const src = readFileSync(new URL("./Snowfall.tsx", import.meta.url), "utf8");
const layout = readFileSync(new URL("../../app/layout.tsx", import.meta.url), "utf8");

describe("Snowfall — deterministic Christmas snow (Dec 6 2026)", () => {
  it("renders 30 flakes, positions derived from the index, never random", () => {
    expect(src).toContain("FLAKE_COUNT = 30");
    expect(src).not.toContain("Math.random");
    expect(src).toContain("i % 3");
    expect(src).toContain("animationDuration");
    expect(src).toContain("animationDelay");
  });

  it("is pure decoration: aria-hidden, pointer-events handled in CSS", () => {
    expect(src).toContain('aria-hidden="true"');
    expect(src).toContain('className="xmas-snow"');
    expect(src).toContain('className="xmas-flake"');
  });

  it("is mounted in the root layout next to SeasonalTheme", () => {
    expect(layout).toContain('import Snowfall from "@/components/landing/Snowfall"');
    expect(layout).toContain("<Snowfall />");
  });
});
