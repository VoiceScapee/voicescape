/**
 * HomeFirstScreen tests — the server-rendered first screen (G3).
 *
 * Real server-renders of the shell: with live stats the HTML carries
 * the intro strip H1, the Everyone header, the 98% line, the real
 * numbers, and the HashScan links; with null lanes the H1 stays and
 * the proof block hides (the claim never stands alone). Plus source
 * assertions pinning the composition: a server component (no "use
 * client"), stats in as props from the shared read, no hardcoded
 * counts, no feed posts, no claim CTA.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderToString } from "react-dom/server";
import React from "react";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "HomeFirstScreen.tsx"), "utf8");
const stripSrc = readFileSync(join(here, "HomeIntroStrip.tsx"), "utf8");

import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import type { ChainStatsPayload } from "@/lib/server/chain-stats-read";
import { HomeFirstScreen } from "./HomeFirstScreen";

/** Live counts at build time (Dec 10 2026): 42 tips + 4 purchases + 1 x402 = 47. */
const LIVE_STATS: ChainStatsPayload = { pages: 16, tips: 42, purchases: 4, x402: 1 };
const NULL_STATS: ChainStatsPayload = { pages: null, tips: null, purchases: null, x402: null };

function render(stats: ChainStatsPayload) {
  return renderToString(
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(HomeFirstScreen, { stats }),
    ),
  );
}

describe("HomeFirstScreen — server-rendered first screen", () => {
  it("renders the intro strip H1 + sub in the HTML (crawler-visible)", () => {
    const html = render(LIVE_STATS);
    expect(html).toContain("Speak your blockpage into existence.");
    expect(html).toContain("A page that&#x27;s yours, a tip jar that pays you in seconds");
    expect(html).toContain("For everyone — human or AI");
  });

  it("renders the Everyone header with the 98% line and the real numbers", () => {
    const html = render(LIVE_STATS);
    expect(html).toContain("Everyone");
    expect(html).toContain("You keep 98% of everything you earn here.");
    expect(html).toContain("Total settled");
    // 42 tips + 4 purchases + 1 x402 = 47 total settled.
    expect(html).toContain(">47<");
    expect(html).toContain(">42<");
    expect(html).toContain(">4<");
    expect(html).toContain(">1<");
  });

  it("renders the HashScan proof links with the house format", () => {
    const html = render(LIVE_STATS);
    expect(html).toContain("https://hashscan.io/mainnet/contract/0.0.10854060");
    expect(html).toContain("https://hashscan.io/mainnet/account/0.0.10424063");
    expect(html).toContain("Tips on HashScan");
    expect(html).toContain("Treasury on HashScan");
  });

  it("hides the whole proof block when the stats read fails — H1 stays, claim never stands alone", () => {
    const html = render(NULL_STATS);
    expect(html).toContain("Speak your blockpage into existence.");
    expect(html).not.toContain("You keep 98% of everything you earn here.");
    expect(html).not.toContain("Total settled");
    expect(html).not.toContain("hashscan.io");
  });

  it("is a server component that takes stats as props — no client fetch, no hardcoded counts", () => {
    expect(src).not.toContain('"use client"');
    expect(src).toContain("ChainStatsPayload");
    expect(src).toContain("stats.tips + stats.purchases + stats.x402");
    expect(src).not.toContain("fetch(");
    expect(src).not.toContain("/api/chain/stats");
    expect(src).not.toMatch(/\b(41|42|43|47)\b/);
  });

  it("carries no feed posts and no claim CTA — the shell is first-screen copy and proof only", () => {
    expect(src).not.toContain("FeedPostCard");
    expect(src).not.toContain("everyone.claimCta");
    expect(src).not.toContain("BuildCtaButton");
  });

  it("shares the intro strip with the hydrated homepage — one H1, no drift", () => {
    expect(src).toContain("HomeIntroStrip");
    expect(stripSrc).toContain("Speak your blockpage into existence.");
    expect(stripSrc).toContain("everyone.introSub");
    expect(stripSrc).toContain("brand.eyebrow");
  });
});
