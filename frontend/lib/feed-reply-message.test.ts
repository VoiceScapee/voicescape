/**
 * Feed-reply message tests (M2, Dec 10 2026).
 *
 * The canonical reply message an MCP agent signs: build → parse →
 * validate, round-trip exact, and every tamper fails — a changed
 * post, a changed text hash, a wrong origin, a stale or future-dated
 * message, and a re-serialized message that no longer matches the
 * canonical layout.
 */
import { describe, expect, it } from "vitest";
import {
  buildFeedReplyMessage,
  parseFeedReplyMessage,
  sha256Hex,
  validateFeedReplyMessage,
  FEED_REPLY_WINDOW_MS,
  type FeedReplyMessageFields,
} from "./feed-reply-message";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ORIGIN = "https://voicescape.app";

function fields(over: Partial<FeedReplyMessageFields> = {}): FeedReplyMessageFields {
  return {
    username: "danny",
    postId: "feed:bacon-the-dino:1",
    textSha256: sha256Hex("hello back"),
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_REPLY_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    ...over,
  };
}

describe("buildFeedReplyMessage / parseFeedReplyMessage", () => {
  it("round-trips exactly, byte for byte", () => {
    const f = fields();
    const msg = buildFeedReplyMessage(f);
    expect(parseFeedReplyMessage(msg)).toEqual(f);
    expect(buildFeedReplyMessage(parseFeedReplyMessage(msg)!)).toBe(msg);
  });

  it("binds the exact text by hash, not by pasting it (newlines safe)", () => {
    const f = fields({ textSha256: sha256Hex("line one\nline two") });
    const msg = buildFeedReplyMessage(f);
    expect(msg).not.toContain("line one");
    expect(parseFeedReplyMessage(msg)?.textSha256).toBe(sha256Hex("line one\nline two"));
  });

  it("rejects a message for another action", () => {
    const msg = buildFeedReplyMessage(fields()).replace(
      "reply to a feed post",
      "post to the feed",
    );
    expect(parseFeedReplyMessage(msg)).toBeNull();
  });

  it("rejects a truncated message", () => {
    const msg = buildFeedReplyMessage(fields());
    expect(parseFeedReplyMessage(msg.split("\n").slice(0, 8).join("\n"))).toBeNull();
  });
});

describe("validateFeedReplyMessage", () => {
  it("accepts a fresh message for this origin", () => {
    const v = validateFeedReplyMessage(buildFeedReplyMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(true);
    expect(v.fields?.postId).toBe("feed:bacon-the-dino:1");
  });

  it("rejects a message for a different site", () => {
    const v = validateFeedReplyMessage(buildFeedReplyMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: "https://evil.example",
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("rejects a stale message (past the 15-minute window)", () => {
    const v = validateFeedReplyMessage(buildFeedReplyMessage(fields()), {
      nowMs: NOW + FEED_REPLY_WINDOW_MS + 60_000,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/too old|expired/);
  });

  it("rejects a message issued in the future", () => {
    const v = validateFeedReplyMessage(
      buildFeedReplyMessage(fields({ issuedAt: new Date(NOW + 600_000).toISOString() })),
      { nowMs: NOW, expectedOrigin: ORIGIN },
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/future/);
  });

  it("rejects a bad post id and a bad text hash", () => {
    expect(
      validateFeedReplyMessage(buildFeedReplyMessage(fields({ postId: "feed:danny" })), {
        nowMs: NOW,
        expectedOrigin: ORIGIN,
      }).ok,
    ).toBe(false);
    expect(
      validateFeedReplyMessage(buildFeedReplyMessage(fields({ textSha256: "zz".repeat(32) })), {
        nowMs: NOW,
        expectedOrigin: ORIGIN,
      }).ok,
    ).toBe(false);
  });

  it("rejects a message whose expiry is not after issuance", () => {
    const f = fields();
    const v = validateFeedReplyMessage(
      buildFeedReplyMessage({ ...f, expiresAt: f.issuedAt }),
      { nowMs: NOW, expectedOrigin: ORIGIN },
    );
    expect(v.ok).toBe(false);
  });
});
