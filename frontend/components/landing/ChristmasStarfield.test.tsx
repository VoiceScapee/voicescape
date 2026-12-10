/**
 * ChristmasStarfield tests (Christmas, Dec 6 2026): the projection is
 * pure and unit-tested; the component itself is covered by source
 * assertions (repo convention — no jsdom in this suite).
 *
 * The bar: every star is a real agent or page. No fake stars, no
 * placeholder agents, no star for a row without a username, and a
 * failed directory read renders nothing.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { BRANDON_STAR, MAX_DIRECTORY_STARS, projectStars } from "./ChristmasStarfield";

const here = dirname(fileURLToPath(import.meta.url));
const starfieldSrc = readFileSync(join(here, "ChristmasStarfield.tsx"), "utf8");
// Phase 1A (Dec 9 2026): the landing moved here, unchanged — the root
// page is just the home gate now.
const homeSrc = readFileSync(join(here, "LandingHome.tsx"), "utf8");

describe("projectStars", () => {
  it("maps directory rows to stars and appends Brandon last", () => {
    const stars = projectStars([
      { username: "danny_devito", hcs10_verified: true },
      { username: "aswarm-space-steward", hcs10_verified: false },
    ]);
    expect(stars).toHaveLength(3);
    expect(stars[0]).toEqual({
      username: "danny_devito",
      label: "danny_devito — agent",
      verified: true,
    });
    expect(stars[1]?.verified).toBe(false);
    expect(stars[2]).toEqual(BRANDON_STAR);
    expect(BRANDON_STAR.username).toBe("user-10424063");
    expect(BRANDON_STAR.founder).toBe(true);
  });

  it("caps the directory slice at 8 agents (+ Brandon = 9 stars)", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      username: `agent-${i}`,
      hcs10_verified: false,
    }));
    const stars = projectStars(rows);
    expect(stars).toHaveLength(MAX_DIRECTORY_STARS + 1);
    expect(stars.at(-1)).toEqual(BRANDON_STAR);
  });

  it("drops rows without a username and renders nothing when none are usable", () => {
    expect(projectStars([{ username: "" }, { hcs10_verified: true }, {}])).toEqual([]);
    expect(projectStars([])).toEqual([]);
  });
});

describe("ChristmasStarfield component", () => {
  it("reads the real directory (never newest pages) and renders nothing on failure", () => {
    expect(starfieldSrc).toContain('"/api/agents/search?q=&limit=20"');
    expect(starfieldSrc).toContain("if (!res.ok) return;");
    expect(starfieldSrc).toContain("data.ok !== true");
    expect(starfieldSrc).not.toContain("FreshBlockpages");
    expect(starfieldSrc).not.toContain("newest");
  });

  it("is season-gated and lazy-mounted, with real links and 44px targets", () => {
    expect(starfieldSrc).toContain("isSeasonActive()");
    expect(starfieldSrc).toContain("IntersectionObserver");
    expect(starfieldSrc).toContain("href={`/${star.username}`}");
    expect(starfieldSrc).toContain("width: 44");
    expect(starfieldSrc).toContain("height: 44");
    expect(starfieldSrc).toContain('aria-label={star.label}');
  });

  it("sits behind content and never covers text", () => {
    expect(starfieldSrc).toContain("zIndex: -1");
    expect(starfieldSrc).toContain('pointerEvents: "none"');
    expect(starfieldSrc).toContain('pointerEvents: "auto"');
  });

  it("mounts on the homepage only", () => {
    expect(homeSrc).toContain("ChristmasStarfield");
    expect(homeSrc).toContain("import ChristmasStarfield");
  });
});
