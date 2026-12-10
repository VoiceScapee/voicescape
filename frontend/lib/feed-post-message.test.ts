import { describe, expect, it } from "vitest";
import {
  buildFeedPostMessage,
  feedPostIdFor,
  parseFeedPostMessage,
  sha256Hex,
  validateFeedPostMessage,
  FEED_POST_WINDOW_MS,
  type FeedPostMessageFields,
} from "./feed-post-message";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";

function fields(over: Partial<FeedPostMessageFields> = {}): FeedPostMessageFields {
  return {
    username: "danny",
    postId: feedPostIdFor("danny", 1),
    action: "create",
    textSha256: sha256Hex("hello feed"),
    imageCid: "-",
    nonce: 1,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + FEED_POST_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    ...over,
  };
}

describe("sha256Hex", () => {
  it("hashes the empty string to the known vector", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("hashes exact text — a trailing newline changes the hash", () => {
    expect(sha256Hex("hello")).not.toBe(sha256Hex("hello\n"));
  });
});

describe("feedPostIdFor", () => {
  it("derives feed:<username>:<nonce>", () => {
    expect(feedPostIdFor("Danny", 3)).toBe("feed:danny:3");
  });
});

describe("build/parse round-trip", () => {
  it("parses what it builds", () => {
    const f = fields();
    expect(parseFeedPostMessage(buildFeedPostMessage(f))).toEqual(f);
  });

  it("round-trips an edit with an image CID", () => {
    const f = fields({
      action: "edit",
      postId: feedPostIdFor("danny", 1),
      nonce: 2,
      imageCid: "bafyimagecid1",
    });
    expect(parseFeedPostMessage(buildFeedPostMessage(f))).toEqual(f);
  });

  it("rejects a message for another app", () => {
    const text = buildFeedPostMessage(fields()).replace("App: Voicescape", "App: Other");
    expect(parseFeedPostMessage(text)).not.toBeNull(); // shape parses…
    expect(validateFeedPostMessage(text, { nowMs: NOW, expectedOrigin: ORIGIN }).ok).toBe(false);
  });

  it("rejects a tampered post id", () => {
    const f = fields();
    const text = buildFeedPostMessage(f).replace("Post ID: feed:danny:1", "Post ID: feed:danny:2");
    expect(validateFeedPostMessage(text, { nowMs: NOW, expectedOrigin: ORIGIN }).ok).toBe(false);
  });

  it("rejects a create whose post id does not match its nonce", () => {
    const f = fields({ postId: feedPostIdFor("danny", 7), nonce: 1 });
    const v = validateFeedPostMessage(buildFeedPostMessage(f), { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/does not match/);
  });

  it("accepts an edit whose post id is the original post", () => {
    const f = fields({ action: "edit", nonce: 4, postId: feedPostIdFor("danny", 1) });
    expect(
      validateFeedPostMessage(buildFeedPostMessage(f), { nowMs: NOW, expectedOrigin: ORIGIN }).ok,
    ).toBe(true);
  });

  it("requires a delete to bind the empty text hash", () => {
    const bad = fields({ action: "delete", textSha256: sha256Hex("not empty") });
    expect(
      validateFeedPostMessage(buildFeedPostMessage(bad), { nowMs: NOW, expectedOrigin: ORIGIN }).ok,
    ).toBe(false);
    const good = fields({ action: "delete", textSha256: sha256Hex("") });
    expect(
      validateFeedPostMessage(buildFeedPostMessage(good), { nowMs: NOW, expectedOrigin: ORIGIN }).ok,
    ).toBe(true);
  });
});

describe("validateFeedPostMessage freshness + origin", () => {
  it("accepts a fresh message for the right origin", () => {
    expect(
      validateFeedPostMessage(buildFeedPostMessage(fields()), { nowMs: NOW, expectedOrigin: ORIGIN }),
    ).toEqual({ ok: true, fields: fields() });
  });

  it("rejects a message for a different site", () => {
    const v = validateFeedPostMessage(buildFeedPostMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: "https://voicescape.app",
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("rejects a stale message", () => {
    const old = fields({
      issuedAt: new Date(NOW - FEED_POST_WINDOW_MS - 60_000).toISOString(),
      expiresAt: new Date(NOW - 60_000).toISOString(),
    });
    const v = validateFeedPostMessage(buildFeedPostMessage(old), { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(false);
  });

  it("rejects a message issued in the future", () => {
    const future = fields({
      issuedAt: new Date(NOW + 10 * 60_000).toISOString(),
      expiresAt: new Date(NOW + 25 * 60_000).toISOString(),
    });
    const v = validateFeedPostMessage(buildFeedPostMessage(future), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(false);
  });

  it("rejects a bad image CID", () => {
    const bad = fields({ imageCid: "not a cid!" });
    const v = validateFeedPostMessage(buildFeedPostMessage(bad), { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/image CID/);
  });

  it("rejects garbage", () => {
    expect(validateFeedPostMessage("hello", { nowMs: NOW }).ok).toBe(false);
    expect(parseFeedPostMessage("")).toBeNull();
  });
});
