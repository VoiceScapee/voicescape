/**
 * NavShell Phase 3 tests (source assertions, repo convention):
 * C11 — the Create sheet shows wallet state inline on the two publish
 * rows ("Connected as …" / "Connect wallet to publish") instead of
 * bouncing the user to Settings; C13 — the Town Hall back-stack (the
 * More sheet's Town Hall row returns to the last room and marks the
 * navigation so the C12 scroll restore runs).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const navSrc = readFileSync(new URL("./NavShell.tsx", import.meta.url), "utf8");
const shellSrc = readFileSync(new URL("./townhall/TownhallShell.tsx", import.meta.url), "utf8");
const chatSrc = readFileSync(
  new URL("./../app/(townhall)/chat/[room]/ChatRoomClient.tsx", import.meta.url),
  "utf8",
);
const boardSrc = readFileSync(
  new URL("./../app/(townhall)/forum/[board]/BoardClient.tsx", import.meta.url),
  "utf8",
);

describe("NavShell — C11 Create sheet wallet state", () => {
  it("shows the connected account on the two publish rows", () => {
    expect(navSrc).toContain("Connected as ${shortAccount(account)}");
    expect(navSrc).toContain('"Connect wallet to publish"');
    // Only the publish rows get the wallet sub — New post and Create
    // an event keep their plain subs.
    expect(navSrc).toMatch(/choice\.href !== "\/builder" && choice\.href !== "\/marketplace\/sell"/);
  });

  it("renders the wallet sub through createSub in the Create sheet", () => {
    expect(navSrc).toContain("createSub(c, account)");
  });
});

describe("NavShell — C13 Town Hall back-stack", () => {
  it("the More sheet's Town Hall row returns to the last room", () => {
    expect(navSrc).toContain("readLastTownhallLocation(sessionStorage)");
    expect(navSrc).toContain('r.href === "/forum" ? townhallHref : r.href');
  });

  it("the Town Hall row marks the navigation so C12 scroll restore runs", () => {
    expect(navSrc).toContain('if (r.href === "/forum") markViaBar();');
    expect(navSrc).toContain('sessionStorage.setItem("vs-nav-via-bar", "1")');
  });

  it("TownhallShell records the room on every Town Hall navigation", () => {
    expect(shellSrc).toContain("recordTownhallLocation(sessionStorage, pathname)");
  });

  it("the chat composer persists its draft per room and restores it", () => {
    expect(chatSrc).toContain("readDraft(sessionStorage, draftPath)");
    expect(chatSrc).toContain("writeDraft(sessionStorage, draftPath, body)");
    expect(chatSrc).toContain("`/chat/${room}`");
  });

  it("the board composer persists its draft per board and restores it", () => {
    expect(boardSrc).toContain("readDraft(sessionStorage, draftPath)");
    expect(boardSrc).toContain("writeDraft(sessionStorage, draftPath, body)");
    expect(boardSrc).toContain("`/forum/${board}`");
  });
});
