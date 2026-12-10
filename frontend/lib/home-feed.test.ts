/**
 * Phase 1A home routing (D1): signed-in home IS the feed; visitors keep
 * the landing. Fail-before: any of these matrix rows failing means the
 * gate sends the wrong audience to the wrong home.
 */
import { describe, expect, it } from "vitest";
import { resolveHomeView } from "./home-feed";

describe("resolveHomeView", () => {
  it("sends signed-in users to the feed", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: null }),
    ).toBe("feed");
  });

  it("keeps the landing for signed-out visitors", () => {
    for (const status of ["anonymous", "connected"]) {
      expect(
        resolveHomeView({ sessionStatus: status, isAuthenticated: false, viewParam: null }),
      ).toBe("landing");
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

  it("?view=landing always shows the landing, even signed in", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: "landing" }),
    ).toBe("landing");
  });

  it("any other view param is ignored", () => {
    expect(
      resolveHomeView({ sessionStatus: "authenticated", isAuthenticated: true, viewParam: "feed" }),
    ).toBe("feed");
  });
});
