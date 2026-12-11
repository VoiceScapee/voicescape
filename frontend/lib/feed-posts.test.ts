import { describe, expect, it } from "vitest";
import {
  extractHashtags,
  isPublicFeedPost,
  MAX_FEED_POST_TEXT_LEN,
} from "./feed-posts";

describe("extractHashtags", () => {
  it("finds tags, lowercases, dedupes, in order", () => {
    expect(extractHashtags("hello #Voicescape and #hedera #Voicescape")).toEqual([
      "voicescape",
      "hedera",
    ]);
  });

  it("needs at least 2 chars and word characters only", () => {
    expect(extractHashtags("#a #ok #under_score #dash-ed #123")).toEqual([
      "ok",
      "under_score",
      "dash",
      "123",
    ]);
  });

  it("ignores email-like # in the middle of a word", () => {
    expect(extractHashtags("no#tag here")).toEqual([]);
  });

  it("returns [] for non-text", () => {
    expect(extractHashtags(null as never)).toEqual([]);
  });
});

describe("isPublicFeedPost", () => {
  const good = {
    id: "feed:danny:1",
    username: "danny",
    text: "hi",
    imageCid: null,
    hashtags: [],
    mentions: [],
    nonce: 1,
    createdAtMs: 1,
    editedAtMs: null,
    source: "signed",
    likeCount: 0,
    likedByMe: false,
    replyCount: 0,
    kind: "post",
    repostOf: null,
    original: null,
    repostCount: 0,
    viewerReposted: false,
    mentionLinks: [],
  };

  it("accepts the allowlisted shape", () => {
    expect(isPublicFeedPost(good)).toBe(true);
  });

  it("rejects malformed shapes", () => {
    // The guard checks the required fields; the leak protection itself
    // is toPublicFeedPost (server test asserts no message/signature ever
    // leaves the server). A record with extra fields is still a shape
    // violation at the route — the route never builds one.
    expect(isPublicFeedPost({ ...good, source: "on-chain" })).toBe(false);
    expect(isPublicFeedPost({ ...good, likeCount: "3" })).toBe(false);
    expect(isPublicFeedPost({ ...good, text: 42 })).toBe(false);
    expect(isPublicFeedPost(null)).toBe(false);
  });
});

describe("limits", () => {
  it("caps post text at 1000 characters", () => {
    expect(MAX_FEED_POST_TEXT_LEN).toBe(1000);
  });
});
