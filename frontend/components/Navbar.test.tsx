import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Nav reachability (nav simplification, Dec 5 2026): the old grouped
 * Navbar (LEARN / COMMUNITY / CREATE dropdowns, 18 destinations) is
 * retired. The marketplace, legal links, and secondary destinations
 * now live in the More sheet of the single NavShell component, and the
 * 5 destinations live in the bottom bar + desktop rail.
 */
describe("NavShell — marketplace link", () => {
  const src = readFileSync(new URL("./NavShell.tsx", import.meta.url), "utf8");

  it("includes /marketplace in the More sheet", () => {
    const more = src.slice(src.indexOf("MORE_ROWS"), src.indexOf("function Sheet"));
    expect(more).toContain('href: "/marketplace"');
  });

  it("keeps the marketplace row next to the other Town Hall destinations", () => {
    const more = src.slice(src.indexOf("MORE_ROWS"), src.indexOf("function Sheet"));
    expect(more).toContain("/marketplace");
    expect(more).toContain("/forum");
    expect(more).toContain("/leaderboard");
  });
});

describe("NavShell — legal links", () => {
  const src = readFileSync(new URL("./NavShell.tsx", import.meta.url), "utf8");

  it("exposes /terms and /privacy in the More sheet", () => {
    const more = src.slice(src.indexOf("MORE_ROWS"), src.indexOf("function Sheet"));
    expect(more).toContain('href: "/terms"');
    expect(more).toContain('href: "/privacy"');
  });
});

describe("NavShell — mobile bar + desktop rail (Dec 5 2026)", () => {
  const src = readFileSync(new URL("./NavShell.tsx", import.meta.url), "utf8");

  it("renders five destinations in a bottom bar and a mirroring rail, not accordions", () => {
    expect(src).toContain("vs-bottombar");
    expect(src).toContain("vs-rail");
    expect(src).toContain('destButton("home"');
    expect(src).toContain('destButton("explore"');
    expect(src).toContain('destButton("create"');
    expect(src).toContain('destButton("agents"');
    expect(src).toContain('destButton("more"');
    // The old grouped-dropdown accordions are gone.
    expect(src).not.toContain("MobileNavGroup");
    expect(src).not.toContain("COMMUNITY_ITEMS");
    expect(src).not.toContain("LEARN_ITEMS");
  });

  it("gives the header a scrolled treatment once the page scrolls", () => {
    expect(src).toContain("vs-nav-scrolled");
  });

  it("keeps support/install/language/wallet in the More sheet", () => {
    expect(src).toContain("vs-sheet-tools");
    expect(src).toContain("SUPPORT_HREF");
    expect(src).toContain("InstallAppButton");
    expect(src).toContain("LanguageSelector");
    expect(src).toContain("WalletConnect");
  });

  it("keeps wallet controls in the sheet on phones (top-bar wallet hides <768px)", () => {
    expect(src).toContain("vs-sheet-wallet");
    expect(src).toContain("vs-topbar-wallet");
  });
});
