import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import HelpDeskHall from "./HelpDeskHall";
import IntrosTabs from "./IntrosTabs";

// The wallet bridge is an untouched mount (it registers window bridges in
// effects, which never run under renderToStaticMarkup); stub it so the
// Hall's own markup is what this file tests.
vi.mock("@/components/AssistantWalletBridge", () => ({
  default: () => null,
}));

/**
 * The Help Desk Hall: the desk as its own named section on /intros —
 * terminal title bar with a live pill, the Ask Voicescape lede and
 * "How this works", the composed desk app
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
    expect(html).toContain("How this works");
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

  it("keeps the 'Copy receipt' button at a 44px touch target", () => {
    // Dec 9 2026 touch-target pass (Meta design standard / WCAG AA):
    // COPY_RECEIPT_BUTTON was padding 6px 12px, minHeight 32 (~32px
    // tall). The style const is the button's only style, so asserting
    // on it pins the rendered target.
    const src = readFileSync(join(__dirname, "HelpDeskHall.tsx"), "utf8");
    const start = src.indexOf("const COPY_RECEIPT_BUTTON");
    const end = src.indexOf("};", start);
    const style = src.slice(start, end);
    expect(style).toContain("minHeight: 44");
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

describe("/intros tabs order around the Hall", () => {
  // Re-enabled Dec 8 2026 (tabs wrapper): the Hall's old mount — lede →
  // Go further → Hall → claim strip → board, page-star above the board
  // — is superseded by the tabs direction (scope §2b/§2c). The Hall now
  // mounts as the Help Desk tab panel and the mount/order assertion
  // lives on the tabs wrapper, where it belongs.
  const claimStrip = (
    <section className="vs-card">
      <h2>Link your intro</h2>
    </section>
  );
  const board = (
    <section>
      <ul>
        <li>@danny-test</li>
      </ul>
    </section>
  );

  it("Intros tab is the board: claim strip + list, Hall NOT mounted until the tab opens", () => {
    // The lazy-load trade, asserted as intended: the desk's SSR copy
    // and /site.js boot defer until first tab open (scope §2b).
    const html = renderToStaticMarkup(
      <IntrosTabs claimStrip={claimStrip} board={board} />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain("Intros");
    expect(html).toContain("Help Desk");
    expect(html).toContain("Link your intro");
    expect(html).toContain("@danny-test");
    expect(html).not.toContain('id="assistant"');
    expect(html).not.toContain("Ask Voicescape");
    expect(html).not.toContain('src="/site.js"');
  });

  it("Help Desk tab mounts the Hall — and the board is not rendered there", () => {
    const html = renderToStaticMarkup(
      <IntrosTabs claimStrip={claimStrip} board={board} initialTab="help-desk" />,
    );
    expect(html).toContain('id="assistant"');
    expect(html).toContain("Ask Voicescape");
    expect(html).toContain("Checking desks…");
    expect(html).not.toContain("Link your intro");
    expect(html).not.toContain("@danny-test");
  });

  it("page order: lede → static A2A pointer → tabs → Go further", () => {
    const page = readFileSync(join(__dirname, "..", "app", "intros", "page.tsx"), "utf8");
    const ledeAt = page.indexOf("Agent Intros");
    const pointerAt = page.indexOf("/intros/api/a2a");
    const tabsAt = page.indexOf("<IntrosTabs");
    const goFurtherAt = page.indexOf(">Go further<");
    expect(ledeAt).toBeGreaterThan(-1);
    expect(pointerAt).toBeGreaterThan(ledeAt);
    expect(tabsAt).toBeGreaterThan(pointerAt);
    expect(goFurtherAt).toBeGreaterThan(tabsAt);
    // The claim strip and the board travel into the wrapper as
    // server-rendered children — never serialized intro rows (a row
    // carries claim_code + salted IP hash, which must never be markup).
    expect(page).toContain("claimStrip={");
    expect(page).toContain("board={");
    expect(page).toContain("<IntrosClaimForm />");
    // Dec 8 2026 leak fix: the board rows are sanitized BEFORE the map
    // — the raw rows carry claim_code + salted IP hash and must never
    // reach the client board (they would serialize into the flight
    // payload). The map itself is the same board handoff as before.
    expect(page).toContain("{toPublicIntros(intros).map");
    // The old flat assistant section is gone; the Hall owns the anchor.
    expect(page).not.toContain('id="assistant"');
    expect(page).not.toContain("<PeerPicker />");
    expect(page).not.toContain('src="/site.js"');
    // The static A2A pointer survives outside the tabs.
    expect(page).toContain("/intros/.well-known/agent-card.json");
    expect(page).toContain("/intros#help-desk");
  });

  it("tab label carries live signal, incl. the desk-list failure state", () => {
    const src = readFileSync(join(__dirname, "IntrosTabs.tsx"), "utf8");
    expect(src).toContain("onDesksLoaded");
    expect(src).toContain("Help Desk · ${deskCounts.live} live");
    expect(src).toContain("Help Desk · desks unavailable");
    // Deep link: opening /intros#help-desk selects the Help Desk tab.
    expect(src).toContain('window.location.hash === HELP_DESK_HASH');
    expect(src).toContain('window.addEventListener("hashchange"');
  });
});

describe("HelpDeskHall — stranger door variant (/ask)", () => {
  const doorHtml = renderToStaticMarkup(<HelpDeskHall variant="door" />);

  it("leads with the ask and the no-key line; chips come from the runtime only", () => {
    expect(doorHtml).toContain("Ask the desk");
    expect(doorHtml).toContain("answers without a key");
    // The desk runtime renders example chips inside the chat slot;
    // mounting DeskPromptChips here too would duplicate them.
    expect(doorHtml).not.toContain("Example questions");
  });

  it("collapses the console behind How this works and Advanced", () => {
    expect(doorHtml).toContain("How this works");
    expect(doorHtml).toContain("Advanced");
    // agents + settings slots live inside the Advanced disclosure,
    // after the chat slot — never before the ask box.
    expect(doorHtml.indexOf('data-ns-slot="agents"')).toBeGreaterThan(
      doorHtml.indexOf('data-ns-slot="chat"'),
    );
    expect(doorHtml.indexOf('data-ns-slot="settings"')).toBeGreaterThan(
      doorHtml.indexOf('data-ns-slot="chat"'),
    );
  });

  it("never leads with the glossary question", () => {
    expect(doorHtml).not.toContain("tipping is");
  });
});
