/**
 * Discord-connect popup behavior tests (Dec 7 2026, v1).
 *
 * Node-only vitest (no jsdom in this repo): the dialog markup is
 * asserted with renderToString, the pure state helpers are unit-tested
 * directly, and the event / storage wiring is asserted against source
 * (the repo's design-system test pattern — see Splash.test.tsx).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// lib/session pulls in @simplewebauthn/browser (not installed in this
// worktree's node_modules) — mock it like FollowingDigest.test.tsx does.
// The dialog tests never touch the session; the container wiring is
// covered by source assertions below.
vi.mock("@/lib/session", () => ({
  useSession: () => ({
    status: "signed-out",
    session: null,
    isAuthenticated: false,
    authHeader: () => ({}),
  }),
}));

import {
  DiscordPopupDialog,
  DISCORD_DISMISS_URL,
  DISCORD_INVITE_URL,
  DISCORD_LOGIN_URL,
  DISCORD_STATUS_URL,
  SHOW_DISCORD_POPUP_EVENT,
  discordStateFromSearch,
  shouldShowDiscordInvite,
  wrapTabIndex,
} from "@/components/DiscordConnectPopup";

const here = dirname(fileURLToPath(import.meta.url));
const popupSrc = readFileSync(join(here, "DiscordConnectPopup.tsx"), "utf8");
const splashSrc = readFileSync(join(here, "Splash.tsx"), "utf8");
// Phase 1A (Dec 9 2026): the landing moved to LandingHome.tsx,
// unchanged — the root page is just the home gate now.
const pageSrc = readFileSync(join(here, "landing", "LandingHome.tsx"), "utf8");

const noop = () => {};

describe("discordStateFromSearch — OAuth callback states", () => {
  it("maps the three callback values", () => {
    expect(discordStateFromSearch("?discord=connected")).toBe("connected");
    expect(discordStateFromSearch("?discord=pending")).toBe("pending");
    expect(discordStateFromSearch("?discord=error")).toBe("error");
  });

  it("returns null for anything else — no callback, unknown value, junk", () => {
    expect(discordStateFromSearch("")).toBeNull();
    expect(discordStateFromSearch("?discord=invite")).toBeNull();
    expect(discordStateFromSearch("?foo=bar")).toBeNull();
    expect(discordStateFromSearch("?discord=error&reason=denied")).toBe("error");
  });
});

describe("shouldShowDiscordInvite — once per visitor", () => {
  const base = {
    splashGone: true,
    dismissed: false,
    linked: false,
    serverDismissed: false,
    signedInOrPublished: true,
  };
  it("shows after the splash is gone once signed in or published", () => {
    expect(shouldShowDiscordInvite(base)).toBe(true);
  });
  it("never shows before the splash is gone", () => {
    expect(shouldShowDiscordInvite({ ...base, splashGone: false })).toBe(false);
  });
  it("never shows again once dismissed (local or server)", () => {
    expect(shouldShowDiscordInvite({ ...base, dismissed: true })).toBe(false);
    expect(shouldShowDiscordInvite({ ...base, serverDismissed: true })).toBe(false);
  });
  it("waits until sign-in or first publish (Dec 11 2026 deferral)", () => {
    expect(shouldShowDiscordInvite({ ...base, signedInOrPublished: false })).toBe(false);
  });
  it("never shows when already Discord-linked", () => {
    expect(shouldShowDiscordInvite({ ...base, linked: true })).toBe(false);
  });
});

describe("DiscordPopupDialog — invite state (exact brief copy)", () => {
  const html = renderToString(
    <DiscordPopupDialog state="invite" onDismiss={noop} onConnect={noop} />,
  );

  it("is an accessible modal at z-index 70 (splash 59, bottom bar 50, toasts 90)", () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("z-index:70");
  });

  it("fits a 375px viewport: capped width, capped height, safe-area padding", () => {
    expect(html).toContain("min(440px, calc(100vw - 32px))");
    expect(html).toContain("calc(100dvh - 32px - env(safe-area-inset-bottom))");
    expect(html).toContain("env(safe-area-inset-bottom)");
  });

  it("uses the exact title, body and button copy", () => {
    expect(html).toContain("JOIN OUR DISCORD");
    expect(html).toContain(
      "Get early announcements and a direct line to the team. Connect your Discord to join the Voicescape community.",
    );
    expect(html).toContain("MAYBE NEXT TIME");
    expect(html).toContain("CONNECT DISCORD");
  });

  it("never promises members-only channels — v1 has no bot role work", () => {
    expect(html).not.toContain("members-only");
    expect(popupSrc).not.toContain("members-only");
  });

  it("never presents Discord as a login method", () => {
    expect(html).toContain("Discord is a linked identity, not a way to sign in.");
    expect(html).not.toMatch(/sign in with discord/i);
  });
});

describe("DiscordPopupDialog — callback states", () => {
  it("connected: confirmation + the permanent invite link as a button", () => {
    const html = renderToString(
      <DiscordPopupDialog state="connected" onDismiss={noop} onConnect={noop} />,
    );
    expect(html).toContain("Discord connected");
    expect(html).toContain("Join the server");
    expect(html).toContain(DISCORD_INVITE_URL);
    expect(html).toContain("https://discord.gg/2KGzPduUN5");
  });

  it("pending: exact copy, points at the Account/sign-in entry — no sign-in UI built", () => {
    const html = renderToString(
      <DiscordPopupDialog state="pending" onDismiss={noop} onConnect={noop} />,
    );
    // React SSR escapes the apostrophe as &#x27; — same words, same dash.
    expect(html).toContain(
      "You&#x27;re almost there — sign in to attach your Discord to your Voicescape account",
    );
    expect(html).toContain('href="/account"');
  });

  it("error: short retry state", () => {
    const html = renderToString(
      <DiscordPopupDialog state="error" onDismiss={noop} onConnect={noop} />,
    );
    expect(html).toContain("Something went wrong — try again");
    expect(html).toContain("TRY AGAIN");
    expect(html).toContain("MAYBE NEXT TIME");
  });
});

describe("wrapTabIndex — focus-trap wrap decision (Dec 9 2026 human polish)", () => {
  it("Tab on the last focusable wraps to the first", () => {
    expect(wrapTabIndex(2, 1, false)).toBe(0);
  });

  it("Shift+Tab on the first focusable wraps to the last", () => {
    expect(wrapTabIndex(2, 0, true)).toBe(1);
  });

  it("Tab anywhere else stays put (no wrap)", () => {
    expect(wrapTabIndex(3, 0, false)).toBeNull();
    expect(wrapTabIndex(3, 1, false)).toBeNull();
    expect(wrapTabIndex(3, 1, true)).toBeNull();
    expect(wrapTabIndex(3, 2, true)).toBeNull();
  });

  it("focus outside the dialog enters at the near end", () => {
    expect(wrapTabIndex(2, -1, false)).toBe(0);
    expect(wrapTabIndex(2, -1, true)).toBe(1);
  });

  it("no focusables → no target", () => {
    expect(wrapTabIndex(0, -1, false)).toBeNull();
    expect(wrapTabIndex(0, 0, false)).toBeNull();
  });
});

describe("DiscordPopupDialog — focus trap + focus return (Dec 9 2026 human polish)", () => {
  it("traps Tab inside the dialog via a keydown handler on the dialog", () => {
    expect(popupSrc).toContain("onKeyDown={onDialogKeyDown}");
    expect(popupSrc).toContain('e.key !== "Tab"');
    expect(popupSrc).toContain("wrapTabIndex(");
    expect(popupSrc).toContain("focusableIn(dialogRef.current)");
    // The wrap actually moves focus, not just prevents the default.
    expect(popupSrc).toContain("focusables[target].focus()");
  });

  it("returns focus to the trigger on close", () => {
    // The re-open path captures the trigger before the dialog moves
    // focus to CONNECT; dismiss restores it when still on the page.
    expect(popupSrc).toContain("returnFocusRef");
    expect(popupSrc).toContain("document.activeElement instanceof HTMLElement");
    expect(popupSrc).toContain("trigger.isConnected");
    expect(popupSrc).toContain("trigger.focus()");
  });
});

describe("DiscordConnectPopup — splash gating + wiring (source)", () => {
  it("the splash dispatches the dismissal event from dismissSplash()", () => {
    expect(splashSrc).toContain("SPLASH_DISMISSED_EVENT");
    expect(splashSrc).toContain("vs:splash-dismissed");
    const fn = splashSrc.slice(splashSrc.indexOf("const dismissSplash"));
    expect(fn).toContain('window.dispatchEvent(new Event(SPLASH_DISMISSED_EVENT))');
    // Both exit paths call dismissSplash — Enter and present taps.
    expect(splashSrc).toContain("onNavigate={dismissSplash}");
    expect(splashSrc).toContain("dismissSplash();");
  });

  it("the popup listens for the splash event and checks the entered flag on mount", () => {
    expect(popupSrc).toContain("addEventListener(SPLASH_DISMISSED_EVENT");
    expect(popupSrc).toContain('localStorage.getItem(SPLASH_ENTERED_KEY)');
    expect(popupSrc).toContain('vs_splash_entered');
    // Renders nothing until the splash is gone.
    expect(popupSrc).toContain("if (!visible) return null;");
    expect(popupSrc).toContain("if (!splashGone) return;");
  });

  it("dismiss writes localStorage and POSTs the server dismiss (best effort)", () => {
    expect(popupSrc).toContain('localStorage.setItem(DISCORD_DISMISSED_KEY, "1")');
    expect(popupSrc).toContain(DISCORD_DISMISS_URL);
    expect(popupSrc).toContain("/api/auth/discord/dismiss");
    expect(popupSrc).toContain('method: "POST"');
  });

  it("signed-in state comes from useSession + the status endpoint; linked hides entirely", () => {
    expect(popupSrc).toContain('import { useSession } from "@/lib/session"');
    expect(popupSrc).toContain(DISCORD_STATUS_URL);
    expect(popupSrc).toContain("/api/auth/discord/status");
    expect(popupSrc).toContain("serverState.linked");
    expect(popupSrc).toContain("d.dismissed === true");
  });

  it("CONNECT navigates to the OAuth login URL (plain navigation, no invented endpoint)", () => {
    expect(popupSrc).toContain(DISCORD_LOGIN_URL);
    expect(popupSrc).toContain("/api/auth/discord/login");
    expect(popupSrc).toContain("window.location.href = DISCORD_LOGIN_URL");
  });

  it("Escape dismisses and the CONNECT button is focused on open", () => {
    expect(popupSrc).toContain('"Escape"');
    expect(popupSrc).toContain("primaryRef.current?.focus()");
  });

  it("re-opens on the corner button's event", () => {
    expect(popupSrc).toContain("addEventListener(SHOW_DISCORD_POPUP_EVENT");
    expect(SHOW_DISCORD_POPUP_EVENT).toBe("vs:show-discord-popup");
  });

  it("is mounted on the homepage right after Splash / OnboardingTrigger", () => {
    const splashAt = pageSrc.indexOf("<Splash />");
    const onboardAt = pageSrc.indexOf("<OnboardingTrigger />");
    const popupAt = pageSrc.indexOf("<DiscordConnectPopup />");
    expect(splashAt).toBeGreaterThan(-1);
    expect(onboardAt).toBeGreaterThan(splashAt);
    expect(popupAt).toBeGreaterThan(onboardAt);
    expect(pageSrc).toContain("<DiscordCornerButton />");
  });
});
