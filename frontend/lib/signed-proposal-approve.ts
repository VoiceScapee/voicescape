/**
 * signed-proposal-approve — the post-tap pipeline for a finalized
 * page-update proposal (Buddy chat card and /p/<id> approval link).
 *
 * The finalize route pins the proposed content and returns the signed
 * path (mode: "signed", baseCid + new cid). This module does the rest
 * with the owner's own wallet — the same one tap as before, but the
 * signature is a free MESSAGE signature, not a chain transaction:
 *
 *   1. Ensure a live pairing (silent restore when missing; the wallet
 *      layer's own rewake when the session went stale).
 *   2. Refuse to sign as the wrong account.
 *   3. Fetch the next nonce, build the update message, ask the wallet
 *      to sign it (30s timeout — HashPack's dapp browser sometimes
 *      goes silent; one rewake + retry, then an honest error, never a
 *      silent fallback to a gas transaction).
 *   4. Submit the signed update and poll until the signed-update
 *      endpoint serves the new CID.
 *
 * No keys are ever stored or handled here — the wallet signs; this
 * module only drives the request. No chain transaction is built,
 * submitted, or paid for anywhere on this path.
 */
import {
  fetchSignedPageUpdate,
  signPageUpdateMessage,
  submitSignedPageUpdate,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
  PAGE_UPDATE_WINDOW_MS,
} from "./signed-page-updates";
import {
  getHederaPairing,
  restoreHederaPairing,
  rewakeHederaPairing,
} from "./wallet";
import {
  NoWalletPairingError,
  OwnerMismatchError,
  normalizeAccountId,
} from "./prepared-tx";
import { reportError } from "./report-error";

/** What finalize returns for an existing page (both finalize routes). */
export interface SignedFinalize {
  mode: "signed";
  username: string;
  owner_account_id: string;
  signerAccountId: string;
  cid: string;
  baseCid: string;
  label?: string;
  title?: string;
  summary?: string;
  costEstimate?: string;
  note?: string;
}

export interface SignedApproveResult {
  /** No transaction exists on this path — always "". */
  txId: "";
  confirmed: boolean;
  signed: true;
  username: string;
  cid: string;
  nonce: number;
}

export class SignedApproveError extends Error {}

/**
 * Sign the finalized proposal as a free message and publish it.
 * Throws NoWalletPairingError / OwnerMismatchError / SignedApproveError
 * with plain-words messages the caller can show as-is.
 */
export async function approveSignedPageUpdate(
  fin: SignedFinalize,
  opts: {
    expectedOwnerAccountId?: string;
    onPhase?: (phase: "signing" | "confirming") => void;
  } = {},
): Promise<SignedApproveResult> {
  const phase = opts.onPhase ?? (() => {});
  let pairing = getHederaPairing();
  if (!pairing) {
    const restored = await restoreHederaPairing().catch(() => null);
    pairing = restored ? getHederaPairing() : null;
  }
  if (!pairing) {
    reportError(new Error("no wallet pairing for signed proposal"), "signed-proposal-approve", {
      action: "approve-action",
      walletState: "disconnected",
    });
    throw new NoWalletPairingError(
      "No wallet connected — connect your wallet, then tap Approve again.",
    );
  }

  // 2. Refuse to sign as the wrong account — the proposal names its owner.
  const want = opts.expectedOwnerAccountId ?? fin.owner_account_id;
  if (want && normalizeAccountId(want) !== normalizeAccountId(pairing.accountId)) {
    throw new OwnerMismatchError(
      `This proposal is for ${want}, but your connected wallet is ${pairing.accountId}. Connect the right wallet and try again.`,
    );
  }
  if (normalizeAccountId(fin.signerAccountId) !== normalizeAccountId(pairing.accountId)) {
    throw new OwnerMismatchError(
      `This proposal is for ${fin.signerAccountId}, but your connected wallet is ${pairing.accountId}. Connect the right wallet and try again.`,
    );
  }

  // 3. Fetch the next nonce and sign the message. The nonce is read at
  //    sign time (fresh), and the server claims it atomically at submit.
  phase("signing");
  const summary = await fetchSignedPageUpdate(fin.username);
  const now = new Date();
  const fields = {
    username: fin.username,
    cid: fin.cid,
    baseCid: fin.baseCid,
    nonce: summary.nextNonce,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PAGE_UPDATE_WINDOW_MS).toISOString(),
    uri: window.location.origin,
  };

  let signed: { message: string; signatureHex: string };
  try {
    signed = await signPageUpdateMessage({
      connector: pairing.hc,
      signerAccountId: pairing.accountId,
      fields,
    });
  } catch (e) {
    if (
      e instanceof SignedUpdateSignTimeoutError ||
      e instanceof SignedUpdateSignUnavailableError
    ) {
      // HashPack goes silent on stale sessions — the wallet layer knows
      // this: re-wake the pairing once and retry the signature before
      // giving up. A second failure is an honest error, never a silent
      // fallback to a gas transaction.
      const rewoken = await rewakeHederaPairing().catch(() => null);
      const retryPairing = rewoken ?? getHederaPairing();
      if (retryPairing) {
        try {
          signed = await signPageUpdateMessage({
            connector: retryPairing.hc,
            signerAccountId: retryPairing.accountId,
            fields,
          });
        } catch (retryError) {
          throw signFailureError(retryError);
        }
      } else {
        throw signFailureError(e);
      }
    } else {
      throw e;
    }
  }

  // 4. Submit the signed update — the signature IS the authorization.
  const submitted = await submitSignedPageUpdate({
    ...fields,
    message: signed.message,
    signature: signed.signatureHex,
  });
  if (!submitted.ok) {
    throw new SignedApproveError(
      submitted.error ?? "The signed update was rejected — try again.",
    );
  }

  // 5. Confirm the signed-update endpoint serves the new CID (same
  //    poll shape as the builder). Unconfirmed is NOT success.
  phase("confirming");
  let confirmed = false;
  for (let i = 0; i < 10; i++) {
    try {
      const check = await fetchSignedPageUpdate(fin.username);
      if (check.found && check.cid === fin.cid) {
        confirmed = true;
        break;
      }
    } catch {
      // try again
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  return {
    txId: "",
    confirmed,
    signed: true,
    username: fin.username,
    cid: fin.cid,
    nonce: submitted.nonce ?? fields.nonce,
  };
}

function signFailureError(e: unknown): Error {
  if (e instanceof SignedUpdateSignTimeoutError) {
    return new SignedApproveError(
      "Your wallet couldn't sign the free update — the signature prompt never appeared. Reconnect your wallet and try again, or update from the builder.",
    );
  }
  if (e instanceof SignedUpdateSignUnavailableError) {
    return new SignedApproveError(
      "Your wallet couldn't sign the free update — it can't sign messages. Update from the builder instead.",
    );
  }
  return e instanceof Error ? e : new SignedApproveError("Couldn't sign the update — try again.");
}
