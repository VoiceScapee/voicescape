/**
 * SplashReturnLink behavior regression tests (source assertions,
 * mirroring the Splash.test.tsx pattern).
 *
 * The way back to the splash (Dec 6 2026 — Brandon: once dismissed,
 * there was no way to get back to the landing screen):
 *   - lives in the homepage footer, not the nav (no new nav destination)
 *   - is a button that dispatches the splash's re-open event — it does
 *     not navigate anywhere, so it is not a link
 *   - renders nothing once the season ends (runtime check, so a
 *     statically rendered page can't keep it past SEASON_END)
 *   - says what it does in plain words — no "splash" / "replay" jargon
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const link = readFileSync(join(here, "SplashReturnLink.tsx"), "utf8");

describe("splash return link", () => {
  it("dispatches the splash re-open event on tap", () => {
    expect(link).toContain("SHOW_SPLASH_EVENT");
    expect(link).toContain("dispatchEvent(new CustomEvent(SHOW_SPLASH_EVENT))");
  });

  it("is a button, not a navigation link", () => {
    expect(link).toContain("<button");
    expect(link).not.toContain("<Link");
    expect(link).not.toContain("href=");
  });

  it("renders nothing once the season ends — runtime check, not build-time", () => {
    expect(link).toContain("isSeasonActive()");
    expect(link).toContain("if (!seasonal) return null");
  });

  it("says what it does in plain words a human understands", () => {
    expect(link).toContain("See the Christmas tree");
    expect(link).toContain("See the Christmas tree and presents again");
    // The visible label itself carries no jargon — "splash" and
    // "replay" never reach the visitor (they only appear in code
    // comments and identifiers, never in the rendered words).
    const visibleLabel = (link.match(/>\s*🎄 See the Christmas tree\s*</) ?? [])[0] ?? "";
    expect(visibleLabel).not.toMatch(/splash|replay/i);
  });

  it("is styled like the other footer links", () => {
    expect(link).toContain("var(--vs-soft-link)");
    expect(link).toContain('padding: "16px 8px"');
  });

  it("clears the 44px house bar (Dec 9 2026 human polish): 13px type + 16px vertical padding ≈ 47px tall", () => {
    expect(link).toContain("fontSize: 13");
    expect(link).toContain('padding: "16px 8px"');
    // The homepage footer links share the same padding — they moved
    // with the landing to components/landing/LandingHome.tsx when the
    // home gate landed (feed loop part 1, rebase onto master bcd22cd).
    const page = readFileSync(join(here, "LandingHome.tsx"), "utf8");
    expect(page).toContain('padding: "16px 8px"');
    expect(page).not.toContain('padding: "14px 8px"');
  });
});
