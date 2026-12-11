/**
 * nav-destinations — unit tests (nav simplification, Dec 5 2026).
 *
 * C1: the bar shows on the destination roots + Town Hall roots only, and
 * Phase 3 (Dec 11 2026): bottom bar Home/Feed/Office/Messages/Profile.
 * never on immersive detail views. C2: bar ↔ rail mirror (same
 * predicate). C4: the top bar shows everywhere the chrome shows.
 */

import { describe, expect, it } from "vitest";
import {
  destinationFor,
  isBlockpageRoute,
  isNoChromeRoute,
  shouldShowBottomBar,
  shouldShowRail,
  shouldShowTopBar,
} from "./nav-destinations";

describe("nav-destinations", () => {
  it("shows the bar on the destination roots", () => {
    for (const p of ["/", "/explore", "/agents"]) {
      expect(shouldShowBottomBar(p)).toBe(true);
      expect(shouldShowRail(p)).toBe(true);
      expect(shouldShowTopBar(p)).toBe(true);
    }
  });

  it("shows the bar on Town Hall roots but not their detail children (C1)", () => {
    for (const p of ["/forum", "/chat", "/events", "/polls", "/marketplace", "/leaderboard"]) {
      expect(shouldShowBottomBar(p)).toBe(true);
    }
    for (const p of ["/forum/general", "/chat/lobby", "/marketplace/abc", "/chat/room-1"]) {
      expect(shouldShowBottomBar(p)).toBe(false);
      expect(shouldShowTopBar(p)).toBe(true);
    }
  });

  it("hides all chrome on immersive / no-chrome routes (C1)", () => {
    for (const p of [
      "/builder",
      "/builder/abc",
      "/embed",
      "/embed/tip/user-10424063",
      "/admin/errors",
      "/alexa-demo",
      "/c/abc123",
      "/v/abc",
      "/t/abc",
      "/p/abc",
    ]) {
      expect(isNoChromeRoute(p)).toBe(true);
      expect(shouldShowBottomBar(p)).toBe(false);
      expect(shouldShowTopBar(p)).toBe(false);
      expect(destinationFor(p)).toBeNull();
    }
  });

  it("treats single-segment unknown paths as blockpages (C1)", () => {
    expect(isBlockpageRoute("/user-10424063")).toBe(true);
    expect(isBlockpageRoute("/danny/godseye")).toBe(true);
    expect(isBlockpageRoute("/danny")).toBe(true);
    expect(isBlockpageRoute("/agents")).toBe(false);
    expect(isBlockpageRoute("/explore")).toBe(false);
    expect(shouldShowBottomBar("/user-10424063")).toBe(false);
    expect(shouldShowTopBar("/user-10424063")).toBe(false);
    // /console is a static route, not a blockpage — top bar shows.
    expect(isBlockpageRoute("/console")).toBe(false);
    expect(shouldShowTopBar("/console")).toBe(true);
  });

  it("Phase 3: bar shows on Messages/Profile/Following roots too", () => {
    for (const p of ["/messages", "/account", "/following"]) {
      expect(shouldShowBottomBar(p)).toBe(true);
    }
  });

  it("hides the bar on secondary routes but keeps the top bar", () => {
    for (const p of ["/console", "/intros", "/terms", "/agents/hire"]) {
      expect(shouldShowBottomBar(p)).toBe(false);
      expect(shouldShowTopBar(p)).toBe(true);
    }
  });

  it("maps routes to the active destination for the M3 pill (C2)", () => {
    expect(destinationFor("/")).toBe("home");
    expect(destinationFor("/explore")).toBe("explore");
    expect(destinationFor("/agents")).toBe("agents");
    expect(destinationFor("/agents/hire")).toBe("agents");
    // /builder is immersive (no chrome, C1) — no pill, even though the
    // Create sheet is how you get there.
    expect(destinationFor("/builder")).toBeNull();
    expect(destinationFor("/forum")).toBe("more");
    expect(destinationFor("/messages")).toBe("messages");
    expect(destinationFor("/account")).toBe("profile");
    expect(destinationFor("/following")).toBe("feed");
    expect(destinationFor("/terms")).toBe("more");
    expect(destinationFor("/user-10424063")).toBeNull();
  });

  it("rail mirrors the bar exactly (C2)", () => {
    const routes = [
      "/",
      "/explore",
      "/agents",
      "/forum",
      "/forum/x",
      "/messages",
      "/builder",
      "/user-10424063",
      "/embed",
      "/console",
    ];
    for (const r of routes) {
      expect(shouldShowRail(r)).toBe(shouldShowBottomBar(r));
    }
  });
});
