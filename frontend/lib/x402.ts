"use client";

/**
 * Browser entry point for the x402 (v2) payment handshake.
 *
 * The probe + pay core lives in ./x402-core (server-safe, no "use client")
 * and is re-exported here so every existing client import keeps working.
 * This module adds only the browser-only pieces: the wallet-backed
 * Hedera signer and the vibecode endpoint URL from the public env.
 */

export * from "./x402-core";

import { isHbarAsset } from "@x402/hedera";
import type { ClientHederaSigner } from "@x402/hedera";
import type { PaymentRequirements } from "@x402/fetch";
import {
  AccountId,
  Client,
  Hbar,
  Long,
  TokenId,
  Transaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { bytesToBase64 } from "./x402-core";

/** Sign a frozen TransferTransaction in the wallet; returns the signed tx. */
export type WalletSignTx = (tx: TransferTransaction) => Promise<Transaction>;

/**
 * Build a @x402/hedera ClientHederaSigner over the paired wallet.
 * The buyer signs a partially-signed TransferTransaction (buyer signature
 * only); the facilitator adds the fee-payer signature and submits.
 */
export function createWalletHederaSigner(accountId: string, signTx: WalletSignTx): ClientHederaSigner {
  return {
    accountId,
    async createPartiallySignedTransferTransaction(
      requirements: PaymentRequirements,
    ): Promise<string> {
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== "string") {
        throw new Error("x402: feePayer is required in paymentRequirements.extra for Hedera exact payments.");
      }
      const amount = BigInt(requirements.amount);
      if (amount <= 0n) throw new Error("x402: amount must be greater than zero.");
      const payer = AccountId.fromString(accountId);
      const payTo = AccountId.fromString(requirements.payTo);

      const tx = new TransferTransaction();
      if (isHbarAsset(requirements.asset)) {
        tx.addHbarTransfer(payer, Hbar.fromTinybars((-amount).toString()));
        tx.addHbarTransfer(payTo, Hbar.fromTinybars(amount.toString()));
      } else {
        const tokenId = TokenId.fromString(requirements.asset);
        // amount is bigint (from @x402/hedera); the SDK takes number | Long —
        // convert via string so no precision is lost.
        tx.addTokenTransfer(tokenId, payer, Long.fromString((-amount).toString()));
        tx.addTokenTransfer(tokenId, payTo, Long.fromString(amount.toString()));
      }
      // Mirror @x402/hedera: transaction id is generated with the
      // facilitator's fee-payer account as the payer.
      tx.setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)));

      const client = Client.forMainnet(); // mainnet only — no testnet
      try {
        tx.freezeWith(client);
        const signed = await signTx(tx);
        return bytesToBase64(signed.toBytes());
      } finally {
        client.close();
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Vibecode endpoint                                                   */
/* ------------------------------------------------------------------ */

/** Full URL of the x402 vibecode endpoint, e.g. http://localhost:3000/vibecode */
export function getX402VibecodeUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_X402_VIBECODE_URL;
  return url && url.length > 0 ? url : null;
}
