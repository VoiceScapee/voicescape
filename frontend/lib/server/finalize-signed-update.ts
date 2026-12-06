/**
 * finalize-signed-update — shared core of both page-update finalize
 * routes (the Buddy-chat one and the /p/<id> approval-link one).
 *
 * A page-update proposal targets an EXISTING page (propose-time checks
 * already require it to be registered and owned by the token's human),
 * so the finalize never needs the on-chain updatePage transaction:
 * it pins the proposed content and returns what the client needs to
 * sign a MESSAGE — the free signed off-chain path. The owner signs the
 * message with their own wallet key (one tap, same as before), the
 * client submits it to /api/pages/:username/signed-update, and the
 * server verifies it against the owner's registered key. No gas, no
 * transaction. The signed message + signature are the checkable
 * evidence, like the tx was before.
 *
 * The on-chain tx path stays ONLY for first registration (claim
 * packages — a signed update can only point at an existing name).
 * This helper never builds a transaction.
 *
 * Pinning here is server-side (Pinata JWT) — it needs no VSLOGIN
 * session from the human. The agents route is session-authenticated
 * and the link route is pairing-authenticated; either way the tap +
 * wallet signature is the authorization, and the signature is verified
 * again at submit time.
 */
import { lookupBlockpage } from "./mcp-tools";
import { assembleClaimPage } from "./page-customize";
import { publishPageJson } from "./publish.js";
import type { PendingAction } from "./pending-actions";

/** Cost copy for a signed update — free, stated plainly on every surface. */
export const SIGNED_UPDATE_COST_ESTIMATE =
  "Free — no gas, no transaction. You sign a message in your wallet, not a payment.";

export const SIGNED_UPDATE_FINALIZE_NOTE =
  "Review the summary, then sign once in your wallet — a free message signature, no gas, no transaction.";

export interface SignedFinalizePayload {
  mode: "signed";
  username: string;
  owner_account_id: string;
  signerAccountId: string;
  /** New page content CID (pinned by finalize). */
  cid: string;
  /** On-chain CID the update builds on — the signed message's base CID. */
  baseCid: string;
  label: string;
  title: string;
  summary: string;
  costEstimate: string;
  note: string;
}

export type SignedFinalizeResult =
  | { ok: true; payload: SignedFinalizePayload }
  | { ok: false; status: number; error: string };

/**
 * Pin the proposed page, re-verify on-chain ownership at approve time,
 * and return the signed path. Fails closed: unknown proposal, expired
 * proposal, ownership change, unpinnable content, and no-change
 * proposals (new CID == on-chain CID) all reject with an honest error
 * and nothing is published.
 */
export async function prepareSignedPageUpdateFinalize(
  ownerAccountId: string,
  action: PendingAction,
): Promise<SignedFinalizeResult> {
  const spec = action.pageUpdate?.spec;
  if (!spec) {
    return { ok: false, status: 404, error: "proposal not found or expired" };
  }
  const username = spec.username;

  // Re-verify on-chain ownership at approve time (kills the
  // propose/approve race). A signed update can only point at an
  // existing name owned by this wallet.
  const page = await lookupBlockpage(username);
  if (!page.found || !page.owner_account || page.owner_account !== ownerAccountId) {
    return {
      ok: false,
      status: 409,
      error: "ownership changed since this was proposed — ask your agent to propose it again",
    };
  }

  // Pin the proposed page (same gates as /api/pin via assembleClaimPage).
  let cid: string;
  try {
    const assembled = assembleClaimPage(spec);
    const pinned = (await publishPageJson(assembled)) as { cid: string };
    cid = pinned.cid;
    if (!cid) throw new Error("empty cid");
  } catch (e) {
    return {
      ok: false,
      status: 422,
      error: e instanceof Error ? e.message : "could not pin the updated page",
    };
  }

  // No-change proposal: the new content is identical to the live page.
  // There is nothing to sign and nothing to publish — and the signed
  // endpoint would reject cid == baseCid anyway.
  const baseCid = page.ipfs_hash ?? "";
  if (baseCid && cid === baseCid) {
    return {
      ok: false,
      status: 409,
      error: "This proposal makes no changes to your page — nothing to publish.",
    };
  }

  return {
    ok: true,
    payload: {
      mode: "signed",
      username,
      owner_account_id: ownerAccountId,
      signerAccountId: ownerAccountId,
      cid,
      baseCid,
      label: action.label,
      title: action.title,
      summary: action.summary,
      costEstimate: SIGNED_UPDATE_COST_ESTIMATE,
      note: SIGNED_UPDATE_FINALIZE_NOTE,
    },
  };
}
