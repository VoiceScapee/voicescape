"use client";

/**
 * Midnight countdown — Dec 6 2026 (Brandon).
 *
 * A ticking clock on the landing splash AND on the homepage
 * (persisting after the splash is dismissed — same clock, two surfaces).
 * It counts down to local midnight at the start of Jan 1, 2027: the
 * year turns at local midnight, so the target is built in the visitor's
 * own timezone (new Date(y, m, d) is local), never a UTC instant.
 *
 * LABELED, NOT A MYSTERY (Dec 7 2026, Brandon's call: the countdown
 * stays AND gets labeled): the clock says plainly what it is for — the
 * Jan 1 theme turnover, when the holiday theme turns over to the new
 * look. Do NOT re-mystify it: no cryptic whisper, no "something is
 * coming". The label is hardcoded English, the same precedent as the
 * splash's own "Merry Christmas" line: seasonal copy, not interface
 * copy. The unit labels (days/hrs/min/sec) use the existing translated
 * keys, so no new i18n key is needed anywhere.
 *
 * Dies with the season: the component renders nothing once
 * isSeasonActive() is false (Jan 2 onward), so the clock can never
 * linger as a broken or negative timer. On Jan 1 itself the season is
 * still live and the clock sits at 00:00:00:00 with the label flipped
 * to "It's here."
 *
 * Look: midnight in the golden-age Christmas palette — deep pine band,
 * antique-gold mono digits, a slow pulse on the seconds. The seconds
 * pulse honors prefers-reduced-motion (see christmas.css).
 */
import { Fragment, useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { isSeasonActive } from "@/lib/season";

/** Local midnight at the start of Jan 1, 2027. */
export function newYearTargetMs(): number {
  return new Date(2027, 0, 1, 0, 0, 0, 0).getTime();
}

export function countdownParts(targetMs: number, nowMs: number) {
  // Clamped at zero — past the target the clock freezes at 00:00:00:00
  // and reports live, never a negative number.
  const diff = Math.max(0, targetMs - nowMs);
  return {
    days: Math.floor(diff / 86_400_000),
    hours: Math.floor(diff / 3_600_000) % 24,
    mins: Math.floor(diff / 60_000) % 60,
    secs: Math.floor(diff / 1_000) % 60,
    live: diff <= 0,
  };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function NewYearCountdown({ compact = false }: { compact?: boolean }) {
  const { t } = useLanguage();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Season gate: after SEASON_END the shell reverts and the clock is
  // gone from both surfaces at once.
  if (!isSeasonActive()) return null;

  // SSR / pre-hydration: render against the server clock (same pattern
  // as ClarityCountdown); the client takes over on the next tick and a
  // sub-second skew self-corrects.
  const p = countdownParts(newYearTargetMs(), now ?? Date.now());
  const groups = [
    { value: pad2(p.days), label: t("landing.cdDays") },
    { value: pad2(p.hours), label: t("landing.cdHours") },
    { value: pad2(p.mins), label: t("landing.cdMins") },
    { value: pad2(p.secs), label: t("landing.cdSecs") },
  ];

  const digits = (
    <div
      className="vs-mono xmas-countdown-digits"
      role="timer"
      aria-live="off"
      aria-label="Countdown to the new look on January 1 — the holiday theme turns over"
    >
      {groups.map((g, i) => (
        <Fragment key={g.label}>
          <span className="xmas-countdown-group">
            <span
              className={
                i === groups.length - 1
                  ? "xmas-countdown-value xmas-countdown-secs"
                  : "xmas-countdown-value"
              }
            >
              {g.value}
            </span>
            <span className="xmas-countdown-unit">{g.label}</span>
          </span>
          {i < groups.length - 1 && (
            <span className="xmas-countdown-colon" aria-hidden="true">
              :
            </span>
          )}
        </Fragment>
      ))}
    </div>
  );

  // Plain label (Dec 7 2026): the clock counts down to the Jan 1 theme
  // turnover — the holiday theme turns over to the new look. No mystery.
  const whisper = (
    <p className="xmas-countdown-whisper">
      {p.live
        ? "It's here — the new look is live."
        : "New look on Jan 1 — the holiday theme turns over."}
    </p>
  );

  if (compact) {
    return (
      <div className="xmas-countdown xmas-countdown--compact">
        {digits}
        {whisper}
      </div>
    );
  }

  return (
    <section className="vs-section" style={{ paddingTop: 16, paddingBottom: 0 }}>
      <div className="xmas-countdown">
        {digits}
        {whisper}
      </div>
    </section>
  );
}
