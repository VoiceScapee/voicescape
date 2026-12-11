"use client";

/**
 * Community pulse — three real on-chain numbers for the landing page.
 *
 * (a) blockpages registered on chain and (b) tips settled on chain come from
 * /api/chain/stats (official Hedera mainnet mirror node, 15-min server
 * cache); (c) the 98% creator share is the fixed on-chain split (static).
 * Only the two mirror-node numbers carry the LIVE badge — the 98% is a
 * fixed constant, not a live read, so it never wears one. The badge also
 * stays off while a number is still loading ("—" is not a live number).
 *
 * Honesty contract: while loading, show an honest shimmer skeleton with "—"
 * (never invented numbers); on error, the whole strip disappears — the page
 * never fabricates numbers.
 */
import { useEffect, useState } from "react";
import { T } from "@/components/T";
import { useLanguage } from "@/lib/i18n/LanguageContext";

interface ChainStats {
  pages: number | null;
  tips: number | null;
  purchases: number | null;
  x402: number | null;
}

function Stat({
  value,
  labelKey,
  loading,
  live = false,
}: {
  value: string;
  labelKey: "landing.pulsePages" | "landing.pulseTips" | "landing.pulseShare";
  loading: boolean;
  /**
   * True only for a number read live from the mirror node (pages, tips).
   * The fixed 98% split is static — it never gets the badge.
   */
  live?: boolean;
}) {
  return (
    <div className="vs-card vs-stat vs-pulse-stat">
      {live && !loading && (
        <span className="vs-stat-live">
          <span className="vs-stat-live-dot" aria-hidden="true" />
          <T k="landing.liveBadge" />
        </span>
      )}
      <div
        className={`vs-mono vs-stat-value${loading ? " vs-anim-shimmer" : ""}`}
      >
        {loading ? "—" : value}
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
          if (
            json.pages == null ||
            json.tips == null ||
            json.purchases == null ||
            json.x402 == null
          )
            setFailed(true);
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
  const pagesValue = stats && stats.pages != null ? fmt(stats.pages) : "—";
  const tipsValue = stats && stats.tips != null ? fmt(stats.tips) : "—";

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
          live
        />
        <Stat
          value={tipsValue}
          labelKey="landing.pulseTips"
          loading={loading}
          live
        />
        <Stat
          value="98%"
          labelKey="landing.pulseShare"
          loading={loading}
        />
      </div>
      {/* Reconcile the two true numbers where they sit (Dec 11 2026,
          Boardy live-page read): the pulse counts tips; the rails
          card counts everything. The caption shows the split —
          tips + purchases + the x402 gateway sale, labelled as the
          x402 one — so a stranger never has to guess why the numbers differ. */}
      {!loading && stats && (
        <p
          className="vs-mono"
          style={{
            margin: "10px 0 0",
            fontSize: 13,
            color: "var(--vs-muted)",
            textAlign: "center",
          }}
        >
          {fmt((stats.tips ?? 0) + (stats.purchases ?? 0) + (stats.x402 ?? 0))}{" "}
          <T k="landing.pulseSettledTotal" />
          {": "}
          {fmt(stats.tips ?? 0)} <T k="everyone.railsTips" />
          {" + "}
          {fmt(stats.purchases ?? 0)} <T k="everyone.railsPurchases" />
          {" + "}
          {fmt(stats.x402 ?? 0)} <T k="landing.railsX402" />
        </p>
      )}
    </section>
  );
}
