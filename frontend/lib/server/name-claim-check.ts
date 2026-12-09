/**
 * name-claim-check — the dual-path "who wins" rule, in one place.
 *
 * The Registry has NO ownership-transfer function and `registerPage`
 * sets owner = msg.sender, so the chain is the final word on a name
 * and an off-chain reservation can never override it. The rule this
 * module enforces everywhere a name is claimed, linked, or published:
 *
 * 1. On-chain ownership wins the NAME. If the name is registered
 *    on-chain to a wallet, only that wallet may claim/link it. An
 *    off-chain account holding the same name keeps its handle, its
 *    drafts, and its intros — but cannot claim that on-chain name.
 *    The conflict is reported as `contested: true` so the caller can
 *    say so plainly and offer a rename, never silently lose the name.
 * 2. Otherwise the soft reservation wins the DAPP path. A name held by
 *    another account (or another claimant key) cannot be claimed
 *    through the dapp until the hold lapses — `contested: false`,
 *    status 409. A direct on-chain registerPage still wins over any
 *    hold (that is the contract half, blocked, not built here).
 * 3. The requester's own hold (or own on-chain ownership) passes.
 *
 * Nothing here mints, signs, or spends. It only reads the reservation
 * store and the Registry, so claim, link, and publish flows can share
 * the one answer instead of each re-deciding it.
 */
import { checkWalletOwnsPage } from "./code-route-auth";
import { getReservation, type ReservationRecord } from "./claim-reservations";
import { defaultRegistryPort } from "./townhall/registry-check";
import type { KvStore } from "./store";

export type NameClaimable =
  | { claimable: true }
  | {
      claimable: false;
      /** True when the name is registered on-chain to another wallet (rule 1). */
      contested: boolean;
      /** HTTP status the caller should answer with. */
      status: number;
      reason: string;
    };

export interface NameClaimCheckInput {
  username: string;
  /** The requesting account's handle — its own reservation passes. */
  accountUsername?: string;
  /** The requesting wallet — its own on-chain ownership passes. */
  walletAddress?: string;
}

export interface NameClaimDeps {
  store?: KvStore;
  reservation?: (username: string, store?: KvStore) => Promise<ReservationRecord | null>;
  ownsPage?: (
    username: string,
    walletAddress: string,
  ) => Promise<{ ok: boolean; status?: number; error?: string }>;
  /** On-chain owner address, or null when unregistered. Throws when the registry is down. */
  pageOwner?: (username: string) => Promise<string | null>;
}

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

async function defaultPageOwner(username: string): Promise<string | null> {
  const page = await defaultRegistryPort().resolvePage(username);
  return page ? page.owner : null;
}

export async function checkNameClaimable(
  input: NameClaimCheckInput,
  deps: NameClaimDeps = {},
): Promise<NameClaimable> {
  const username = (input.username ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    return { claimable: false, contested: false, status: 400, reason: `invalid username "${input.username}"` };
  }
  const accountUsername = (input.accountUsername ?? "").trim().toLowerCase() || undefined;
  const walletAddress = (input.walletAddress ?? "").trim().toLowerCase() || undefined;
  const store = deps.store;
  const reservation = deps.reservation ?? getReservation;
  const ownsPage = deps.ownsPage ?? checkWalletOwnsPage;
  const pageOwner = deps.pageOwner ?? defaultPageOwner;

  // Rule 1 — the chain decides the name.
  if (walletAddress) {
    let owns: Awaited<ReturnType<typeof ownsPage>>;
    try {
      owns = await ownsPage(username, walletAddress);
    } catch {
      return { claimable: false, contested: false, status: 503, reason: "registry unavailable — try again in a moment" };
    }
    if (owns.ok) return { claimable: true };
    if (owns.status === 403) {
      return {
        claimable: false,
        contested: true,
        status: 409,
        reason:
          `the name "${username}" is already registered on-chain to a different wallet — ` +
          `the on-chain registration wins the name. Your off-chain account keeps its handle, drafts, and intros, ` +
          `but cannot claim this name; pick a different name to publish under.`,
      };
    }
    if (owns.status !== 404) {
      return {
        claimable: false,
        contested: false,
        status: owns.status ?? 503,
        reason: owns.error ?? "registry unavailable — try again in a moment",
      };
    }
    // 404: not registered — fall through to the reservation check.
  } else {
    let owner: string | null;
    try {
      owner = await pageOwner(username);
    } catch {
      return { claimable: false, contested: false, status: 503, reason: "registry unavailable — try again in a moment" };
    }
    if (owner !== null) {
      return {
        claimable: false,
        contested: true,
        status: 409,
        reason:
          `the name "${username}" is already registered on-chain — ` +
          `the on-chain registration wins the name. Your off-chain account keeps its handle, drafts, and intros, ` +
          `but cannot claim this name without the owner's wallet; pick a different name to publish under.`,
      };
    }
  }

  // Rule 2 — the soft reservation decides the dapp path.
  let rec: ReservationRecord | null = null;
  try {
    rec = await reservation(username, store);
  } catch {
    rec = null;
  }
  if (rec) {
    if (rec.holder_kind === "account" && accountUsername && rec.holder_account === accountUsername) {
      return { claimable: true };
    }
    const holder =
      rec.holder_kind === "account"
        ? `a Voicescape account (/${rec.holder_account ?? rec.username})`
        : "another agent";
    return {
      claimable: false,
      contested: false,
      status: 409,
      reason:
        `the name "${username}" is reserved until ${new Date(rec.expires_at).toISOString()} by ${holder} ` +
        `(soft hold, not a lock — a direct on-chain registerPage still wins; poll lookup_blockpage for release)`,
    };
  }
  return { claimable: true };
}
