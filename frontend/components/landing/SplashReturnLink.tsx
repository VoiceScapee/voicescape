"use client";

import { useEffect, useState } from "react";
import { SHOW_SPLASH_EVENT } from "@/components/Splash";
import { isSeasonActive } from "@/lib/season";

/**
 * The way back to the splash (Dec 6 2026 — Brandon: once dismissed,
 * there was no way to get back to the landing screen).
 *
 * Placement — the homepage footer, in the same row as the other footer
 * links, styled like them. Why the footer and not the nav or a new
 * floating button:
 * - The splash only exists on the landing page (`app/page.tsx`), so
 *   the way back lives on the landing page too. From anywhere else
 *   it's Home → footer, one extra tap.
 * - No new nav destination: the nav is being simplified by a separate
 *   pass right now, and a floating button would collide with the Buddy
 *   FAB (which already has a rest-position overlap history).
 * - A visitor who dismissed the splash and scrolled the homepage
 *   ends up at the footer — the control is where they land.
 *
 * Seasonal by construction: the runtime `isSeasonActive()` check (not
 * a build-time one, so a statically rendered page can't keep it past
 * the season) hides it the day after SEASON_END (Jan 1, 2027). When
 * the splash goes, the control goes.
 *
 * Plain-words label, hardcoded English like the other seasonal strings
 * ("Merry Christmas", "Under the tree") — no "splash", no "replay"
 * jargon. It is a <button>, not a link: it re-opens a screen, it does
 * not navigate anywhere.
 */
export default function SplashReturnLink() {
  const [seasonal, setSeasonal] = useState(false);

  // Runtime check so the control dies with the season even on a
  // statically rendered page (same pattern as Splash itself).
  useEffect(() => {
    setSeasonal(isSeasonActive());
  }, []);

  if (!seasonal) return null;

  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent(SHOW_SPLASH_EVENT))}
      aria-label="See the Christmas tree and presents again"
      style={{
        background: "none",
        border: "none",
        padding: "14px 8px",
        margin: "0 8px",
        font: "inherit",
        fontSize: 13,
        color: "var(--vs-soft-link)",
        cursor: "pointer",
      }}
    >
      🎄 See the Christmas tree
    </button>
  );
}
