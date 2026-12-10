/**
 * FollowButton + blockpage wiring tests (source assertions, repo
 * convention): the button must use the session header, hit the follows
 * API, show the public follower count, and only render for non-owners.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const buttonSrc = readFileSync(join(here, "FollowButton.tsx"), "utf8");
const countsSrc = readFileSync(join(here, "FollowCounts.tsx"), "utf8");
const pageSrc = readFileSync(join(here, "..", "app", "[username]", "BlockpageClient.tsx"), "utf8");
// Nav simplification (Dec 5 2026): the nav lives in NavShell now;
// Navbar.tsx is only a re-export.
const navSrc = readFileSync(join(here, "NavShell.tsx"), "utf8");

describe("FollowButton", () => {
  it("sends the wallet session with follow/unfollow calls", () => {
    expect(buttonSrc).toContain("authHeader()");
    expect(buttonSrc).toContain('"/api/follows"');
    expect(buttonSrc).toContain('method: following ? "DELETE" : "POST"');
  });

  it("shows the public follower + following counts (via FollowCounts)", () => {
    expect(buttonSrc).toContain("FollowCounts");
    expect(countsSrc).toContain("/api/follows/count");
    expect(countsSrc).toContain("/following");
    expect(countsSrc).toContain("/followers");
  });

  it("shows the mutual-follow signal in plain words", () => {
    expect(buttonSrc).toContain("/api/follows/mutual");
    expect(buttonSrc).toContain("You follow each other");
    expect(buttonSrc).toContain("Follows you");
  });

  it("prompts signed-out visitors to connect instead of failing silently", () => {
    expect(buttonSrc).toContain('t("follow.signInPrompt")');
    expect(buttonSrc).toContain("WalletConnect");
  });

  it("renders translated follow/following states", () => {
    expect(buttonSrc).toContain('t("follow.follow")');
    expect(buttonSrc).toContain('t("follow.following")');
    expect(buttonSrc).toContain('t("follow.error")');
  });
});

describe("blockpage wiring", () => {
  it("shows the follow button only on the public (non-owner) view", () => {
    expect(pageSrc).toContain("{!isOwner && <FollowButton username={username} />}");
  });

  it("shows the follow counts on the owner's own view too", () => {
    expect(pageSrc).toContain("FollowCounts");
    expect(pageSrc).toContain("{isOwner && <FollowCounts username={username} />}");
  });
});

describe("navbar", () => {
  // Nav simplification (Dec 5 2026): the Learn/Community/Create
  // dropdowns are gone. Secondary destinations live in the More sheet;
  // Explore and Agents are top-level destinations; the builder lives in
  // the Create sheet; support stays in More.
  it("links to /following from the More sheet", () => {
    expect(navSrc).toContain('href: "/following"');
  });

  it("keeps the Learn pages reachable — New to Web3 from the homepage footer, Mining & DePIN as a live route", () => {
    // Human-simple cut (Dec 6 2026): the Learn pages left the More
    // sheet — the sheet is for what humans do, not a topic index.
    // New to Web3 is one tap from Home (footer); Mining & DePIN stays
    // a live route + sitemap entry (URL-only). Neither route moved.
    expect(navSrc).not.toContain('href: "/new-to-web3"');
    expect(navSrc).not.toContain('href: "/mining-depin"');
    // Phase 1A (Dec 9 2026): the landing moved from app/page.tsx to
    // components/landing/LandingHome.tsx, unchanged — the footer link
    // lives there now; the root page is just the home gate.
    const homeSrc = readFileSync(join(here, "landing", "LandingHome.tsx"), "utf8");
    expect(homeSrc).toContain('href: "/new-to-web3"');
    const sitemapSrc = readFileSync(join(here, "..", "app", "sitemap.ts"), "utf8");
    expect(sitemapSrc).toContain("mining-depin");
  });

  it("keeps Town Hall, fundraiser, and leaderboard in the More sheet", () => {
    expect(navSrc).toContain('"/forum"');
    expect(navSrc).toContain('"/fundraiser"');
    expect(navSrc).toContain('"/leaderboard"');
  });

  it("keeps Explore and Agents as top-level destinations, the builder in the Create sheet, support in More", () => {
    expect(navSrc).toContain('k="nav.explore"');
    expect(navSrc).toContain('k="nav.agents"');
    expect(navSrc).toContain('href: "/builder"');
    expect(navSrc).toContain("discord.gg/2KGzPduUN5");
    expect(navSrc).toContain('k="nav.support"');
  });
});
