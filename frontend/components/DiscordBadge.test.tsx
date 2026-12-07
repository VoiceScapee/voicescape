/**
 * Discord badge tests (Dec 7 2026, v1).
 *
 * Node-only vitest (no jsdom in this repo): the badge's public-endpoint
 * parsing is unit-tested directly and the pill is asserted with
 * renderToString (the repo's design-system test pattern).
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import DiscordBadge, {
  DiscordBadgeContent,
  parseDiscordPublic,
} from "@/components/DiscordBadge";

const here = dirname(fileURLToPath(import.meta.url));
const badgeSrc = readFileSync(join(here, "DiscordBadge.tsx"), "utf8");
const rendererSrc = readFileSync(join(here, "PageRenderer.tsx"), "utf8");

describe("parseDiscordPublic — the badge only renders when linked", () => {
  it("returns null when the endpoint says unlinked", () => {
    expect(parseDiscordPublic({ ok: true, linked: false, discord: null })).toBeNull();
  });

  it("returns null for malformed / missing data — never a guess", () => {
    expect(parseDiscordPublic(null)).toBeNull();
    expect(parseDiscordPublic({})).toBeNull();
    expect(parseDiscordPublic({ ok: true, linked: true, discord: null })).toBeNull();
    expect(parseDiscordPublic({ ok: true, linked: true, discord: {} })).toBeNull();
    expect(parseDiscordPublic("nope")).toBeNull();
  });

  it("returns the identity when linked", () => {
    expect(
      parseDiscordPublic({
        ok: true,
        linked: true,
        discord: { username: "danny", avatarUrl: "https://cdn.example/a.png" },
      }),
    ).toEqual({ username: "danny", avatarUrl: "https://cdn.example/a.png" });
    expect(
      parseDiscordPublic({
        ok: true,
        linked: true,
        discord: { username: "danny", avatarUrl: null },
      }),
    ).toEqual({ username: "danny", avatarUrl: null });
  });
});

describe("DiscordBadge — rendering", () => {
  it("renders nothing server-side (the fetch runs in an effect, fail silent)", () => {
    expect(renderToString(<DiscordBadge username="danny" />)).toBe("");
    expect(badgeSrc).toContain("/api/auth/discord/public?username=");
    expect(badgeSrc).toContain("setDiscord(parseDiscordPublic(d))");
    expect(badgeSrc).toContain("if (!discord) return null;");
  });

  it("renders avatar + username + verified mark when linked", () => {
    const html = renderToString(
      <DiscordBadgeContent
        discord={{ username: "danny", avatarUrl: "https://cdn.example/a.png" }}
      />,
    );
    expect(html).toContain("https://cdn.example/a.png");
    expect(html).toContain("danny");
    expect(html).toContain("✓");
    expect(html).toContain("Discord verified: danny");
  });

  it("falls back to an initial when there is no avatar", () => {
    const html = renderToString(
      <DiscordBadgeContent discord={{ username: "danny", avatarUrl: null }} />,
    );
    expect(html).toContain(">D<");
    expect(html).toContain("danny");
  });

  it("is mounted in the hero badge row, on the canonical username", () => {
    expect(rendererSrc).toContain('import DiscordBadge from "@/components/DiscordBadge"');
    expect(rendererSrc).toContain("<DiscordBadge username={tipName} />");
    // The hero badge row is where FounderBadge / HolidayBadgesRow live.
    const heroAt = rendererSrc.indexOf('case "hero"');
    const badgeAt = rendererSrc.indexOf("<DiscordBadge username={tipName} />");
    expect(badgeAt).toBeGreaterThan(heroAt);
    expect(rendererSrc.indexOf("<FounderBadge />")).toBeGreaterThan(heroAt);
  });
});
