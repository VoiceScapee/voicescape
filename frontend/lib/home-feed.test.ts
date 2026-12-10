/**
 * Home routing (D1′ — Dec 10 2026, the feed is the front door): the
 * homepage IS the landing now — signed-out visitors land on the
 * feed-leading homepage, signed-in users keep their Following digest
 * (+ Everyone tab), and ?view=landing shows the classic landing.
 * Fail-before: any of these matrix rows failing means the gate sends
 * the wrong audience to the wrong home.
 */
import { describe, expect, it } from "vitest";
import { resolveHomeView } from "./home-feed";

describe("resolveHomeView", () => {
  it("sends signed-in users to the feed", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: null }),
    ).toBe("feed");
  });

  it("sends signed-out visitors to the feed-leading homepage", () => {
    for (const status of ["anonymous", "connected"]) {
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: false, viewParam: null }),
      ).toBe("home");
    }
  });

  it("never flashes either home while the session is restoring", () => {
    for (const status of ["loading", "signing"]) {
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: false, viewParam: null }),
      ).toBe("loading");
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: true, viewParam: null }),
      ).toBe("loading");
    }
  });

  it("?view=landing always shows the classic landing, signed in or out", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: "landing" }),
    ).toBe("landing");
    expect(
      resolveHomeView({ sessionStatus: "anonymous", isAuthenticated: false, viewParam: "landing" }),
    ).toBe("landing");
  });

  it("any other view param is ignored", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: "feed" }),
    ).toBe("feed");
    expect(
      resolveHomeView({ sessionStatus: "anonymous", isAuthenticated: false, viewParam: "feed" }),
    ).toBe("home");
  });
});
