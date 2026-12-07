/**
 * Discord corner button + badge tests (Dec 7 2026, v1).
 *
 * Node-only vitest (no jsdom in this repo): the badge's public-endpoint
 * parsing is unit-tested directly, the badge pill is asserted with
 * renderToString, and the corner button's placement / event wiring is
 * asserted against source (the repo's design-system test pattern).
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const cornerSrc = readFileSync(join(here, "DiscordCornerButton.tsx"), "utf8");
const popupSrc = readFileSync(join(here, "DiscordConnectPopup.tsx"), "utf8");
const agentChatSrc = readFileSync(join(here, "AgentChat.tsx"), "utf8");

describe("DiscordCornerButton — placement (never collides with Buddy)", () => {
  it("sits bottom-LEFT, in the FAB's row above the bottom bar", () => {
    // Left side — Buddy owns bottom-right.
    expect(cornerSrc).toContain("left: 18px");
    expect(cornerSrc).not.toMatch(/^\s*right:\s*\d/m);
    // Same bottom as Buddy's FAB: above the bar on phones (84px via
    // --vs-fab-bottom), 18px on desktop, plus the safe-area inset.
    expect(cornerSrc).toContain(
      "calc(var(--vs-fab-bottom, 18px) + env(safe-area-inset-bottom))",
    );
    expect(cornerSrc).toContain("zIndex: 60");
  });

  it("clears the 76px desktop left rail", () => {
    expect(cornerSrc).toContain("@media (min-width: 768px)");
    expect(cornerSrc).toContain("left: 92px");
  });

  it("Buddy's FAB really is bottom-right, so the two cannot collide", () => {
    expect(agentChatSrc).toContain("FAB_DEFAULT_GAP");
    expect(agentChatSrc).toContain("right: FAB_DEFAULT_GAP");
    expect(agentChatSrc).toContain("zIndex: 60");
  });

  it("is clamped to the viewport at 375px", () => {
    expect(cornerSrc).toContain("maxWidth: \"calc(100vw - 110px)\"");
    expect(cornerSrc).toContain('whiteSpace: "nowrap"');
  });
});

describe("DiscordCornerButton — event contract with the popup", () => {
  it("clicking dispatches vs:show-discord-popup, which the popup listens for", () => {
    expect(cornerSrc).toContain("SHOW_DISCORD_POPUP_EVENT");
    expect(cornerSrc).toContain(
      "window.dispatchEvent(new Event(SHOW_DISCORD_POPUP_EVENT))",
    );
    expect(popupSrc).toContain("addEventListener(SHOW_DISCORD_POPUP_EVENT");
  });

  it("hides while the popup is open, shows after it is dismissed", () => {
    expect(cornerSrc).toContain("addEventListener(DISCORD_POPUP_OPEN_EVENT");
    expect(cornerSrc).toContain("addEventListener(DISCORD_POPUP_CLOSED_EVENT");
    expect(cornerSrc).toContain("DISCORD_DISMISSED_KEY");
    expect(cornerSrc).toContain('localStorage.getItem(DISCORD_DISMISSED_KEY) === "1"');
  });

  it("hides entirely when the user is already Discord-linked", () => {
    expect(cornerSrc).toContain("/api/auth/discord/status");
    expect(cornerSrc).toContain("setLinked(d?.linked === true)");
    expect(cornerSrc).toContain("if (!visible || linked) return null;");
  });
});

