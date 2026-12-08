"use client";

/**
 * IntrosTabs — the /intros tab wrapper (Dec 8 2026).
 *
 * "Intros" (default) | "Help Desk" — the webseries TabsBlock pattern
 * (real `role="tablist"`, roving tabindex, Arrow/Home/End keys, 44px
 * tap targets). The intros board is unambiguously the main thing on the
 * Intros tab (claim strip above the board); the HelpDeskHall is the
 * desk's own place as the Help Desk tab panel.
 *
 * CONSCIOUS TRADE (Brandon chose tabs with this named, scope §2b): an
 * inactive panel is NOT rendered at all — `{active === tab && ...}`
 * plus `hidden`, exactly like TabsBlock — so the desk's SSR copy and
 * `/site.js` boot defer until the Help Desk tab is first opened. This
 * deliberately inverts the Hall's "no lazy load" decision: the desk
 * boots on demand, when the visitor asked for it. Do NOT "fix" it by
 * pre-rendering the desk.
 *
 * Mitigations for the hidden desk, all in this wrapper / the page:
 * - the tab label carries live signal ("Help Desk · 79 live"), driven
 *   by the Hall's `onDesksLoaded` forwarding prop — including the
 *   `null` desk-list-failure case, which shows "desks unavailable",
 *   never a fake count;
 * - `/intros#help-desk` deep-links straight to the Help Desk tab
 *   (read on mount, and kept in sync on `hashchange`, so the page's
 *   own A2A-pointer link switches the tab too);
 * - the static A2A pointer lives in page.tsx, OUTSIDE the tabs, so
 *   the desk's machine endpoint is discoverable without opening a tab.
 *
 * The board and claim strip arrive as server-rendered children
 * (`ReactNode`), NOT as serialized intro rows: an intro row carries
 * `claim_code` and a salted IP hash that must never appear in markup
 * or in the flight payload. The wrapper renders the nodes it is given
 * and knows nothing about intro data.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import HelpDeskHall from "@/components/HelpDeskHall";

export type IntrosTabId = "intros" | "help-desk";

/** Deep-link hash that selects the Help Desk tab. */
const HELP_DESK_HASH = "#help-desk";

const TAB_BAR: React.CSSProperties = {
  display: "flex",
  gap: 4,
  marginTop: 24,
  borderBottom: "1px solid var(--vs-border)",
};

const TAB: React.CSSProperties = {
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  padding: "10px 14px",
  borderRadius: "10px 10px 0 0",
  border: "1px solid transparent",
  borderBottom: "none",
  marginBottom: -1,
  background: "transparent",
  color: "var(--vs-muted)",
  fontFamily: "inherit",
  fontSize: 15,
  fontWeight: 600,
  lineHeight: 1.4,
  cursor: "pointer",
};

const TAB_ACTIVE: React.CSSProperties = {
  background: "var(--vs-glass)",
  borderColor: "var(--vs-border)",
  color: "var(--vs-text)",
  fontWeight: 700,
};

const PANEL: React.CSSProperties = {
  marginTop: 20,
};

export default function IntrosTabs({
  claimStrip,
  board,
  initialTab = "intros",
}: {
  /** Server-rendered "Link your intro" claim card (Intros tab only). */
  claimStrip: ReactNode;
  /** Server-rendered intros list / empty state (Intros tab only). */
  board: ReactNode;
  /**
   * Which tab renders first. The page leaves this at the default
   * ("intros"); the `#help-desk` hash overrides it on mount. Tests
   * use it to render the Help Desk panel without a browser.
   */
  initialTab?: IntrosTabId;
}) {
  const [active, setActive] = useState<IntrosTabId>(initialTab);
  const [deskCounts, setDeskCounts] = useState<{
    total: number;
    live: number;
  } | null>(null);
  const [deskListError, setDeskListError] = useState(false);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  // Deep link: /intros#help-desk opens the Help Desk tab — on first
  // load and when the hash changes while on the page (the A2A pointer
  // above the tabs links here).
  useEffect(() => {
    const syncFromHash = () => {
      if (window.location.hash === HELP_DESK_HASH) setActive("help-desk");
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, []);

  const selectTab = useCallback((tab: IntrosTabId, focusTab = false) => {
    setActive(tab);
    // Keep the URL shareable without scrolling the page: opening the
    // Help Desk tab writes #help-desk, leaving it clears the hash.
    // replaceState (not a hash assignment) so no hashchange fires.
    const url =
      tab === "help-desk"
        ? `${window.location.pathname}${HELP_DESK_HASH}`
        : window.location.pathname;
    window.history.replaceState(null, "", url);
    if (focusTab) {
      const index = tab === "intros" ? 0 : 1;
      tabRefs.current[index]?.focus();
    }
  }, []);

  const onKeyDown = (e: React.KeyboardEvent, tab: IntrosTabId) => {
    let next: IntrosTabId | null = null;
    if (e.key === "ArrowRight")
      next = tab === "intros" ? "help-desk" : "intros";
    else if (e.key === "ArrowLeft")
      next = tab === "intros" ? "help-desk" : "intros";
    else if (e.key === "Home") next = "intros";
    else if (e.key === "End") next = "help-desk";
    if (next !== null) {
      e.preventDefault();
      selectTab(next, true);
    }
  };

  // Live-signal tab label. Before the desk has ever mounted there is
  // no count to show, so the label is bare "Help Desk" — never a
  // guessed number. A null desk-list result is a failure state, shown
  // as such, not a fake count.
  const onDesksLoaded = useCallback(
    (counts: { total: number; live: number } | null) => {
      if (counts === null) {
        setDeskListError(true);
        return;
      }
      setDeskCounts(counts);
    },
    [],
  );

  const helpDeskLabel = deskListError
    ? "Help Desk · desks unavailable"
    : deskCounts === null
      ? "Help Desk"
      : deskCounts.live === deskCounts.total
        ? `Help Desk · ${deskCounts.live} live`
        : `Help Desk · ${deskCounts.live} of ${deskCounts.total} live`;

  const tabs: { id: IntrosTabId; label: string }[] = [
    { id: "intros", label: "Intros" },
    { id: "help-desk", label: helpDeskLabel },
  ];

  return (
    <>
      <div style={TAB_BAR} role="tablist" aria-label="Intros sections">
        {tabs.map((tab, i) => (
          <button
            key={tab.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`intros-tab-${uid}-${tab.id}`}
            aria-selected={active === tab.id}
            aria-controls={`intros-tabpanel-${uid}-${tab.id}`}
            tabIndex={active === tab.id ? 0 : -1}
            style={active === tab.id ? { ...TAB, ...TAB_ACTIVE } : TAB}
            onClick={() => selectTab(tab.id)}
            onKeyDown={(e) => onKeyDown(e, tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`intros-tabpanel-${uid}-intros`}
        aria-labelledby={`intros-tab-${uid}-intros`}
        hidden={active !== "intros"}
        style={PANEL}
      >
        {active === "intros" && (
          <>
            {claimStrip}
            {board}
          </>
        )}
      </div>

      <div
        role="tabpanel"
        id={`intros-tabpanel-${uid}-help-desk`}
        aria-labelledby={`intros-tab-${uid}-help-desk`}
        hidden={active !== "help-desk"}
        style={PANEL}
      >
        {active === "help-desk" && (
          <HelpDeskHall onDesksLoaded={onDesksLoaded} />
        )}
      </div>
    </>
  );
}
