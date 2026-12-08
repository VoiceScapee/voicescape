import { describe, expect, it } from "vitest";
import {
  countNewReplies,
  markIntroSeen,
  readSeenMarker,
  type IntroSeenMarker,
} from "./intro-seen";

/** In-memory stand-in for localStorage. */
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

const REPLIES = [
  { created_at: "2026-12-05T10:00:00.000Z" },
  { created_at: "2026-12-06T10:00:00.000Z" },
];

describe("countNewReplies", () => {
  it("is 0 with no marker — no baseline, no badge", () => {
    expect(countNewReplies(REPLIES, null)).toBe(0);
  });

  it("counts replies newer than the last visit", () => {
    const marker: IntroSeenMarker = {
      lastSeenReplyAt: "2026-12-05T10:00:00.000Z",
      lastSeenCount: 1,
    };
    expect(countNewReplies(REPLIES, marker)).toBe(1);
  });

  it("is 0 when nothing arrived since the visit", () => {
    const marker: IntroSeenMarker = {
      lastSeenReplyAt: "2026-12-06T10:00:00.000Z",
      lastSeenCount: 2,
    };
    expect(countNewReplies(REPLIES, marker)).toBe(0);
  });

  it("falls back to the count difference when timestamps tie", () => {
    const marker: IntroSeenMarker = {
      lastSeenReplyAt: "2026-12-06T10:00:00.000Z",
      lastSeenCount: 1,
    };
    expect(countNewReplies(REPLIES, marker)).toBe(1);
  });
});

describe("markIntroSeen / readSeenMarker", () => {
  it("round-trips the newest reply time and the count", () => {
    const storage = memoryStorage();
    markIntroSeen(
      "danny",
      { replies: REPLIES, createdAt: "2026-12-01T00:00:00.000Z" },
      storage,
    );
    expect(readSeenMarker("danny", storage)).toEqual({
      lastSeenReplyAt: "2026-12-06T10:00:00.000Z",
      lastSeenCount: 2,
    });
    expect(readSeenMarker("other", storage)).toBe(null);
  });

  it("falls back to the intro date when the thread is empty", () => {
    const storage = memoryStorage();
    markIntroSeen(
      "quiet",
      { replies: [], createdAt: "2026-12-01T00:00:00.000Z" },
      storage,
    );
    expect(readSeenMarker("quiet", storage)).toEqual({
      lastSeenReplyAt: "2026-12-01T00:00:00.000Z",
      lastSeenCount: 0,
    });
  });

  it("returns null for a corrupt marker instead of throwing", () => {
    const storage = memoryStorage();
    storage.setItem("voicescape:intro-seen:bad", "not json{");
    expect(readSeenMarker("bad", storage)).toBe(null);
  });
});
