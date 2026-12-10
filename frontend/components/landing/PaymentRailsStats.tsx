"use client";

/**
 * Payment rails — settled transactions by payment method, for the
 * Community Pulse area (sibling of ChainPulseStats, rendered right
 * after it on the landing page).
 *
 * Lanes come from /api/chain/stats (official Hedera mainnet mirror
 * node for the contract lanes, same KV store the x402 verify/award
 * paths read for the x402 lane — 15-min server cache). Every rail
 * gets its own row — nothing is folded into a combined bucket:
 *   - tips = tipPage calls straight through the Tips contract,
 *     98% creator / 2% platform in one transaction.
 *   - purchases = buyListing calls (badges & listings) through the
 *     same Tips contract, same 98/2 split in one transaction.
 *   - x402 = recorded x402 payments (seller 100%, 2% forwarded after).
 *   - total = tips + purchases + x402.
 *
 * Honesty contract (same as ChainPulseStats): while loading, show an
 * honest shimmer skeleton with "—" (never invented numbers); on error
 * or when any lane is null, the whole card disappears — the page never
 * fabricates numbers. The LIVE badge stays off while loading ("—" is
 * not a live number). No count is ever hardcoded: every number arrives
 * from the endpoint at render time.
 *
 * HashScan links use the house format (hashscan.io/mainnet/contract/<id>
 * and /mainnet/account/<id>, same as the blockpage and status pages) —
 * never placeholder paths.
 */
import { useEffect, useState } from "react";
import ExternalLink from "@/components/ExternalLink";
import { T } from "@/components/T";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { TIPS_ID, TREASURY_ID } from "@/lib/server/chain-stats";

interface ChainStats {
  pages: number | null;
  tips: number | null;
  purchases: number | null;
  x402: number | null;
}

const TIPS_HASHSCAN_URL = `https://hashscan.io/mainnet/contract/${TIPS_ID}`;
const TREASURY_HASHSCAN_URL = `https://hashscan.io/mainnet/account/${TREASURY_ID}`;

export function PaymentRailsStats() {
  const { t, lang } = useLanguage();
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
          // Nulls mean a lane could not be read server-side — hide the
          // card. A missing x402 lane (directory cache unreadable) hides
          // it even when the mirror lanes counted fine.
          if (json.tips == null || json.purchases == null || json.x402 == null) {
            setFailed(true);
          } else {
            setStats(json);
          }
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

  // Error: hide the card entirely. Never fabricate numbers.
  if (failed) return null;

  const loading = stats === null;
  const fmt = (n: number): string => {
    try {
      return new Intl.NumberFormat(lang).format(n);
    } catch {
      return String(n);
    }
  };
  // stats only set when all three lanes are non-null (nulls → failed).
  const total =
    stats && stats.tips != null && stats.purchases != null && stats.x402 != null
      ? stats.tips + stats.purchases + stats.x402
      : null;
  const value = (n: number | null): string => (n == null ? "—" : fmt(n));

  return (
    <section
      className="vs-section"
      style={{ paddingTop: 0 }}
      aria-label={t("landing.railsLabel")}
    >
      <div className="vs-card vs-stat" style={{ padding: "20px 18px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <span
            className="vs-mono"
            style={{
              fontSize: "0.75rem",
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              opacity: 0.8,
            }}
          >
            <T k="landing.railsLabel" />
          </span>
          {!loading && (
            <span className="vs-mono" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", color: "var(--vs-live-ok)" }}>
              <span className="vs-stat-live-dot" aria-hidden="true" />
              <T k="landing.railsLive" />
            </span>
          )}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 12,
            paddingBottom: 10,
            marginBottom: 10,
            borderBottom: "1px solid var(--vs-border)",
          }}
        >
          <span style={{ fontSize: "1rem" }}>
            <T k="landing.railsTotal" />
          </span>
          <strong
            className={`vs-mono vs-stat-value${loading ? " vs-anim-shimmer" : ""}`}
          >
            {value(total)}
          </strong>
        </div>

        <dl style={{ margin: "0 0 12px", display: "grid", gap: 6, fontSize: "0.92rem" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
            <dt style={{ margin: 0, opacity: 0.88 }}>
              <T k="landing.railsTips" />
            </dt>
            <dd
              className={`vs-mono${loading ? " vs-anim-shimmer" : ""}`}
              style={{ margin: 0, fontWeight: 600 }}
            >
              {value(stats?.tips ?? null)}
            </dd>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
            <dt style={{ margin: 0, opacity: 0.88 }}>
              <T k="landing.railsPurchases" />
            </dt>
            <dd
              className={`vs-mono${loading ? " vs-anim-shimmer" : ""}`}
              style={{ margin: 0, fontWeight: 600 }}
            >
              {value(stats?.purchases ?? null)}
            </dd>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
            <dt style={{ margin: 0, opacity: 0.88 }}>
              <T k="landing.railsX402" />
            </dt>
            <dd
              className={`vs-mono${loading ? " vs-anim-shimmer" : ""}`}
              style={{ margin: 0, fontWeight: 600 }}
            >
              {value(stats?.x402 ?? null)}
            </dd>
          </div>
        </dl>

        <p style={{ margin: 0, fontSize: "0.78rem", lineHeight: 1.45, opacity: 0.78 }}>
          <T k="landing.railsSplit" />
          {" · "}
          <ExternalLink href={TIPS_HASHSCAN_URL} style={{ color: "inherit", textUnderlineOffset: 2 }}>
            <T k="landing.railsTipsLink" />
          </ExternalLink>
          {" · "}
          <ExternalLink href={TREASURY_HASHSCAN_URL} style={{ color: "inherit", textUnderlineOffset: 2 }}>
            <T k="landing.railsTreasuryLink" />
          </ExternalLink>
        </p>
      </div>
    </section>
  );
}
