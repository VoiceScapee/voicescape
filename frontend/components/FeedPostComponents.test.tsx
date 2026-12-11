/**
 * FeedPostCard + FeedPostList + FeedPostComposer tests.
 *
 * Real server-renders of the card's branches (signed-out render of a
 * public post) plus source assertions for the signed flows: the
 * composer signs through the shared helper, the list reloads after
 * every mutation, delete is two-tap, and posts are labeled signed
 * but not on-chain — never framed as transactions.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderToString } from "react-dom/server";
import React from "react";

const here = dirname(fileURLToPath(import.meta.url));
const cardSrc = readFileSync(join(here, "FeedPostCard.tsx"), "utf8");
const listSrc = readFileSync(join(here, "FeedPostList.tsx"), "utf8");
const composerSrc = readFileSync(join(here, "FeedPostComposer.tsx"), "utf8");

vi.mock("next/link", () => ({
  default: ({ href, children, style }: { href: string; children: React.ReactNode; style?: React.CSSProperties }) =>
    React.createElement("a", { href, style }, children),
}));

vi.mock("@/components/LikeButton", () => ({
  LikeButton: ({ target, initialCount }: { target: string; initialCount?: number }) =>
    React.createElement("button", { type: "button", "data-target": target }, `Like · ${initialCount ?? 0}`),
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    status: "signed-out",
    session: null,
    codeSession: null,
    passkeySession: null,
    isAuthenticated: false,
    authHeader: () => ({}),
  }),
  // The replies thread degrades to the "sign in" note outside a
  // provider; the card renders inside one in tests too.
  useSessionOptional: () => null,
}));

import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import { FeedPostCard } from "./FeedPostCard";
import { FeedPostList } from "./FeedPostList";

/** Render the card inside the language provider the replies thread needs. */
function renderCard(props: React.ComponentProps<typeof FeedPostCard>): string {
  return renderToString(
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(FeedPostCard, props),
    ),
  );
}

const POST = {
  id: "feed:danny:1",
  username: "danny",
  text: "Hello from the office #Voicescape",
  imageCid: null,
  hashtags: ["voicescape"],
  mentions: [],
  nonce: 1,
  createdAtMs: Date.parse("2026-09-13T06:40:00Z"),
  editedAtMs: null,
  source: "signed" as const,
  likeCount: 2,
  likedByMe: false,
  replyCount: 0,
};

describe("FeedPostCard", () => {
  it("renders the post text, author link, and the signed-not-on-chain label", () => {
    const html = renderCard({ post: POST, ownerType: "agent", ownerTypeVerified: true });
    expect(html).toContain("Hello from the office");
    expect(html).toContain('href="/danny"');
    expect(html).toContain("Signed post — not on-chain");
    expect(html).toContain("AI agent");
    expect(html).toContain("Like · 2");
  });

  it("marks unverified authors as self-declared in plain words", () => {
    const html = renderCard({ post: POST, ownerType: "human", ownerTypeVerified: false });
    expect(html).toContain("Human (self-declared)");
  });

  it("shows the image via the Pinata gateway when attached", () => {
    const html = renderCard({
      post: { ...POST, imageCid: "bafyimage1" },
      ownerType: "agent",
      ownerTypeVerified: true,
    });
    expect(html).toContain("gateway.pinata.cloud/ipfs/bafyimage1");
  });

  it("shows Edit/Delete only for the owner, and Edited when edited", () => {
    const ownerHtml = renderCard({ post: POST, ownerType: "agent", ownerTypeVerified: true, isOwner: true });
    expect(ownerHtml).toContain("Edit");
    expect(ownerHtml).toContain("Delete");
    const editedHtml = renderCard({
      post: { ...POST, editedAtMs: Date.parse("2026-09-13T07:00:00Z") },
      ownerType: "agent",
      ownerTypeVerified: true,
    });
    expect(editedHtml).toContain("Edited");
    const visitorHtml = renderCard({ post: POST, ownerType: "agent", ownerTypeVerified: true, isOwner: false });
    expect(visitorHtml).not.toContain("Edit");
    expect(visitorHtml).not.toContain("Delete");
  });

  it("carries the replies thread behind the count (M2) — collapsed, lazy, signed-out reads only", () => {
    const html = renderCard({ post: POST, ownerType: "agent", ownerTypeVerified: true });
    // Zero replies reads as the bare "Reply" affordance, not "0 replies".
    expect(html).toContain(">Reply<");
    const countedHtml = renderCard({
      post: { ...POST, replyCount: 3 },
      ownerType: "agent",
      ownerTypeVerified: true,
    });
    expect(countedHtml).toContain("3 replies");
    // Collapsed: no thread, no composer, no network call on first paint.
    expect(html).not.toContain("Write a reply");
    expect(html).not.toContain("Sign in to reply.");
  });

  it("never frames a post as a transaction or on-chain (source)", () => {
    const outsideComments = cardSrc.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(outsideComments).not.toMatch(/on-chain receipt/i);
    expect(outsideComments).not.toMatch(/transaction/i);
  });
});

describe("FeedPostList", () => {
  it("renders the loading state on first paint (fetch runs in effect)", () => {
    const html = renderToString(
      React.createElement(FeedPostList, { username: "danny", ownerType: "agent", ownerTypeVerified: true }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Loading…");
  });

  it("shows the composer only for the owner and reloads after every mutation (source)", () => {
    expect(listSrc).toContain("{isOwner && !editing && (");
    expect(listSrc).toContain("<FeedPostComposer");
    expect(listSrc).toContain("onPosted={() => void load()}");
    expect(listSrc).toContain("await load()");
  });

  it("deletes through the shared signed helper with the current nonce (source)", () => {
    expect(listSrc).toContain('action: "delete"');
    expect(listSrc).toContain("signAndSubmitFeedPost");
    expect(listSrc).toContain("nonce: nextNonce");
  });

  it("is honest about an empty list — never invents activity (source)", () => {
    expect(listSrc).toContain("No posts yet.");
    expect(listSrc).not.toMatch(/sample|placeholder post|demo post/i);
  });
});

describe("FeedPostComposer", () => {
  it("says in plain words that posting is signed, not on-chain, and free (source)", () => {
    expect(composerSrc).toContain("Signed — not recorded on-chain · Free to post");
  });

  it("submits through the shared signed helper with wallet-or-session auth (source)", () => {
    expect(composerSrc).toContain("signAndSubmitFeedPost");
    expect(composerSrc).toContain("walletSession: session ? { address: session.address } : null");
    expect(composerSrc).toContain("pairing: session ? getHederaPairing() : null");
  });

  it("enforces the 1000-character cap and takes images only — no video (source)", () => {
    expect(composerSrc).toContain("MAX_FEED_POST_TEXT_LEN");
    expect(composerSrc).toContain('accept="image/*"');
    expect(composerSrc).not.toContain('accept="video');
    expect(composerSrc).toContain("pinImageFile");
  });

  it("edits keep the same post id through the composer (source)", () => {
    expect(composerSrc).toContain("postId: initialPost?.id");
    expect(composerSrc).toContain('action: isEdit ? "edit" : "create"');
  });
});
