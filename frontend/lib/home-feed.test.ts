/**
 * Home routing (D1′ — Dec 10 2026, the feed is the front door): the
 * homepage IS the landing now — signed-out visitors land on the
 * feed-leading homepage, signed-in users keep their Following digest
 * (+ Everyone tab). Classic ?view=landing retired Dec 11 2026.
 * Fail-before: any of these matrix rows failing means the gate sends
 * the wrong audience to the wrong home.
 */
import { describe, expect, it } from "vitest";
import { resolveHomeView } from "./home-feed";

describe("resolveHomeView", () => {
  it("sends signed-in users to the feed", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true }),
    ).toBe("feed");
  });

  it("sends signed-out visitors to the feed-leading homepage", () => {
    for (const status of ["anonymous", "connected"]) {
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: false }),
      ).toBe("home");
    }
  });

  it("never flashes either home while the session is restoring", () => {
    for (const status of ["loading", "signing"]) {
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: false }),
      ).toBe("loading");
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: true }),
      ).toBe("loading");
    }
  });


  it("signed-in/out split holds (classic view retired Dec 11 2026)", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true }),
    ).toBe("feed");
    expect(
      resolveHomeView({ sessionStatus: "anonymous", isAuthenticated: false }),
    ).toBe("home");
  });
});
