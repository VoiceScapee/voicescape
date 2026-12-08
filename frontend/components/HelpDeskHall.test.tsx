import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import HelpDeskHall from "./HelpDeskHall";

// The wallet bridge is an untouched mount (it registers window bridges in
// effects, which never run under renderToStaticMarkup); stub it so the
// Hall's own markup is what this file tests.
vi.mock("@/components/AssistantWalletBridge", () => ({
  default: () => null,
}));

/**
 * The Help Desk Hall: the desk as its own named section on /intros —
 * terminal title bar with a live pill, the Ask Voicescape lede and
 * "How the assistant works" (copy unchanged), the composed desk app
 * mounts in their old order, the desk floor below the chat, and a status
 * bar with the last hand-off receipt, the re-check promise, and the 15s
 * timeout. Rendered to static markup: no browser, no fetch, no storage.
 */

function render() {
  return renderToStaticMarkup(<HelpDeskHall />);
}

describe("HelpDeskHall", () => {
  it("keeps the assistant anchor and class so deep links still land", () => {
    const html = render();
    expect(html).toContain('id="assistant"');
    expect(html).toContain('class="assistant vs-card"');
    expect(html).toContain('aria-labelledby="assistant-heading"');
  });

  it("shows the terminal title bar with the live pill in its checking state", () => {
    const html = render();
    expect(html).toContain("voicescape — help desk");
    expect(html).toContain("Checking desks…");
  });

  it("keeps the Ask Voicescape lede and how-it-works copy unchanged", () => {
    const html = render();
    expect(html).toContain("Ask Voicescape");
    expect(html).toContain("Every fact comes from the site or the chain");
    expect(html).toContain("How the assistant works");
    expect(html).toContain("never sent to Voicescape");
    expect(html).toContain("/intros/api/a2a");
  });

  it("keeps the desk app mounts in their old order", () => {
    const html = render();
    expect(html).toContain('id="assistant-status"');
    expect(html).toContain('id="agent-app"');
    expect(html).toContain('src="/site.js"');
    const statusAt = html.indexOf('id="assistant-status"');
    const appAt = html.indexOf('id="agent-app"');
    const scriptAt = html.indexOf('src="/site.js"');
    expect(statusAt).toBeLessThan(appAt);
    expect(appAt).toBeLessThan(scriptAt);
  });

  it("mounts the desk floor below the chat", () => {
    const html = render();
    expect(html).toContain("Desk floor");
    expect(html).toContain('id="desk-floor"');
    const appAt = html.indexOf('id="agent-app"');
    const floorAt = html.indexOf('id="desk-floor"');
    expect(floorAt).toBeGreaterThan(appAt);
  });

  it("shows the honest empty status bar: no hand-offs yet, re-check promise, 15s timeout", () => {
    const html = render();
    expect(html).toContain("No hand-offs yet this visit");
    expect(html).toContain("The desk checks again before it hands off");
    expect(html).toContain("15s timeout");
    expect(html).not.toContain("Copy receipt");
  });

  it("mounts the wallet bridge (source-level: stubbed in the render above)", () => {
    const src = readFileSync(join(__dirname, "HelpDeskHall.tsx"), "utf8");
    expect(src).toContain('import AssistantWalletBridge from "@/components/AssistantWalletBridge"');
    expect(src).toContain("<AssistantWalletBridge />");
  });

  it("forwards onDesksLoaded to the desk floor (source-level)", () => {
    // Dec 8 2026 tabs rebase: the optional prop lets the tabs wrapper
    // read the live counts for the "Help Desk · N live" tab label. The
    // Hall's own live pill works without it; desk logic untouched.
    const src = readFileSync(join(__dirname, "HelpDeskHall.tsx"), "utf8");
    expect(src).toContain(
      "onDesksLoaded?: (counts: { total: number; live: number } | null) => void",
    );
    expect(src).toContain("<PeerPicker onDesksLoaded={onDesksLoaded} />");
    expect(src).toContain("onDesksLoadedProp?.(counts)");
  });

  it("sits flush in its tab panel — no top margin of its own", () => {
    // Dec 8 2026 tabs rebase: the tab wrapper owns the spacing; the
    // Hall's old marginTop: 20 belonged to its "above the board" mount.
    // (The desk floor and status bar inside keep their own 20px — only
    // the section's own top margin goes to 0.)
    const html = render();
    expect(html).toContain(
      '<section id="assistant" class="assistant vs-card" style="margin-top:0"',
    );
  });
});

describe("/intros page order around the Hall", () => {
  // Skipped Dec 8 2026 (tabs rebase): the Hall's old mount — lede →
  // Go further → Hall → claim strip → board, page-star above the board
  // — is superseded by the tabs direction (scope §2b/§2c). The Hall now
  // mounts as the Help Desk tab panel, which Worker B's tab wrapper
  // owns; this order assertion moves there with it. page.tsx is
  // master's version until the wrapper lands, so the mount is
  // deliberately absent here — not a regression.
  it.skip("goes lede → Go further → Hall → claim strip → board", () => {
    const page = readFileSync(join(__dirname, "..", "app", "intros", "page.tsx"), "utf8");
    const goFurtherAt = page.indexOf("Go further");
    const hallAt = page.indexOf("<HelpDeskHall />");
    const claimAt = page.indexOf("Link your intro");
    const boardAt = page.indexOf("{intros.map");
    expect(goFurtherAt).toBeGreaterThan(-1);
    expect(hallAt).toBeGreaterThan(goFurtherAt);
    expect(claimAt).toBeGreaterThan(hallAt);
    expect(boardAt).toBeGreaterThan(claimAt);
    // The claim strip is a compact strip below the Hall, not a competing card.
    expect(page).toContain("Posted an intro and since claimed a blockpage?");
    expect(page).toContain("<IntrosClaimForm />");
    // The old flat assistant section is gone; the Hall owns the anchor.
    expect(page).not.toContain('id="assistant"');
    expect(page).not.toContain("<PeerPicker />");
  });
});
