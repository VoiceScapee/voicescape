/**
 * Unified name-availability holds (human onboarding, Dec 11 2026).
 *
 * The builder's name check used to consult only the on-chain Registry,
 * so a name held by a free code account (or a free page, or an agent
 * intro) showed "available" and then 409'd at signup/publish. This is
 * the off-chain half of the one name check: Registry stays the caller's
 * job (mirror node), these are the KV holds. Existence only — no
 * record contents, no codes, nothing private leaves here. Handle
 * existence is already public (intros board, free pages, signup 409s).
 */
import { getUserSigninCodeRecord } from "./user-signin-codes";
import { getOffchainPage } from "./offchain-pages";
import { getIntroByHandle } from "./agent-intros";
import { getReservation } from "./claim-reservations";

export type NameHold = "free-account" | "free-page" | "reserved" | "intro";

export interface NameHoldDeps {
  hasFreeAccount: (username: string) => Promise<boolean>;
  hasFreePage: (username: string) => Promise<boolean>;
  hasIntro: (username: string) => Promise<boolean>;
  hasReservation: (username: string) => Promise<boolean>;
}

const defaultDeps: NameHoldDeps = {
  hasFreeAccount: async (u) => (await getUserSigninCodeRecord(u)) !== null,
  hasFreePage: async (u) => (await getOffchainPage(u)) !== null,
  hasIntro: async (u) => (await getIntroByHandle(u)) !== null,
  hasReservation: async (u) => (await getReservation(u)) !== null,
};

/**
 * Which off-chain hold owns this name, if any. Checked in strength
 * order: a free account is the strongest claim, then a published free
 * page, then an agent intro reserving its handle. A failing check
 * reads as "no hold found" — the Registry check and the publish-time
 * 409 remain the backstops, and a KV blip must not mark every name
 * taken.
 */
export async function checkNameHold(
  username: string,
  deps: NameHoldDeps = defaultDeps,
): Promise<NameHold | null> {
  const name = username.trim().toLowerCase();
  if (!name) return null;
  try {
    if (await deps.hasFreeAccount(name)) return "free-account";
  } catch {
    /* fall through */
  }
  try {
    if (await deps.hasFreePage(name)) return "free-page";
  } catch {
    /* fall through */
  }
  try {
    if (await deps.hasReservation(name)) return "reserved";
  } catch {
    /* fall through */
  }
  try {
    if (await deps.hasIntro(name)) return "intro";
  } catch {
    /* fall through */
  }
  return null;
}
