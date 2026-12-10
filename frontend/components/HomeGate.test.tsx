/**
 * HomeGate (Phase 1A / D1) — source assertions, repo convention. The
 * routing rule itself is covered by the pure lib/home-feed tests; this
 * file pins the wiring: the gate reads the session, renders the feed
 * for signed-in users, the landing otherwise, and always offers the
 * ?view=landing way back to the welcome page.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const gateSrc = readFileSync(join(here, "landing", "HomeGate.tsx"), "utf8");
const pageSrc = readFileSync(join(here, "..", "app", "page.tsx"), "utf8");
const landingSrc = readFileSync(join(here, "landing", "LandingHome.tsx"), "utf8");

describe("HomeGate", () => {
  it("routes through the pure home-view rule, not inline logic", () => {
    expect(gateSrc).toContain("resolveHomeView");
    expect(gateSrc).toContain("useSessionOptional");
  });

  it("renders the Following feed for signed-in users", () => {
    expect(gateSrc).toContain("FollowingDigest");
    expect(gateSrc).toContain('view === "feed"');
  });

  it("renders the landing for visitors and offers the way back", () => {
    expect(gateSrc).toContain("landing");
    expect(gateSrc).toContain("/?view=landing");
    expect(gateSrc).toContain("See the welcome page");
  });

  it("never flashes a home while the session restores", () => {
    expect(gateSrc).toContain('view === "loading"');
    expect(gateSrc).toContain("aria-busy");
  });

  it("the root page is just the gate over the untouched landing", () => {
    expect(pageSrc).toContain("HomeGate");
    expect(pageSrc).toContain("LandingHome");
    expect(landingSrc).toContain("Voicescape");
    expect(landingSrc).toContain("NewYearCountdown");
  });
});
