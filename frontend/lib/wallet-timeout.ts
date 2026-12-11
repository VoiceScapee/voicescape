/**
 * WalletTimeoutError — the wallet went silent after the user was asked to
 * approve (the 30s timeout) and the mirror node cannot yet prove whether
 * the transaction landed. Carries the transaction id we generated
 * ourselves, so the UI can switch to a live on-chain "confirming…" state
 * instead of an error — the transaction may well have executed, and
 * "failed — try again" would invite a duplicate payment.
 *
 * Lives in its own dependency-free module so lib/hcs-wallet.ts can throw
 * it without statically importing lib/tx.ts (which pulls the Hedera SDK
 * into the initial bundle). lib/tx.ts re-exports it for existing callers.
 */
export class WalletTimeoutError extends Error {
  readonly txId: string;
  constructor(txId: string) {
    super(
      "Your wallet didn't respond in time. The transaction may still have gone through — " +
        "we're checking on-chain now instead of guessing.",
    );
    this.name = "WalletTimeoutError";
    this.txId = txId;
  }
}
