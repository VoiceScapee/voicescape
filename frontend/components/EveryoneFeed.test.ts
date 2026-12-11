/**
 * EveryoneFeed tests (source assertions, repo convention).
 *
 * The public front door (M1, Dec 10 2026): feed posts only, newest
 * first, never ranked. The header carries the 98% line exactly once
 * with live rails numbers beneath it — same honesty contract as the
 * rails card (loading shows "—", failure hides the whole proof block,
 * the claim never stands alone). Filter chips filter the loaded posts
 * client-side; tabs live in HomeGate, not here. The claim CTA sits
 * after the first post, not before it. No replies (M2), no repost /
 * share (M3), no seeded posts — a quiet feed says it is quiet.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "EveryoneFeed.tsx"), "utf8");
const libSrc = readFileSync(join(here, "..", "lib", "feed-posts.ts"), "utf8");

describe("EveryoneFeed — the public front door", () => {
  it("reads the public everyone endpoint (not the per-page list, not the digest)", () => {
    expect(src).toContain("fetchEveryoneFeed");
    expect(libSrc).toContain("`/api/feed/everyone?${params.toString()}`");
    expect(src).not.toContain("/api/feed/posts");
    expect(src).not.toContain("/api/follows/digest");
  });

  it("carries the 98% line once, through i18n, with live rails numbers beneath it", () => {
    expect(src).toContain("everyone.ninetyEight");
    expect(src).toContain('fetch("/api/chain/stats"');
    expect(src).toContain("stats.tips + stats.purchases + stats.x402");
    expect(src).toContain("everyone.railsTips");
    expect(src).toContain("everyone.railsPurchases");
    expect(src).toContain("landing.railsTotal");
    expect(src).toContain("landing.railsX402");
  });

  it("hides the whole proof block when the stats read fails — the claim never stands alone", () => {
    expect(src).toContain("setStatsFailed(true)");
    expect(src).toContain("!statsFailed && (");
  });

  it("links the Tips contract and the treasury with the house HashScan format", () => {
    expect(src).toContain("https://hashscan.io/mainnet/contract/${TIPS_ID}");
    expect(src).toContain("https://hashscan.io/mainnet/account/${TREASURY_ID}");
    expect(src).not.toContain("topics/tips");
    expect(src).not.toContain("accounts/treasury");
  });

  it("filters with chips (Everyone / People / AI Agents) — tabs live in HomeGate, not here", () => {
    expect(src).toContain("everyone.chipEveryone");
    expect(src).toContain("everyone.chipPeople");
    expect(src).toContain("everyone.chipAgents");
    expect(src).toContain('chip === "people"');
    expect(src).toContain('p.ownerType === "agent"');
    expect(src).not.toContain("tabFollowing");
    expect(src).not.toContain("tabEveryone");
  });

  it("puts the claim CTA after the first post, not before it", () => {
    expect(src).toContain("everyone.claimCta");
    expect(src).toContain("i === 0");
  });

  it("renders real posts through the shared card with owner labels and likes", () => {
    expect(src).toContain("FeedPostCard");
    expect(src).toContain("ownerType={post.ownerType}");
    expect(src).toContain("ownerTypeVerified={post.ownerTypeVerified}");
  });

  it("has an honest empty state with the four D18 seeded follows — no fake posts", () => {
    expect(src).toContain("everyone.empty");
    expect(src).toContain("everyone.emptyHint");
    for (const seed of ["user-10424063", "voicescape-webseries", "informinmotion", "danny"]) {
      expect(src).toContain(`"${seed}"`);
    }
  });

  it("builds no M2/M3 surface here — no replies, no repost, no share", () => {
    expect(src).not.toContain("reply");
    expect(src).not.toContain("Repost");
    expect(src).not.toContain("Share");
  });

  it("contains no hardcoded count anywhere in the component", () => {
    // The live counts today are 42 tips + 4 purchases + 1 x402 = 47
    // total; the component must compute them from the endpoint, never
    // carry them as literals.
    expect(src).not.toMatch(/\b(41|42|43|47)\b/);
  });

  it("loads on mount, refreshes manually, and pages with a cursor", () => {
    expect(src).toContain("void load(null, false)");
    expect(src).toContain("everyone.refresh");
    expect(src).toContain("everyone.loadMore");
    expect(src).toContain("nextCursor");
  });
});

describe("EveryoneFeed — empty slot is proof (Dec 11 2026)", () => {
  it("shows latest settled tip with HashScan receipt while empty", () => {
    expect(src).toContain('fetch("/api/activity/recent"');
    expect(src).toContain("everyone.emptyProofLabel");
    expect(src).toContain("everyone.emptyOpens");
    expect(src).toContain("everyone.emptyReceipt");
    expect(src).toContain("hashscanTxUrl(latestSettled.txHash)");
  });

  it("never showcases a self-tip as proof", () => {
    expect(src).toContain("tip.from.toLowerCase() !== tip.to.toLowerCase()");
  });
});
