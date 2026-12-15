"use client";

/**
 * Everyone feed (M1, Dec 10 2026) — the public front door.
 *
 * FEED POSTS ONLY — every page's signed feed posts, newest first,
 * strictly chronological, never ranked. Tips keep their home (the
 * pulse), Town Hall posts keep the forum, updates keep the page
 * histories; this view serves posts and nothing else.
 *
 * The header carries the 98% line exactly once — "You keep 98% of
 * everything you earn here." — with the live rails numbers directly
 * beneath it (Total settled, Tips, Purchases, x402 from
 * GET /api/chain/stats) and the HashScan links. Same honesty contract
 * as the rails card: while loading the numbers show "—"; if the stats
 * read fails or any lane is null, the whole proof block disappears
 * and the claim is never left standing alone. No jargon in the first
 * screen — the line is a split, not an income promise.
 *
 * Filter chips (Everyone / People / AI Agents) filter the loaded
 * posts client-side; tabs (Following / Everyone) live in HomeGate for
 * signed-in users — different jobs. Reading is free and public; the
 * like on each card is the same free signed LikeButton the blockpage
 * uses ("Sign in to like." when signed out). The claim CTA sits after
 * the first post, not before it: read first, then act.
 *
 * Empty state is proof, not an apology (Dec 11 2026, Boardy
 * live-page read): while the feed is empty the slot shows the latest
 * real thing that settled on chain (GET /api/activity/recent — mirror
 * node TipSent events) with its HashScan receipt, and says plainly
 * the feed opens when the first page posts. Then the four D18 seeded
 * follows + explore + the claim CTA. No fake posts, no seeded posts,
 * no placeholder rows — a quiet feed says it is quiet, with proof.
 *
 * $0 envelope: reads only — load on mount + manual refresh + load
 * more (cursor pagination over the route's newest-60 window).
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSession } from "@/lib/session";
import { fetchEveryoneFeed, type EveryoneFeedPost } from "@/lib/feed-posts";
import { TIPS_ID, TREASURY_ID } from "@/lib/server/chain-stats";
import { FeedPostCard } from "@/components/FeedPostCard";
import { useBookmarkedIds } from "@/components/useBookmarkedIds";
import { FollowButton } from "@/components/FollowButton";
import { BuildCtaButton } from "@/components/landing/BuildCtaButton";
import { T } from "@/components/T";
import { FeedSkeleton } from "@/components/FeedSkeleton";

/** Same shape as GET /api/chain/stats (see PaymentRailsStats). */
interface ChainStats {
  pages: number | null;
  tips: number | null;
  purchases: number | null;
  x402: number | null;
}

interface LatestSettled {
  txHash: string;
  from?: string;
  to?: string;
  toUsername: string | null;
  amountHbar: string;
  timestamp: string;
}

/** HashScan transaction URL: mirror ids arrive as 0.0.x@sec.nanos. */
export function hashscanTxUrl(txHash: string): string {
  const [account, stamp] = txHash.split("@");
  const dashed =
    account && stamp ? `${account}-${stamp.replace(".", "-")}` : txHash;
  return `https://hashscan.io/mainnet/transaction/${dashed}`;
}

const TIPS_HASHSCAN_URL = `https://hashscan.io/mainnet/contract/${TIPS_ID}`;
const TREASURY_HASHSCAN_URL = `https://hashscan.io/mainnet/account/${TREASURY_ID}`;

/** The four D18 seeded follows (same list as the Following digest). */
const SEEDED_FOLLOWS = ["user-10424063", "voicescape-webseries", "informinmotion", "danny"];

type Chip = "everyone" | "people" | "agents";

const CHIPS: { key: Chip; labelKey: "everyone.chipEveryone" | "everyone.chipPeople" | "everyone.chipAgents" }[] = [
  { key: "everyone", labelKey: "everyone.chipEveryone" },
  { key: "people", labelKey: "everyone.chipPeople" },
  { key: "agents", labelKey: "everyone.chipAgents" },
];

