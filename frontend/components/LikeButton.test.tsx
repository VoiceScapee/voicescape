/**
 * LikeButton tests.
 *
 * A real server-render of the seeded state (signed-out) plus source
 * assertions for the signed paths: wallet sessions sign the like,
 * code/passkey sessions like via the session, a spent nonce refetches
 * and retries once, and the button never mentions the trust score.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderToString } from "react-dom/server";
import React from "react";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "LikeButton.tsx"), "utf8");

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    status: "signed-out",
    session: null,
    codeSession: null,
    passkeySession: null,
    isAuthenticated: false,
    authHeader: () => ({}),
  }),
}));

vi.mock("@/lib/wallet", () => ({
  getHederaPairing: () => null,
}));

vi.mock("@/lib/feed-likes", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    fetchLikeState: async () => ({ target: "x", count: 0, likedByMe: false, nextNonce: 1 }),
    submitLike: async () => ({ ok: true, state: { count: 1, likedByMe: true } }),
    signFeedLikeMessage: async () => ({ message: "m", signatureHex: "ab".repeat(64) }),
  };
});

import { LikeButton } from "./LikeButton";

describe("LikeButton", () => {
  it("renders the seeded count and Like label when signed out", () => {
    const html = renderToString(
      React.createElement(LikeButton, {
        target: "feed-post:feed:danny:1",
        initialCount: 3,
        initialLiked: false,
      }),
    );
    expect(html).toContain("Like");
    expect(html).toContain("3");
    expect(html).toContain("Sign in to like");
  });

  it("renders the Liked state in plain words, never color alone", () => {
    const html = renderToString(
      React.createElement(LikeButton, {
        target: "feed-post:feed:danny:1",
        initialCount: 1,
        initialLiked: true,
      }),
    );
    expect(html).toContain("Liked");
    expect(html).toContain("aria-pressed=\"true\"");
  });

  it("likes through the signed path for wallet sessions (source)", () => {
    expect(src).toContain("signFeedLikeMessage");
    expect(src).toContain("getHederaPairing()");
    expect(src).toContain("submitLike");
  });

  it("likes via the session for code/passkey sessions — no signing (source)", () => {
    expect(src).toContain("Code/passkey session: the session authorizes the like");
    expect(src).toContain("if (session) {");
  });

  it("refetches and retries once on a spent nonce (source)", () => {
    expect(src).toContain('res.code === "nonce-reused"');
    expect(src).toContain("fetchLikeState(target, authHeader())");
  });

  it("tells signed-out readers to sign in instead of failing silently (source)", () => {
    expect(src).toContain("Sign in to like.");
  });

  it("never mentions the trust score (source)", () => {
    const outsideComments = src.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(outsideComments).not.toMatch(/trust/i);
  });

  it("keeps the 44px touch target (source)", () => {
    expect(src).toContain("minHeight: 44");
  });
});
