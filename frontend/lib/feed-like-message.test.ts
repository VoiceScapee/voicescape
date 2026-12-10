import { describe, expect, it } from "vitest";
import {
  buildFeedLikeMessage,
  isLikeTarget,
  parseFeedLikeMessage,
  parseLikeTarget,
  validateFeedLikeMessage,
  FEED_LIKE_WINDOW_MS,
  type FeedLikeMessageFields,
} from "./feed-like-message";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";

function fields(over: Partial<FeedLikeMessageFields> = {}): FeedLikeMessageFields {
  return {
    target: "feed-post:feed:danny:1",
    action: "like",
    nonce: 1,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_LIKE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    ...over,
  };
}

describe("isLikeTarget", () => {
  it("accepts the three target shapes", () => {
    expect(isLikeTarget("feed-post:feed:danny:1")).toBe(true);
    expect(isLikeTarget("intro:lev")).toBe(true);
    expect(isLikeTarget("guestbook:danny:42")).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isLikeTarget("feed-post:nope")).toBe(false);
    expect(isLikeTarget("post:feed:danny:1")).toBe(false);
    expect(isLikeTarget("intro:")).toBe(false);
    expect(isLikeTarget("guestbook:danny:0")).toBe(false);
    expect(isLikeTarget(42)).toBe(false);
    expect(isLikeTarget(null)).toBe(false);
  });
});

describe("parseLikeTarget", () => {
  it("splits a feed-post target", () => {
    expect(parseLikeTarget("feed-post:feed:danny:1")).toEqual({
      kind: "feed-post",
      key: "feed:danny:1",
      username: "danny",
    });
  });

  it("splits intro + guestbook targets", () => {
    expect(parseLikeTarget("intro:lev")).toEqual({ kind: "intro", key: "lev" });
    expect(parseLikeTarget("guestbook:danny:42")).toEqual({
      kind: "guestbook",
      key: "42",
      username: "danny",
    });
  });

  it("returns null for a bad target", () => {
    expect(parseLikeTarget("nonsense")).toBeNull();
  });
});

describe("build/parse round-trip", () => {
  it("parses what it builds", () => {
    const f = fields();
    expect(parseFeedLikeMessage(buildFeedLikeMessage(f))).toEqual(f);
  });

  it("round-trips an unlike on an intro", () => {
    const f = fields({ target: "intro:lev", action: "unlike", nonce: 5 });
    expect(parseFeedLikeMessage(buildFeedLikeMessage(f))).toEqual(f);
  });

  it("a tampered-but-valid target is a different like, not a malformed message", () => {
    // The shape still parses, and a signature for the tampered text would
    // like the other post — that is why the server verifies the signature
    // over the EXACT submitted text. What the message layer must reject
    // is a malformed target:
    const text = buildFeedLikeMessage(fields()).replace("feed:danny:1", "feed:danny:2");
    const v = validateFeedLikeMessage(text, { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(true);
    const bad = buildFeedLikeMessage(fields()).replace("feed-post:feed:danny:1", "feed-post:!!! ");
    expect(validateFeedLikeMessage(bad, { nowMs: NOW, expectedOrigin: ORIGIN }).ok).toBe(false);
  });
});

describe("validateFeedLikeMessage freshness + origin", () => {
  it("accepts a fresh message for the right origin", () => {
    expect(
      validateFeedLikeMessage(buildFeedLikeMessage(fields()), { nowMs: NOW, expectedOrigin: ORIGIN }),
    ).toEqual({ ok: true, fields: fields() });
  });

  it("rejects a message for a different site", () => {
    const v = validateFeedLikeMessage(buildFeedLikeMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: "https://voicescape.app",
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("rejects a stale message", () => {
    const old = fields({
      issuedAt: new Date(NOW - FEED_LIKE_WINDOW_MS - 60_000).toISOString(),
      expiresAt: new Date(NOW - 60_000).toISOString(),
    });
    const v = validateFeedLikeMessage(buildFeedLikeMessage(old), { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(false);
  });

  it("rejects garbage", () => {
    expect(validateFeedLikeMessage("hello", { nowMs: NOW }).ok).toBe(false);
    expect(parseFeedLikeMessage("")).toBeNull();
  });
});
