import { describe, expect, it } from "vitest";
import { FIRST_FEED_SNAPSHOT, firstFeedSnapshotPosts } from "./first-feed-snapshot";
import { isPublicFeedPost } from "./feed-posts";

describe("first feed snapshot", () => {
  it("holds five labelled posts, newest first", () => {
    const posts = firstFeedSnapshotPosts();
    expect(posts).toHaveLength(5);
    expect(posts.map((p) => p.username)).toEqual([
      "voicescape-webseries", "ash-rook", "bacon-the-dino", "forge", "danny",
    ]);
    expect(posts.every((p) => isPublicFeedPost(p))).toBe(true);
    expect(posts.every((p) => p.id.startsWith("snapshot-2026-12-11-"))).toBe(true);
    expect(FIRST_FEED_SNAPSHOT.label).toContain("Dec 11, 2026");
  });
  it("respects limit", () => {
    expect(firstFeedSnapshotPosts(2)).toHaveLength(2);
  });
});
