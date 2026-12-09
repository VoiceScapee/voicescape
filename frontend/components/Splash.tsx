"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Lattice from "./Lattice";
import { ChristmasTree, SplashPresents } from "./ChristmasTree";
import { NewYearCountdown } from "./landing/NewYearCountdown";
import { IconArrowRight } from "./icons";
import { T } from "./T";
import { isSeasonActive } from "@/lib/season";

const ENTERED_KEY = "vs_splash_entered";

/**
 * Re-open the splash from the landing page. The footer carries a "See
 * the Christmas tree" button (SplashReturnLink) that dispatches this
 * event — the splash is one-way by default (localStorage
 * `vs_splash_entered`), and this is the way back. The listener guards
 * on the season, so the splash can only re-open while the season is
 * live even if some other caller dispatches the event after SEASON_END.
 */
export const SHOW_SPLASH_EVENT = "vs:show-splash";

/**
 * Dispatched from dismissSplash() when the splash goes away — the
 * Discord-connect popup (Dec 7 2026) listens for it and only shows
 * after the splash is gone, never stacked on top of it.
 */
export const SPLASH_DISMISSED_EVENT = "vs:splash-dismissed";

function hasEntered(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(ENTERED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Opening screen: lattice canvas, blurred gradient orbs, the official
 * Voicescape logo lockup, the brand tagline and an Enter CTA.
 *
 * The splash is a brand interstitial, not a second homepage — the value
 * proposition lives on the landing page below. It is a fixed full-viewport
 * the landing flow. Page scroll is locked while it is up, and only an
 * explicit Enter click dismisses it (it unmounts and is skipped on this
 * browser from then on).
 */
export default function Splash() {
  const [entered, setEntered] = useState(false);

  // Skip the splash if the user already entered on this browser.
  // Done in an effect (not render) to keep SSR and first paint identical.
  useEffect(() => {
    if (hasEntered()) setEntered(true);
  }, []);

  // Way back (Dec 6 2026): once dismissed there was no way to see the
  // splash again. The footer button dispatches SHOW_SPLASH_EVENT;
  // clear the entered flag (state + storage) so the full splash — tree
  // and presents — opens again. Season-guarded: after SEASON_END the
  // splash stays a plain brand interstitial, so re-opening it would
  // show a tree-less screen; the footer button is gone by then too.
  useEffect(() => {
    const showAgain = () => {
      if (!isSeasonActive()) return;
      try {
        localStorage.removeItem(ENTERED_KEY);
      } catch {
        // localStorage unavailable — state alone still re-opens it
      }
      setEntered(false);
    };
    window.addEventListener(SHOW_SPLASH_EVENT, showAgain);
    return () => window.removeEventListener(SHOW_SPLASH_EVENT, showAgain);
  }, []);

  // Lock page scroll while the splash overlay is up; release it the
  // moment the user enters.
  useEffect(() => {
    if (entered) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [entered]);

  if (entered) return null;

  const handleEnter = () => {
    dismissSplash();
    // Splash unmounts on the next paint; then glide to the content.
    requestAnimationFrame(() => {
      document.getElementById("enter")?.scrollIntoView({ behavior: "smooth" });
    });
  };

  // A present tap is an explicit exit exactly like Enter: mark the
  // splash entered and unmount it synchronously, so the destination —
  // or its loading state on a slow route — is visible at once. Round 3
  // diagnosis: without this, the /#office anchor scrolls behind the
  // overlay and slow routes (Vision / Buddy / Radio, ~6s of server
  // fetching) read as dead taps. Presents must NOT scroll to #enter —
  // the link's own navigation (or the anchor scroll) owns that.
  const dismissSplash = () => {
    try {
      localStorage.setItem(ENTERED_KEY, "1");
    } catch {
      // localStorage unavailable — splash just shows again next load
    }
    setEntered(true);
    // The Discord popup waits for this — it must never stack on the splash.
    window.dispatchEvent(new Event(SPLASH_DISMISSED_EVENT));
  };

  // Golden-age Christmas (Dec 6 2026 round 2): in season the splash
  // grows a decorated tree with clickable presents under the Enter
  // button. Off-season the splash is exactly the brand interstitial
  // it always was — the tree dies with the season.
  const seasonal = isSeasonActive();

  const stagger = (i: number): React.CSSProperties => ({
    animationDelay: `${i * 0.14}s`,
  });

  return (
    <section
      className="vs-splash"
      style={{
        position: "fixed",
        inset: 0,
        // Snow stacking (Dec 6 2026 round 2): snowfall is z-index 60
        // and must drift OVER the splash on the landing page, so the
        // splash sits one step below it at 59 — still above the bottom
        // bar / rail (50), still below toasts (90) and the More/Create
        // sheets (100). The Buddy FAB/panel stay at 60, above the
        // splash, so Buddy remains reachable from the landing screen.
        // Flakes are pointer-events: none, so nothing here loses a tap.
        zIndex: 59,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
      aria-label="Voicescape splash"
    >
      <Lattice density={0.9} tone={isSeasonActive() ? "light" : "dark"} />

      {/* gradient orbs */}
      <div
        aria-hidden="true"
        className="vs-anim-float vs-splash-orb-a"
        style={{
          position: "absolute",
          width: 520,
          height: 520,
          left: "-140px",
          top: "-120px",
          borderRadius: "50%",
          filter: "blur(40px)",
          pointerEvents: "none",
        }}
      />
      <div
        aria-hidden="true"
        className="vs-anim-float vs-splash-orb-b"
        style={{
          position: "absolute",
          width: 460,
          height: 460,
          right: "-120px",
          bottom: "-110px",
          borderRadius: "50%",
          filter: "blur(40px)",
          animationDelay: "-3.5s",
          pointerEvents: "none",
        }}
      />

      <div
        style={{
          position: "relative",
          zIndex: 1,
          textAlign: "center",
          padding: seasonal ? "12px 20px calc(12px + env(safe-area-inset-bottom))" : "48px 24px",
          maxWidth: 760,
          width: "100%",
          // In season the column stretches to the viewport so the tree
          // (flex: 1, min-height: 0) absorbs every spare pixel and the
          // Enter button + presents never get pushed off-screen at 375px.
          height: seasonal ? "100dvh" : undefined,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: seasonal ? 8 : 20,
        }}
      >
        {seasonal && (
          <p className="xmas-script vs-anim-fade-up" aria-hidden="true">
            Merry Christmas
          </p>
        )}
        <div style={{ position: "relative", width: "min(760px, 94vw)" }}>
          <div
            aria-hidden="true"
            className="vs-anim-ripple"
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: "min(560px, 72vw)",
              aspectRatio: "1",
              borderRadius: "50%",
              border: "2px solid rgba(130,89,239,0.55)",
              pointerEvents: "none",
            }}
          />
          <div
            aria-hidden="true"
            className="vs-anim-ripple"
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: "min(560px, 72vw)",
              aspectRatio: "1",
              borderRadius: "50%",
              border: "2px solid rgba(0,49,255,0.5)",
              animationDelay: "-1.7s",
              pointerEvents: "none",
            }}
          />
          <div className="vs-anim-logo" style={{ position: "relative" }}>
          <Image
            src="/voicescape-logo-splash.webp"
            alt="Voicescape — blockpages for humans and AI alike"
            width={840}
            height={280}
            priority
            // The lockup renders at min(560px, 72vw) — tell the loader
            // so a 375px phone gets a small variant, not w=1920 (Dec 9
            // 2026 human polish: live crawl requested w=1920&q=75).
            sizes="(max-width: 600px) 72vw, 560px"
            style={{
              width: "100%",
              height: "auto",
              // The lockup is a transparent PNG-style WebP — no baked
              // background, so it melts straight into the splash.
            }}
          />
          </div>
        </div>
        <p
          className="vs-anim-fade-up"
          style={{
            ...stagger(0),
            margin: 0,
            fontSize: "clamp(1.25rem, 3.4vw, 1.8rem)",
            fontWeight: 600,
            color: "var(--vs-text)",
          }}
        >
          <T k="splash.tagline" />
        </p>
        <div className="vs-anim-fade-up" style={stagger(1)}>
          <button
            type="button"
            onClick={handleEnter}
            className="vs-btn vs-btn-primary vs-anim-cta-glow"
            style={{ fontSize: 19, padding: "16px 40px", cursor: "pointer" }}
          >
            <T k="splash.enter" />
            <IconArrowRight size={20} />
          </button>
        </div>
        {seasonal && (
          <>
            {/* Midnight countdown (Dec 6 2026, moved above the tree
                Dec 7 2026 — Brandon: "Clock needs to go above the
                tree"): the same ominous clock as the homepage, in
                compact form directly above the tree. Same component,
                same target — it persists on the page after the splash
                is dismissed. */}
            <div
              className="vs-anim-fade-up"
              style={{ ...stagger(2), width: "100%", display: "flex", justifyContent: "center" }}
            >
              <NewYearCountdown compact />
            </div>
            {/* Tree BELOW the Enter button (Brandon's layout call): it
                flexes to the leftover viewport height, so at 375px the
                button stays on-screen and the tree simply draws shorter. */}
            <div
              aria-hidden="true"
              className="vs-anim-fade-up"
              style={{
                ...stagger(3),
                flex: "1 1 auto",
                minHeight: 0,
                width: "100%",
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "center",
              }}
            >
              <ChristmasTree />
            </div>
            <div className="vs-anim-fade-up" style={{ ...stagger(4), width: "100%" }}>
              <SplashPresents onNavigate={dismissSplash} />
            </div>
          </>
        )}
      </div>

    </section>
  );
}
