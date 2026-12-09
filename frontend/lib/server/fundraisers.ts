/**
 * Fundraiser board aggregation.
 *
 * The fundraiser board (/fundraiser) lists every creator funding goal as a
 * campaign card. It reuses the existing funding-goal records
 * (lib/server/goals.ts) — no new money movement, no contract changes.
 * Donations are ordinary on-chain tips to the creator's blockpage (the
 * proven 98/2 Tips contract path); the board just aggregates the public
 * goal + the campaign's progress (all-time tipped total from the mirror
 * node, minus the campaign baseline).
 *
 * Storage: the `fundraisers:index` key holds the usernames with goals.
 * Reads are public. Stale index entries (goal cleared) are skipped.
 */
import type { KvStore } from "./store";
import { getKvStore } from "./store";
import { readFundraiserUsernames, readGoal, campaignRaised, type FundingGoal } from "./goals";

export interface FundraiserEntry {
  username: string;
  title: string | null;
  targetHbar: number;
  /** Owner EVM address (lowercase). */
  owner: string;
  /**
   * Campaign progress in HBAR (all-time tips minus the campaign
   * baseline). Null when the on-chain total could not be read — an
   * unreadable total is NOT zero progress.
   */
  raisedHbar: number | null;
  /** True when the all-time total was truncated at the log cap — the raised total may undercount. */
  raisedTruncated: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FundraiserDeps {
  store: KvStore;
  /** Username → owner EVM address, or null when unresolvable. */
  resolveOwner: (username: string) => Promise<string | null>;
  /**
   * All-time tipped HBAR for an owner address, plus whether the read
   * was truncated at the log cap. raisedHbar is null when unreadable.
   */
  raisedFor: (ownerAddress: string) => Promise<{ raisedHbar: number | null; allTimeTruncated: boolean }>;
}

/** What listFundraisers returns: the board, plus whether the board itself could be read. */
export interface FundraiserBoard {
  fundraisers: FundraiserEntry[];
  /**
   * False when the fundraiser index itself could not be read — the
   * empty list is an outage, not "no fundraisers". Per-entry failures
   * (unresolvable owner, unreadable total) skip that entry and leave
   * ok true.
   */
  ok: boolean;
}

export function defaultFundraiserDeps(): FundraiserDeps {
  return {
    store: getKvStore(),
    resolveOwner: async (username: string) => {
      const { resolveUsernameWallet } = await import("./townhall/badges");
      return resolveUsernameWallet(username);
    },
    raisedFor: async (ownerAddress: string) => {
      const { fetchEarningsSummary } = await import("./earnings");
      const res = await fetchEarningsSummary(ownerAddress.toLowerCase());
      if (!res.ok) return { raisedHbar: null, allTimeTruncated: false };
      const n = res.summary.hbarAllTime;
      return {
        raisedHbar: Number.isFinite(n) ? n : null,
        allTimeTruncated: res.allTimeTruncated,
      };
    },
  };
}

/**
 * List every active fundraiser, newest first. Never throws — a failure
 * to read the index returns { fundraisers: [], ok: false } so the route
 * can answer 503 instead of an empty board; per-entry failures skip
 * that entry. An unreadable total keeps its entry on the board with
 * raisedHbar null (it cannot be proven complete).
 */
export async function listFundraisers(deps: FundraiserDeps): Promise<FundraiserBoard> {
  let usernames: string[];
  try {
    usernames = await readFundraiserUsernames(deps.store);
  } catch {
    return { fundraisers: [], ok: false };
  }
  const out: FundraiserEntry[] = [];
  for (const username of usernames) {
    let goal: FundingGoal | null;
    try {
      goal = await readGoal(deps.store, username);
    } catch {
      continue;
    }
    if (!goal) continue; // stale index entry
    let owner: string | null;
    try {
      owner = await deps.resolveOwner(goal.username);
    } catch {
      continue;
    }
    if (!owner) continue;
    let raised: { raisedHbar: number | null; allTimeTruncated: boolean } = {
      raisedHbar: null,
      allTimeTruncated: false,
    };
    try {
      raised = await deps.raisedFor(owner.toLowerCase());
    } catch {
      raised = { raisedHbar: null, allTimeTruncated: false };
    }
    const raisedHbar = campaignRaised(goal, raised.raisedHbar);
    // Completion rule: a fundraiser that reached its goal leaves the board —
    // it is not needed there anymore. Derived at read time from the
    // campaign progress (on-chain all-time minus the campaign baseline),
    // so there is no cron and no state machine. The blockpage keeps its
    // permanent "Goal reached" record, and the creator can set a new goal
    // at any time to return to the board with progress restarted at zero.
    // An unreadable total (null) cannot prove completion, so it stays.
    if (raisedHbar !== null && raisedHbar >= goal.targetHbar) continue;
    out.push({
      username: goal.username,
      title: goal.title,
      targetHbar: goal.targetHbar,
      owner: owner.toLowerCase(),
      raisedHbar,
      raisedTruncated: raised.allTimeTruncated,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    });
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return { fundraisers: out, ok: true };
}
