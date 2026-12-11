/**
 * HomeGate (D1′ — Dec 10 2026, the feed is the front door) — source
 * assertions, repo convention. The routing rule itself is covered by
 * the pure lib/home-feed tests; this file pins the wiring: the gate
 * reads the session, renders the feed (Following digest + Everyone
 * tab) for signed-in users, the feed-leading homepage for visitors,
 * the classic landing behind ?view=landing, and always offers the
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

  it("renders the Following feed for signed-in users, with an Everyone tab", () => {
    expect(gateSrc).toContain("FollowingDigest");
    expect(gateSrc).toContain("EveryoneFeed");
    expect(gateSrc).toContain('view === "feed"');
    expect(gateSrc).toContain('tab === "following"');
    expect(gateSrc).toContain('tab === "everyone"');
    expect(gateSrc).toContain("everyone.tabFollowing");
    expect(gateSrc).toContain("everyone.tabEveryone");
  });

  it("renders the feed-leading homepage for visitors", () => {
    expect(gateSrc).toContain('view === "home"');
    expect(gateSrc).toContain("LandingHome");
  });

  it("renders the classic landing behind ?view=landing and offers the way back", () => {
    expect(gateSrc).toContain("landing");
    expect(gateSrc).toContain("/?view=landing");
    expect(gateSrc).toContain("See the welcome page");
    expect(pageSrc).toContain('variant="classic"');
  });

  it("while the session restores it shows the public first-screen shell, never a signed-in view", () => {
    expect(gateSrc).toContain('view === "loading"');
    expect(gateSrc).toContain("aria-busy");
    expect(gateSrc).toContain("firstScreen");
  });

  it("renders the server first screen while loading — never a bare Loading line as the only content", () => {
    expect(gateSrc).toContain("firstScreen: ReactNode");
    expect(gateSrc).toContain("{firstScreen}");
    expect(gateSrc).not.toContain("Loading…");
  });

  it("the root page is just the gate over the untouched landing", () => {
    expect(pageSrc).toContain("HomeGate");
    expect(pageSrc).toContain("LandingHome");
    expect(landingSrc).toContain("Voicescape");
    expect(landingSrc).toContain("NewYearCountdown");
  });
});
