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

describe("whole-UI Phase 3 chrome (Dec 11 2026)", () => {
  const src = navSrc;
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

  it("bottom bar is Home/Feed/Office/Messages/Profile, Office middle", () => {
    const bar = src.slice(src.indexOf('className={`vs-bottombar'), src.indexOf('className="vs-rail"'));
    const order = ["nav.home", "nav.feed", "nav.office", "nav.messages", "nav.profile"].map((k) =>
      bar.indexOf(k),
    );
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(bar).toContain('"/#office"');
    expect(bar).toContain('"/#feed"');
    expect(bar).toContain('"/messages"');
    // Office is the raised center slot.
    expect(bar).toMatch(/"office"[^)]*center: true/);
  });

  it("Explore/Agents/Create/More stay reachable (top bar + rail), unread dot stays on More", () => {
    expect(src).toContain("vs-topnav-links");
    expect(src).toContain("vs-topbar-more");
    expect(src).toContain('tapDestination("more")');
    expect(src).toContain('tapDestination("create")');
    // Notifications badge never moves to Messages (honest badges).
    const bar = src.slice(src.indexOf('className={`vs-bottombar'), src.indexOf('className="vs-rail"'));
    expect(bar).not.toContain("badge: true");
  });

  it("MAINNET pill + 44px targets + dark bottom bar", () => {
    expect(src).toContain("vs-mainnet-pill");
    expect(src).toContain("MAINNET");
    expect(css).toMatch(/\.vs-dest \{[^}]*min-height: 56px/);
    expect(css).toMatch(/\.vs-topbar-more \{[^}]*width: 44px/);
    expect(css).toContain("background: rgba(17, 21, 29, 0.94)");
    expect(css).not.toContain("rgba(247, 239, 221");
  });
});