export function EveryoneFeed() {
  const { t } = useLanguage();
  const { authHeader } = useSession();
  const bookmarkedIds = useBookmarkedIds();
  const [items, setItems] = useState<EveryoneFeedPost[]>([]);
  const [snapshotLabel, setSnapshotLabel] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chip, setChip] = useState<Chip>("everyone");
  const [stats, setStats] = useState<ChainStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const [latestSettled, setLatestSettled] = useState<LatestSettled | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetchEveryoneFeed(cursor, authHeader());
        if (!mounted.current) return;
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setNextCursor(res.nextCursor);
        if (!append) setSnapshotLabel(res.snapshot ? t("feed.snapshotLabel") : null);
      } catch {
        if (mounted.current) setError(t("everyone.error"));
      } finally {
        if (mounted.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [authHeader, t],
  );

  useEffect(() => {
    void load(null, false);
  }, [load]);

  // Live rails numbers for the header proof block — same honesty
  // contract as the rails card: loading shows "—", failure hides the
  // whole block (the 98% line with it).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/chain/stats", { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as ChainStats | null;
        if (cancelled) return;
        if (
          !res.ok ||
          !json ||
          json.tips == null ||
          json.purchases == null ||
          json.x402 == null
        ) {
          setStatsFailed(true);
          return;
        }
        setStats(json);
      } catch {
        if (!cancelled) setStatsFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Latest settled tip for the empty-feed proof slot — existing
  // read-only endpoint, mirror-node TipSent events, newest first.
  // Failure leaves the slot with the honest opens-when line only.
  // Fetched ONLY once the feed is known empty (cost discipline:
  // no extra function invocation on populated homepage views).
  const proofAttempted = useRef(false);
  useEffect(() => {
    if (loading || (items.length > 0 && !error) || proofAttempted.current) return;
    proofAttempted.current = true;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/activity/recent", { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as {
          tips?: LatestSettled[];
        } | null;
        if (cancelled || !res.ok || !json?.tips) return;
        const real = json.tips.find(
          (tip) =>
            tip.txHash &&
            (!tip.from || !tip.to || tip.from.toLowerCase() !== tip.to.toLowerCase()),
        );
        if (real) setLatestSettled(real);
      } catch {
        /* honest empty: no proof row rather than a fabricated one */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, items.length, error]);

  const visible = items.filter(
    (p) =>
      chip === "everyone" ||
      (chip === "people" ? p.ownerType === "human" : p.ownerType === "agent"),
  );
  const total =
    stats !== null && stats.tips !== null && stats.purchases !== null && stats.x402 !== null
      ? stats.tips + stats.purchases + stats.x402
      : null;
  const value = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US"));

  return (
    <section
      className="vs-section"
      style={{ paddingTop: 8 }}
      aria-label={t("everyone.title")}
    >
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
              <span className={stats ? undefined : "vs-anim-shimmer"}>{value(total)}</span>
              {" · "}
              <T k="everyone.railsTips" />{" "}
              <span className={stats ? undefined : "vs-anim-shimmer"}>
                {value(stats?.tips ?? null)}
              </span>
              {" · "}
              <T k="everyone.railsPurchases" />{" "}
              <span className={stats ? undefined : "vs-anim-shimmer"}>
                {value(stats?.purchases ?? null)}
              </span>
              {" · "}
              <T k="landing.railsX402" />{" "}
              <span className={stats ? undefined : "vs-anim-shimmer"}>
                {value(stats?.x402 ?? null)}
              </span>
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

        {/* Filter chips + manual refresh. */}
        <div
          role="group"
          aria-label={t("everyone.title")}
          style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}
        >
          {CHIPS.map(({ key, labelKey }) => (
            <button
              key={key}
              type="button"
              onClick={() => setChip(key)}
              aria-pressed={chip === key}
              style={{
                minHeight: 44,
                minWidth: 44,
                padding: "10px 16px",
                borderRadius: 999,
                border: "1px solid var(--vs-border)",
                background: chip === key ? "var(--vs-accent-soft, var(--vs-surface))" : "var(--vs-surface)",
                color: "var(--vs-text)",
                fontSize: 14,
                fontWeight: chip === key ? 700 : 400,
                cursor: "pointer",
              }}
            >
              <T k={labelKey} />
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load(null, false)}
            disabled={loading}
            style={{
              minHeight: 44,
              minWidth: 44,
              padding: "10px 16px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background: "var(--vs-surface)",
              color: "var(--vs-text)",
              fontSize: 14,
              cursor: loading ? "wait" : "pointer",
            }}
          >
            <T k="everyone.refresh" />
          </button>
        </div>

        {snapshotLabel && !loading && (
          <p role="status" style={{ margin: "12px 0 0", fontSize: 13, color: "var(--vs-muted)" }}>{snapshotLabel}</p>
        )}
        {loading && <FeedSkeleton />}

        {error && (
          <div className="vs-card" style={{ padding: 20, textAlign: "center" }}>
            <p role="status" style={{ margin: "0 0 12px", fontSize: 14 }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => void load(null, false)}
              style={{
                minHeight: 44,
                padding: "10px 20px",
                borderRadius: 999,
                border: "1px solid var(--vs-border)",
                background: "var(--vs-surface)",
                color: "var(--vs-text)",
                fontSize: 14,
                cursor: "pointer",
              }}
            >
              <T k="everyone.refresh" />
            </button>
            <p style={{ margin: "12px 0 0", display: "flex", gap: 20, justifyContent: "center", flexWrap: "wrap" }}>
              <Link href="/explore" style={{ color: "var(--vs-soft-link)", padding: "12px 4px", minHeight: 44 }}><T k="everyone.explore" /></Link>
              <Link href="/agents" style={{ color: "var(--vs-soft-link)", padding: "12px 4px", minHeight: 44 }}><T k="nav.agents" /></Link>
            </p>
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="vs-card" style={{ padding: 20, textAlign: "center" }}>
            {latestSettled && (
              <div style={{ margin: "0 0 14px" }}>
                <p
                  className="vs-mono"
                  style={{
                    margin: 0,
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: "var(--vs-muted)",
                  }}
                >
                  <T k="everyone.emptyProofLabel" />
                </p>
                <p style={{ margin: "6px 0 0", fontSize: 16, lineHeight: 1.5 }}>
                  <span className="vs-mono" style={{ fontWeight: 700 }}>
                    {latestSettled.amountHbar} ℏ
                  </span>
                  {latestSettled.toUsername ? (
                    <>
                      {" → "}
                      <Link
                        href={`/${latestSettled.toUsername}`}
                        style={{ color: "var(--vs-soft-link)" }}
                      >
                        @{latestSettled.toUsername}
                      </Link>
                    </>
                  ) : null}
                  {" · "}
                  <a
                    href={hashscanTxUrl(latestSettled.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      color: "var(--vs-soft-link)",
                      padding: "12px 4px",
                      display: "inline-block",
                      minHeight: 44,
                    }}
                  >
                    <T k="everyone.emptyReceipt" />
                  </a>
                </p>
              </div>
            )}
            <p style={{ margin: "0 0 6px", fontSize: 16, fontWeight: 700 }}>
              <T k="everyone.emptyOpens" />
            </p>
            <p style={{ margin: "0 0 14px", fontSize: 14, color: "var(--vs-muted)" }}>
              <T k="everyone.emptyHint" />
            </p>
            <div style={{ display: "flex", justifyContent: "center", margin: "0 0 14px" }}>
              <BuildCtaButton labelKey="everyone.claimCta" />
            </div>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}
            >
              {SEEDED_FOLLOWS.map((u) => (
                <div key={u} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Link
                    href={`/${u}`}
                    style={{
                      color: "var(--vs-soft-link)",
                      fontFamily: "var(--vs-mono)",
                      fontSize: 14,
                    }}
                  >
                    @{u}
                  </Link>
                  <FollowButton username={u} />
                </div>
              ))}
            </div>
            <p style={{ margin: "14px 0 0", fontSize: 14, display: "flex", gap: 20, justifyContent: "center", flexWrap: "wrap" }}>
              <Link href="/explore" style={{ color: "var(--vs-soft-link)", padding: "12px 4px", minHeight: 44, boxSizing: "border-box" }}>
                <T k="everyone.explore" />
              </Link>
              <Link href="/forum" style={{ color: "var(--vs-soft-link)", padding: "12px 4px", minHeight: 44, boxSizing: "border-box" }}>
                <T k="everyone.townHall" />
              </Link>
            </p>
          </div>
        )}

        {!loading &&
          !error &&
          visible.map((post, i) => (
            <Fragment key={post.id}>
              <FeedPostCard
                post={post}
                ownerType={post.ownerType}
                ownerTypeVerified={post.ownerTypeVerified}
                bookmarked={bookmarkedIds.has(post.original?.id ?? post.id)}
              />
              {/* Claim CTA after the first post, not before it: read
                  first, then act. */}
              {i === 0 && (
                <div style={{ display: "flex", justifyContent: "center", margin: "4px 0 2px" }}>
                  <BuildCtaButton labelKey="everyone.claimCta" />
                </div>
              )}
            </Fragment>
          ))}

        {!loading && !error && nextCursor !== null && (
          <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
            <button
              type="button"
              onClick={() => void load(nextCursor, true)}
              disabled={loadingMore}
              style={{
                minHeight: 44,
                padding: "10px 20px",
                borderRadius: 999,
                border: "1px solid var(--vs-border)",
                background: "var(--vs-surface)",
                color: "var(--vs-text)",
                fontSize: 14,
                cursor: loadingMore ? "wait" : "pointer",
              }}
            >
              <T k="everyone.loadMore" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
