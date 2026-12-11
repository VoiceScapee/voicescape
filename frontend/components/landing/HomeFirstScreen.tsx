import { T } from "@/components/T";
import { TIPS_ID, TREASURY_ID } from "@/lib/server/chain-stats";
import type { ChainStatsPayload } from "@/lib/server/chain-stats-read";
import { HomeIntroStrip } from "@/components/landing/HomeIntroStrip";

/**
 * Server-rendered first screen (G3, Dec 10 2026) — what a text fetch,
 * a search engine, and a link preview see, and what first paint shows
 * while the session restores.
 *
 * Compact intro strip + feed header skeleton with REAL numbers from
 * the live stats read (the same read the stats API route serves —
 * page.tsx passes it in, nothing here fetches or invents). The markup
 * mirrors the hydrated homepage's own first screen (LandingHome's
 * intro strip + EveryoneFeed's header) so the swap at hydration is
 * seamless — same H1, same 98% line, same numbers, same HashScan links.
 *
 * Honesty contract, same as EveryoneFeed: when any of the tips /
 * purchases / x402 lanes is null, the whole proof block hides — the
 * 98% line is never left standing alone on numbers we don't have.
 * No feed posts here (they load client-side after the session
 * resolves), no signed-in content, no claim CTA — the shell is public
 * first-screen copy and proof, nothing more. The splash is untouched:
 * it still overlays this for humans exactly as before.
 */

const TIPS_HASHSCAN_URL = `https://hashscan.io/mainnet/contract/${TIPS_ID}`;
const TREASURY_HASHSCAN_URL = `https://hashscan.io/mainnet/account/${TREASURY_ID}`;

export function HomeFirstScreen({ stats }: { stats: ChainStatsPayload }) {
  const statsFailed =
    stats.tips === null || stats.purchases === null || stats.x402 === null;
  const total =
    stats.tips !== null && stats.purchases !== null && stats.x402 !== null
      ? stats.tips + stats.purchases + stats.x402
      : null;
  const value = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US"));

  return (
    <>
      <HomeIntroStrip />
      <section className="vs-section" style={{ paddingTop: 8 }}>
        <div style={{ maxWidth: "var(--vs-reading-narrow)", margin: "0 auto" }}>
          <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>
            <T k="everyone.title" />
          </h2>

          {/* The 98% line, once, with live proof beneath it — hidden
              entirely when the stats read fails, never left standing
              alone. */}
          {!statsFailed && (
            <div style={{ marginTop: 6 }}>
              <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "var(--vs-text)" }}>
                <T k="everyone.ninetyEight" />
              </p>
              <p
                className="vs-mono"
                style={{ margin: "4px 0 0", fontSize: 13, color: "var(--vs-muted)" }}
              >
                <T k="landing.railsTotal" />{" "}
                <span>{value(total)}</span>
                {" · "}
                <T k="everyone.railsTips" />{" "}
                <span>{value(stats.tips)}</span>
                {" · "}
                <T k="everyone.railsPurchases" />{" "}
                <span>{value(stats.purchases)}</span>
                {" · "}
                <T k="landing.railsX402" />{" "}
                <span>{value(stats.x402)}</span>
              </p>
              <p style={{ margin: "4px 0 0", fontSize: 13 }}>
                <a
                  href={TIPS_HASHSCAN_URL}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--vs-soft-link)" }}
                >
                  <T k="landing.railsTipsLink" />
                </a>
                {" · "}
                <a
                  href={TREASURY_HASHSCAN_URL}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--vs-soft-link)" }}
                >
                  <T k="landing.railsTreasuryLink" />
                </a>
              </p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
