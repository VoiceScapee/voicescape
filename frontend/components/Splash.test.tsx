/**
 * Splash behavior regression tests (source assertions, mirroring the
 * design-system test pattern).
 *
 * The splash is a FIXED full-viewport overlay — not a scrollable part of
 * the landing flow:
 *   - it renders as a fixed overlay that locks page scroll while up
 *   - no scroll cue invites users down; the landing is unreachable until Enter
 *   - only an explicit Enter click dismisses it (no auto-dismiss timer)
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const splash = readFileSync(join(here, "Splash.tsx"), "utf8");

describe("splash scroll behavior", () => {
  it("renders as a fixed overlay covering the viewport", () => {
    expect(splash).toMatch(/position:\s*["']?fixed["']?/);
    expect(splash).toMatch(/inset:\s*0/);
  });

  it("locks page scroll while the splash is up and releases it on enter", () => {
    expect(splash).toMatch(/document\.body\.style\.overflow\s*=\s*["']hidden["']/);
    // cleanup restores the previous overflow value
    expect(splash).toMatch(/document\.body\.style\.overflow\s*=\s*prev/);
  });

  it("offers no scroll cue into the landing content", () => {
    expect(splash).not.toContain("IconChevronDown");
  });

  it("dismisses only on explicit user action — Enter or a present tap, no auto-dismiss timer", () => {
    expect(splash).toContain("vs_splash_entered");
    expect(splash).toContain("setEntered(true)");
    // Round 3: a present tap is an explicit exit exactly like Enter —
    // the splash lifts synchronously so the destination (or its loading
    // state on a slow route) is visible at once.
    expect(splash).toContain("dismissSplash");
    expect(splash).toContain("onNavigate={dismissSplash}");
    expect(splash).not.toContain("setTimeout");
    expect(splash).not.toContain("setInterval");
  });

  it("uses the approved logo lockup, not the stale banner asset", () => {
    expect(splash).toContain("/voicescape-logo-splash.webp");
    expect(splash).not.toContain("voicescape-banner");
  });

  it("keeps the splash alive: logo pulses and has no baked-in background box", () => {
    // pulsing wrapper class drives the breathing scale/glow animation
    expect(splash).toContain("vs-anim-logo");
    // transparent asset — no screen-blend hack, no visible banner box
    expect(splash).not.toContain("mixBlendMode");
  });

  it("is a brand interstitial, not a second homepage: logo + tagline + Enter only", () => {
    // One homepage: the value proposition lives on the landing page.
    // The splash carries the brand moment — no competing pitch.
    expect(splash).toContain("splash.tagline");
    expect(splash).toContain("splash.enter");
    expect(splash).not.toContain("splash.eyebrow");
    expect(splash).not.toContain("splash.sub");
    expect(splash).not.toContain("splash.poweredBy");
    expect(splash).not.toContain("splash.hederaSpecs");
  });

  it("makes the first impression pop: sound ripples, glowing CTA", () => {
    expect(splash).toContain("vs-anim-ripple");
    expect(splash).toContain("vs-anim-cta-glow");
  });
});

describe("splash snow stacking (Dec 6 2026 round 2)", () => {
  it("sits below the snowfall layer so flakes drift over the landing page", () => {
    const css = readFileSync(join(here, "..", "app", "seasons", "christmas.css"), "utf8");
    const splashZ = Number((splash.match(/zIndex:\s*(\d+)/) ?? [])[1]);
    const snowZ = Number((css.match(/\.xmas-snow\s*\{[^}]*z-index:\s*(\d+)/) ?? [])[1]);
    expect(splashZ).toBe(59);
    expect(snowZ).toBe(60);
    expect(snowZ).toBeGreaterThan(splashZ);
    // Still below toasts (90) and the More/Create sheets (100).
    const globals = readFileSync(join(here, "..", "app", "globals.css"), "utf8");
    expect(globals).toContain("z-index: 90");
    expect(globals).toContain("z-index: 100");
  });
});

describe("splash Christmas tree + presents (Dec 6 2026 round 2)", () => {
  it("grows the tree only while the season is live", () => {
    expect(splash).toContain("isSeasonActive()");
    expect(splash).toContain("ChristmasTree");
    expect(splash).toContain("SplashPresents");
    // Tree below the Enter button, flexed to the viewport.
    expect(splash).toContain("100dvh");
  });

  it("countdown sits above the tree (Dec 7 2026 — Brandon: clock above the tree)", () => {
    const clockAt = splash.indexOf("<NewYearCountdown compact />");
    const treeAt = splash.indexOf("<ChristmasTree />");
    const presentsAt = splash.indexOf("<SplashPresents");
    expect(clockAt).toBeGreaterThan(-1);
    expect(treeAt).toBeGreaterThan(-1);
    expect(presentsAt).toBeGreaterThan(-1);
    // Visual order: countdown, then tree, then presents.
    expect(clockAt).toBeLessThan(treeAt);
    expect(treeAt).toBeLessThan(presentsAt);
  });
});

describe("splash hero image sizing (Dec 9 2026 human polish)", () => {
  it("sets sizes so a 375px phone does not fetch the 1920w variant", () => {
    expect(splash).toContain('sizes="(max-width: 600px) 72vw, 560px"');
    // The lockup renders at min(560px, 72vw) — sizes must match that.
    expect(splash).toContain('width: "min(560px, 72vw)"');
  });
});

describe("splash way back (Dec 6 2026 — Brandon: no way to get back)", () => {
  it("listens for the footer button's event and clears the entered flag", () => {
    expect(splash).toContain("SHOW_SPLASH_EVENT");
    expect(splash).toContain("vs:show-splash");
    expect(splash).toContain("addEventListener(SHOW_SPLASH_EVENT");
    expect(splash).toContain("localStorage.removeItem(ENTERED_KEY)");
    expect(splash).toContain("setEntered(false)");
    // The listener is removed on unmount.
    expect(splash).toContain("removeEventListener(SHOW_SPLASH_EVENT");
  });

  it("re-opens only while the season is live", () => {
    expect(splash).toMatch(/showAgain[\s\S]*?isSeasonActive\(\)/);
  });

  it("the footer carries the way back — same row as the other footer links", () => {
    // Phase 1A (Dec 9 2026): the landing moved to LandingHome.tsx,
    // unchanged — the root page is just the home gate now.
    const page = readFileSync(join(here, "landing", "LandingHome.tsx"), "utf8");
    expect(page).toContain("SplashReturnLink");
    // No new nav destination: the control lives in the landing footer,
    // not in the nav shell.
    const navShell = readFileSync(join(here, "NavShell.tsx"), "utf8");
    expect(navShell).not.toContain("SplashReturnLink");
    expect(navShell).not.toContain("SHOW_SPLASH_EVENT");
  });
});
