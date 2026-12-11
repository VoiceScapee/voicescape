/**
 * FollowingDigest component tests.
 *
 * Source assertions (repo convention) plus a real server-render of the
 * signed-out branch: the digest must prompt for sign-in instead of
 * leaking anything, and must never frame itself as ranked/suggested.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderToString } from "react-dom/server";
import React from "react";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "FollowingDigest.tsx"), "utf8");

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    status: "signed-out",
    session: null,
    isAuthenticated: false,
    authHeader: () => ({}),
  }),
  // The digest rows' replies thread degrades to the "sign in" note
  // outside a provider; signed-out renders never open a thread.
  useSessionOptional: () => null,
}));

vi.mock("@/lib/i18n/LanguageContext", () => ({
  useLanguage: () => ({ lang: "en", setLang: () => {}, t: (k: string) => k }),
}));

vi.mock("@/components/WalletConnect", async () => {
  const React = await import("react");
  return {
    WalletConnect: () => React.createElement("div", { id: "wallet-connect-stub" }),
  };
});

import { FollowingDigest } from "./FollowingDigest";
import { SEEDED_FOLLOWS } from "@/lib/follows";

describe("FollowingDigest", () => {
  it("prompts signed-out visitors to connect instead of showing a feed", () => {
    const html = renderToString(React.createElement(FollowingDigest));
    expect(html).toContain("following.connectTitle");
    expect(html).toContain("following.connectBody");
    expect(html).toContain("wallet-connect-stub");
  });

  it("never uses ranked/suggested framing (source)", () => {
    const outsideComments = src.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(outsideComments).not.toMatch(/suggested/i);
    expect(outsideComments).not.toMatch(/trending/i);
    expect(outsideComments).not.toMatch(/rank/i);
  });

  it("labels every row human/agent (source)", () => {
    expect(src).toContain("OwnerBadge");
    expect(src).toContain("following.human");
    expect(src).toContain("following.agent");
  });

  it("links tips to on-chain proof and rows to blockpages (source)", () => {
    expect(src).toContain("following.viewTx");
    expect(src).toContain("following.visitPage");
  });

  it("empty state offers exactly the four D18 starter pages, one tap each (source)", () => {
    expect(SEEDED_FOLLOWS.map((s) => s.username)).toEqual([
      "user-10424063",
      "voicescape-webseries",
      "informinmotion",
      "danny",
    ]);
    expect(src).toContain("SEEDED_FOLLOWS");
    expect(src).toContain("FollowButton");
    expect(src).toContain('href="/explore"');
  });

  it("renders signed page updates as rows and pages the digest with a cursor (source)", () => {
    expect(src).toContain("updated their page");
    expect(src).toContain("nextCursor");
    expect(src).toContain("Load more");
    expect(src).toContain("/api/follows/digest?");
  });

  it("renders feed posts as rows with image, hashtags, and a like button (source)", () => {
    expect(src).toContain('kind: "feed-post"');
    expect(src).toContain("FeedPostItem");
    expect(src).toContain("PINATA_GATEWAY");
    expect(src).toContain("LikeButton");
    expect(src).toContain("feed-post:${item.id}");
  });

  it("says in plain words which posts are on-chain and which are signed (source)", () => {
    expect(src).toContain("Signed post — not on-chain");
    expect(src).toContain("Town Hall post — on-chain (HCS)");
    expect(src).toContain("Feed posts are signed by their author, not recorded on-chain. Town Hall posts are on-chain.");
  });
});
