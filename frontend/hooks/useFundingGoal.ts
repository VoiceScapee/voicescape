"use client";

/**
 * useFundingGoal — shared funding-goal state for a blockpage.
 *
 * Fetches the owner's public funding goal (/api/goals) and the all-time
 * on-chain tipped total (/api/earnings), and derives the campaign progress
 * (all-time minus the goal's baseline snapshot) and whether the goal is
 * reached. Used by <GoalBar> (public progress section) and by the page
 * itself to pause the tip flow when the fundraiser limit is hit.
 *
 * Goals move no funds — tipping stays direct wallet-to-wallet on-chain.
 * The pause is enforced in the app UI; the Tips contract itself has no
 * concept of goals, so a tip sent directly to the contract would still
 * land. Copy must never claim on-chain enforcement.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { startVisiblePoll } from "@/lib/visible-poll";

// Funding-goal live updates:
// - polls every 30s while a goal is active and unreached
// - refetches immediately when a tip is confirmed on this page
//   (the page dispatches `voicescape:tip-confirmed` on mirror-node verdict)
export const TIP_CONFIRMED_EVENT = "voicescape:tip-confirmed";
const POLL_MS = 30_000;

export interface FundingGoalInfo {
  username: string;
  targetHbar: number;
  title: string | null;
  /** All-time proceeds snapshot at campaign start; progress = all-time − baseline. */
  baselineHbar: number;
}

export interface FundingGoalState {
  goal: FundingGoalInfo | null;
  /** Campaign progress in HBAR (all-time tipped total minus the baseline), null until loaded. */
  raised: number | null;
  /** True once the campaign's raised total meets the target. */
  reached: boolean;
  loading: boolean;
  /**
   * True when the earnings read failed: `raised` is then the last-known
   * total (stale) or null when never read — never a bare 0 on a failed
   * read. A failed read must not look like "no tips yet".
   */
  raisedUnreadable: boolean;
  /** True when the earnings all-time total was truncated at the log cap — `raised` may undercount. */
  raisedTruncated: boolean;
  /**
   * True when the goal read failed: `goal` is then the last-known goal
   * (stale) or null when never read — a failed read must not hide an
   * existing goal (and its tip-flow pause).
   */
  goalUnreadable: boolean;
  /** Re-read the goal + raised total (powers the GoalBar retry). */
  refresh: () => Promise<void>;
}

/**
 * Pure fundraiser-limit check: donations pause once the campaign's raised
 * total meets the goal target. Kept pure so the boundary logic is
 * unit-testable without a DOM.
 */
export function isFundingGoalReached(
  goal: { targetHbar: number } | null,
  raised: number | null,
): boolean {
  return goal !== null && raised !== null && goal.targetHbar > 0 && raised >= goal.targetHbar;
}

export function useFundingGoal(
  username: string | null,
  ownerAddress: string | null,
): FundingGoalState {
  const [goal, setGoal] = useState<FundingGoalInfo | null>(null);
  const [raised, setRaised] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [raisedUnreadable, setRaisedUnreadable] = useState(false);
  const [raisedTruncated, setRaisedTruncated] = useState(false);
  const [goalUnreadable, setGoalUnreadable] = useState(false);

  const mountedRef = useRef(true);
  // Last-known values: a failed refresh keeps them (labelled stale)
  // instead of fabricating a 0 or hiding the goal.
  const lastRaisedRef = useRef<number | null>(null);
  const lastGoalRef = useRef<FundingGoalInfo | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!username) {
      if (mountedRef.current) setLoading(false);
      return;
    }
    try {
      // 15s caps (Dec 9 2026 human polish): a hung read used to leave
      // the GoalBar rendering nothing forever — no bar, no error, no
      // way to tell a failed read from "no goal set". A timeout lets
      // the goalUnreadable error state render instead.
      const gRes = await fetch(`/api/goals?username=${encodeURIComponent(username)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!gRes.ok) throw new Error("funding goal unreadable");
      const gJson = (await gRes.json()) as { goal?: FundingGoalInfo | null };
      const g = gJson.goal ?? null;
      if (!mountedRef.current) return;
      setGoal(g);
      lastGoalRef.current = g;
      setGoalUnreadable(false);
      if (g && ownerAddress) {
        try {
          const eRes = await fetch(`/api/earnings?address=${encodeURIComponent(ownerAddress)}`, {
            signal: AbortSignal.timeout(15_000),
          });
          if (!eRes.ok) throw new Error("earnings unreadable");
          const eJson = (await eRes.json()) as { hbarAllTime?: string; allTimeTruncated?: boolean };
          if (!mountedRef.current) return;
          const n = Number(eJson.hbarAllTime);
          if (!Number.isFinite(n)) throw new Error("earnings unreadable");
          // Campaign progress: the slice of the all-time total raised since
          // this campaign started. Never negative.
          const baseline = typeof g.baselineHbar === "number" && Number.isFinite(g.baselineHbar) ? g.baselineHbar : 0;
          const next = Math.max(0, n - baseline);
          lastRaisedRef.current = next;
          setRaised(next);
          setRaisedUnreadable(false);
          setRaisedTruncated(eJson.allTimeTruncated === true);
        } catch {
          // Keep the last-known raised total (stale) — never a bare 0 on
          // a failed read; null when the total was never read.
          if (!mountedRef.current) return;
          setRaised(lastRaisedRef.current);
          setRaisedUnreadable(true);
        }
      } else if (!g) {
        setRaised(null);
        setRaisedUnreadable(false);
        setRaisedTruncated(false);
      }
    } catch {
      // Keep the last-known goal (stale) instead of hiding it; the
      // raised total stays as-is.
      if (mountedRef.current) {
        setGoal(lastGoalRef.current);
        setGoalUnreadable(true);
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [username, ownerAddress]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Refetch the moment a tip confirms on this page.
  useEffect(() => {
    const onTip = () => {
      void refresh();
    };
    window.addEventListener(TIP_CONFIRMED_EVENT, onTip);
    return () => window.removeEventListener(TIP_CONFIRMED_EVENT, onTip);
  }, [refresh]);

  // Poll while a goal is live and unreached so the bar moves without
  // refresh — visible tab only (Dec 11 2026 cost diet).
  const reached = isFundingGoalReached(goal, raised);
  useEffect(() => {
    if (!goal || reached) return;
    return startVisiblePoll(() => void refresh(), POLL_MS);
  }, [goal, reached, refresh]);

  return { goal, raised, reached, loading, raisedUnreadable, raisedTruncated, goalUnreadable, refresh };
}
