/**
 * Badge/follower-weighted explore ranking.
 *
 * Brandon's directive (2026-09-16): "the more badges/followers a blockpage
 * has, the more visible it stays in the dapp."
 *
 * Signals are honest, real counts only — never invented:
 *   - followers: distinct wallets following the page (KV `followers:<username>`,
 *     via lib/follows `followerCount`). One cheap KV read per page.
 *   - badges: earned HCS-derived badges from the cached (5-min) town hall
 *     stats blob — activity, quality-social, milestone, and the referral
 *     ladder (Connector → Networker → Growth Engine → Viral). Computed with
 *     the same pure `badgesForUser` path the leaderboard uses.
 *
 * Deliberately excluded: wallet-enriched badges (tipped, builder, patron,
 * generous-tipper, …) — those need per-wallet Mirror Node payment queries
 * and are too expensive to compute per explore page. The count shown is the
 * HCS-derived subset, which is exactly what "earned badges" means here.
 *
 * score = followers + badges. Ties break by recency: every sort here is
 * stable, so callers pass pages newest-first and equal scores keep that
 * order. All IO lives in the route; everything here is pure and fail-open
 * (signal failure → 0, never throws).
 *
 * Newcomer guarantee (noor-tahki feedback, Dec 2026: new people with no
 * followers can't be found; discovery breaks first): pure score order
 * buries every zero-follower/zero-badge page below all scored pages, so
 * trending reserves every 5th slot for the next newest zero-signal page
 * (see sortTrending). Bounded — badges/followers still rank higher in
 * every other slot; this is a newcomer slot, not a re-ranking.
 */

import {
  badgesForUser,
  EMPTY_ENRICHMENT,
  toStats,
  type TownhallStatsBlob,
} from "./townhall/badges";

export type { TownhallStatsBlob };

export type ExploreSort = "trending" | "new";

/** Parse ?sort= — anything unknown falls back to trending. */
export function parseExploreSort(v: string | null | undefined): ExploreSort {
  return v === "new" ? "new" : "trending";
}

/**
 * Real earned-badge count (HCS-derived subset) for a username from the
 * cached stats blob. 0 when the blob is missing or the user has no entry.
 *
 * Explore pages are on-chain registered by construction, so `ownsPage` is
 * set on the enrichment (currently a no-op without tipsReceived, but
 * semantically accurate). Wallet-enriched badges (tipped, builder,
 * patron, …) stay excluded — they need per-wallet Mirror Node queries.
 */
export function badgeCountFor(
  blob: TownhallStatsBlob | null | undefined,
  username: string,
): number {
  if (!blob) return 0;
  const entry = blob.users[username.trim().toLowerCase()];
  if (!entry) return 0;
  const enrichment = { ...EMPTY_ENRICHMENT, ownsPage: true };
  return badgesForUser(toStats(entry), enrichment, null).length;
}

/** Ranking score: followers + badges. Negative inputs clamp to 0. */
export function scorePage(followers: number, badges: number): number {
  return Math.max(0, followers) + Math.max(0, badges);
}

export interface RankSignals {
  followers: number;
  badges: number;
}

export type ScoredPage<T> = T &
  RankSignals & {
    score: number;
    /** Honest newcomer flag: zero followers AND zero earned badges. */
    newcomer: boolean;
  };

/**
 * Attach signals + score to each page. Pure — the caller supplies signals
 * (built via KV/HCS in the route). Never throws for missing signals.
 */
export function attachScores<T extends { username: string }>(
  pages: T[],
  getSignals: (username: string) => RankSignals | undefined,
): ScoredPage<T>[] {
  return pages.map((p) => {
    const s = getSignals(p.username) ?? { followers: 0, badges: 0 };
    const followers = Math.max(0, s.followers);
    const badges = Math.max(0, s.badges);
    return {
      ...p,
      followers,
      badges,
      score: followers + badges,
      newcomer: followers === 0 && badges === 0,
    };
  });
}

/**
 * Score-ranked pages between newcomer slots: every 5th trending slot
 * (after each block of 4 scored pages) goes to a newcomer.
 */
export const NEWCOMER_SLOT_AFTER = 4;

/**
 * Trending order: score descending (stable — ties keep input order, so
 * pass pages newest-first and equal scores break by recency), with a
 * bounded newcomer guarantee interleaved: after every
 * NEWCOMER_SLOT_AFTER scored pages, the next newest zero-signal page
 * (0 followers, 0 badges) takes the slot instead of sinking below every
 * scored page. Scored pages keep their relative score order, newcomers
 * keep recency order, nobody is duplicated or dropped, and any
 * newcomers left after the scored pages run out follow in recency
 * order. No newcomers (or no scored pages) → plain score order,
 * unchanged.
 */
export function sortTrending<T>(scored: ScoredPage<T>[]): ScoredPage<T>[] {
  const byScore = [...scored].sort((a, b) => b.score - a.score);
  const ranked = byScore.filter((p) => p.score > 0);
  const newcomers = byScore.filter((p) => p.score <= 0);
  if (ranked.length === 0 || newcomers.length === 0) return byScore;

  const out: ScoredPage<T>[] = [];
  let nextNewcomer = 0;
  ranked.forEach((p, i) => {
    out.push(p);
    if ((i + 1) % NEWCOMER_SLOT_AFTER === 0 && nextNewcomer < newcomers.length) {
      out.push(newcomers[nextNewcomer++]);
    }
  });
  out.push(...newcomers.slice(nextNewcomer));
  return out;
}
