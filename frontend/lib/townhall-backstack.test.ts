/**
 * townhall-backstack tests (nav simplification Phase 3, Dec 5 2026, C13).
 *
 * The back-stack is three promises: the last Town Hall room is
 * remembered, a stored location is only honoured when it is still a
 * Town Hall path, and a composer draft round-trips per page and clears
 * when emptied.
 */
import { describe, expect, it } from "vitest";
import {
  clearDraft,
  draftKeyFor,
  isTownhallPath,
  readDraft,
  readLastTownhallLocation,
  recordTownhallLocation,
  validTownhallLocation,
  writeDraft,
} from "./townhall-backstack";

function memStore(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    length: map.size,
  } as Storage;
}

describe("isTownhallPath", () => {
  it("matches section roots and their detail children", () => {
    expect(isTownhallPath("/forum")).toBe(true);
    expect(isTownhallPath("/forum/general")).toBe(true);
    expect(isTownhallPath("/chat")).toBe(true);
    expect(isTownhallPath("/chat/lobby")).toBe(true);
    expect(isTownhallPath("/marketplace/abc")).toBe(true);
    expect(isTownhallPath("/events")).toBe(true);
    expect(isTownhallPath("/polls")).toBe(true);
    expect(isTownhallPath("/leaderboard")).toBe(true);
  });

  it("rejects everything else — including the shell's extra pages", () => {
    expect(isTownhallPath("/")).toBe(false);
    expect(isTownhallPath("/explore")).toBe(false);
    expect(isTownhallPath("/agents")).toBe(false);
    expect(isTownhallPath("/analytics")).toBe(false);
    expect(isTownhallPath("/mod")).toBe(false);
    expect(isTownhallPath("/danny")).toBe(false);
    expect(isTownhallPath("/forumx")).toBe(false);
  });
});

describe("last Town Hall location", () => {
  it("records a Town Hall pathname and reads it back", () => {
    const store = memStore();
    recordTownhallLocation(store, "/chat/lobby");
    expect(readLastTownhallLocation(store)).toBe("/chat/lobby");
  });

  it("ignores non-Town-Hall pathnames when recording", () => {
    const store = memStore();
    recordTownhallLocation(store, "/chat/lobby");
    recordTownhallLocation(store, "/explore");
    expect(readLastTownhallLocation(store)).toBe("/chat/lobby");
  });

  it("defaults to /forum with nothing stored, and discards a foreign stored value", () => {
    expect(readLastTownhallLocation(memStore())).toBe("/forum");
    expect(validTownhallLocation("/explore")).toBe("/forum");
    expect(validTownhallLocation(null)).toBe("/forum");
    expect(validTownhallLocation("/forum/general")).toBe("/forum/general");
  });
});

describe("composer drafts", () => {
  it("round-trips per pathname and clears on empty", () => {
    const store = memStore();
    writeDraft(store, "/chat/lobby", "hello ");
    expect(readDraft(store, "/chat/lobby")).toBe("hello ");
    expect(readDraft(store, "/chat/other")).toBe("");
    writeDraft(store, "/chat/lobby", "");
    expect(readDraft(store, "/chat/lobby")).toBe("");
  });

  it("draft keys are namespaced per page", () => {
    expect(draftKeyFor("/chat/lobby")).toBe("vs-th-draft:/chat/lobby");
    expect(draftKeyFor("/forum/general")).toBe("vs-th-draft:/forum/general");
  });

  it("clearDraft removes the draft", () => {
    const store = memStore();
    writeDraft(store, "/forum/general", "draft");
    clearDraft(store, "/forum/general");
    expect(readDraft(store, "/forum/general")).toBe("");
  });
});
