"use client";

/**
 * Community pulse — three real on-chain numbers for the landing page.
 *
 * (a) blockpages registered on chain and (b) tips settled on chain come from
 * /api/chain/stats (official Hedera mainnet mirror node, 15-min server
 * cache); (c) the 98% creator share is the fixed on-chain split (static).
 * Every stat carries the LIVE badge because the numbers are real.
 *
 * Honesty contract: while loading, show a shimmer skeleton block (never
 * a dash glyph, never invented numbers); on error, the whole strip
 * disappears — the page never fabricates numbers. The 98% creator share
 * is a constant, so its card renders immediately and never shows a
 * loading state.
 */
import { useEffect, useState } from "react";
import { T } from "@/components/T";
import { useLanguage } from "@/lib/i18n/LanguageContext";

interface ChainStats {
  pages: number | null;
  tips: number | null;
}

function Stat({
  value,
  labelKey,
  loading,
}: {
  value: string;
  labelKey: "landing.pulsePages" | "landing.pulseTips" | "landing.pulseShare";
  loading: boolean;
}) {
  return (
    <div className="vs-card vs-stat vs-pulse-stat">
      <span className="vs-stat-live">
        <span className="vs-stat-live-dot" aria-hidden="true" />
        <T k="landing.liveBadge" />
      </span>
      <div
        className={`vs-mono vs-stat-value${loading ? " vs-anim-shimmer" : ""}`}
        aria-hidden={loading || undefined}
      >
        {loading ? (
          <span
            aria-hidden="true"
            style={{ display: "inline-block", width: "3ch", height: "1em" }}
          />
        ) : (
          value
        )}
      </div>
      <div className="vs-stat-label">
        <T k={labelKey} />
      </div>
    </div>
  );
}

export function ChainPulseStats() {
  const { lang } = useLanguage();
  const [stats, setStats] = useState<ChainStats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/chain/stats", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setFailed(true);
          return;
        }
        const json = (await res.json()) as ChainStats;
        if (alive) {
          // nulls mean the mirror read failed server-side — hide the strip.
          if (json.pages == null || json.tips == null) setFailed(true);
          else setStats(json);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, []);

  // Error: hide the stat strip entirely. Never fabricate numbers.
  if (failed) return null;

  const loading = stats === null;
  const fmt = (n: number): string => {
    try {
      return new Intl.NumberFormat(lang).format(n);
    } catch {
      return String(n);
    }
  };
  // stats only set when both lanes are non-null (nulls → failed → hidden).
  // The "" fallbacks are unreachable once loading renders a skeleton and
  // loaded values are always non-null — they exist only so no dash glyph
  // can ever appear in this component.
  const pagesValue = stats && stats.pages != null ? fmt(stats.pages) : "";
  const tipsValue = stats && stats.tips != null ? fmt(stats.tips) : "";

  return (
    <section className="vs-section" style={{ paddingTop: 0 }}>
      <p className="vs-label">
        <T k="landing.pulseLabel" />
      </p>
      <div className="vs-pulse-grid">
        <Stat
          value={pagesValue}
          labelKey="landing.pulsePages"
          loading={loading}
        />
        <Stat
          value={tipsValue}
          labelKey="landing.pulseTips"
          loading={loading}
        />
        <Stat
          value="98%"
          labelKey="landing.pulseShare"
          // Static split (a constant) — renders immediately, never a
          // loading state, even while the other two cards are fetching.
          loading={false}
        />
      </div>
    </section>
  );
}
