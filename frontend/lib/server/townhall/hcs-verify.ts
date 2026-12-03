/**
 * Server-side verification of user-submitted HCS transactions.
 *
 * In the user-signed architecture, the client submits the HCS message
 * directly via their wallet, then sends the transaction ID + message to
 * the server. The server verifies via the mirror node that:
 * 1. The transaction exists, was successful, and is a CONSENSUSSUBMITMESSAGE
 * 2. It was submitted to the expected topic (via entity_id)
 * 3. The payer matches the authenticated user's account
 *
 * The message content itself is validated by the handlers (auth, filters,
 * business rules). The mirror node is the source of truth for the
 * transaction; the client cannot forge a valid txId for someone else's
 * account.
 */

import { mirrorBaseUrl } from "./topics";
import { fetchMirrorWithRetry } from "./fetch-retry";

interface MirrorTransaction {
  transaction_id: string;
  name: string;
  result: string;
  /** 0 for the transaction itself; >0 for child/internal records. */
  nonce?: number;
  entity_id?: string; // Topic ID for CONSENSUSSUBMITMESSAGE
  payer_account_id?: string;
  consensus_timestamp?: string;
  transfers?: Array<{ account: string; amount: number }>;
}

interface MirrorTransactionResponse {
  transactions?: MirrorTransaction[];
}

interface MirrorTopicMessage {
  consensus_timestamp: string;
  message: string; // base64-encoded
  sequence_number: number;
  // Present when the message is part of a multi-chunk submission.
  chunk_info?: { number: number; total: number };
}

interface MirrorTopicMessagesResponse {
  messages?: MirrorTopicMessage[];
}

/**
 * Hard HCS single-chunk limit. Messages larger than this are auto-chunked
 * by the SDK into multiple transactions, which we do not reassemble.
 * Clients enforce a smaller (~900-byte) cap before the user signs.
 */
const MAX_HCS_SINGLE_CHUNK_BYTES = 1024;

export interface VerifiedHcsTx {
  /** The HCS topic ID the message was submitted to. */
  topicId: string;
  /** The payer's Hedera account ID (0.0.x). */
  payer: string;
  /** The decoded HCS message content (JSON string). */
  message: string;
  /** The HCS sequence number of the message. */
  sequenceNumber: number;
}

/**
 * Verify a user-submitted HCS transaction via the mirror node.
 *
 * @param txId - Hedera transaction ID (e.g. "0.0.1234@1234567890.123456789")
 * @param expectedTopicId - The topic the message should have been submitted to
 * @param expectedPayer - The authenticated user's account ID (0.0.x)
 * @returns The verified tx details, or null if verification fails
 */
export async function verifyHcsTransaction(
  txId: string,
  expectedTopicId: string,
  expectedPayer: string,
): Promise<VerifiedHcsTx | null> {
  if (!txId || typeof txId !== "string") return null;
  if (!expectedTopicId || !expectedPayer) return null;

  // Normalize to the mirror node's transaction-ID format: 0.0.x-seconds-nanos
  // (dashes). Wallets and the SDK produce 0.0.x@seconds.nanos — passing the
  // @ form to the mirror returns nothing, which silently broke every
  // user-signed Town Hall write (chat, forum, votes, listings, events).
  let mirrorTxId: string;
  let payerFromTxId: string;
  const trimmed = txId.trim();
  const atForm = /^0\.0\.\d+@\d+\.\d+$/.test(trimmed);
  const dashForm = /^0\.0\.\d+-\d+-\d+$/.test(trimmed);
  if (atForm) {
    const [payerPart, timePart] = trimmed.split("@");
    payerFromTxId = payerPart;
    mirrorTxId = `${payerPart}-${timePart.replace(".", "-")}`;
  } else if (dashForm) {
    payerFromTxId = trimmed.split("-")[0];
    mirrorTxId = trimmed;
  } else {
    return null;
  }

  try {
    const url = `${mirrorBaseUrl()}/api/v1/transactions/${mirrorTxId}`;
    // Indexing-wait: the mirror node can lag several seconds behind consensus
    // (3-10s+ under load), so a just-submitted tx may 404 for a while. Poll
    // patiently before giving up — the user already paid for this tx.
    const res = await fetchMirrorWithRetry(url, {
      indexingWaitAttempts: 5,
      indexingWaitDelayMs: 2000,
    });
    if (!res.ok) return null;

    const data = (await res.json()) as MirrorTransactionResponse;
    // The mirror returns the transaction AND its child/internal records
    // for one tx id, so never read `transactions[0]` alone: select the
    // top-level (nonce 0) CONSENSUSSUBMITMESSAGE record. No such record
    // → fail closed. (A missing `nonce` reads as 0 — the field is present
    // on real records.)
    const tx = (data.transactions ?? []).find(
      (r) => r.name === "CONSENSUSSUBMITMESSAGE" && (r.nonce ?? 0) === 0,
    );
    if (!tx) return null;

    // Must be a successful HCS message submit
    if (tx.result !== "SUCCESS") return null;

    // Must be to the expected topic
    if (tx.entity_id !== expectedTopicId) return null;

    // Payer must match the authenticated user.
    // The mirror's transactions list endpoint omits payer_account_id, so
    // fall back to the payer embedded in the transaction ID itself
    // (0.0.x@seconds.nanos) — authoritative by Hedera protocol: a txId
    // naming another payer can never match expectedPayer here.
    const payer: string | null = tx.payer_account_id ?? payerFromTxId ?? null;
    if (!payer) return null;
    if (payer !== expectedPayer) return null;

    // Fetch the actual on-chain message content for content-bound verification.
    // The transaction's consensus_timestamp lets us query the exact message.
    const consensusTimestamp = tx.consensus_timestamp;
    if (!consensusTimestamp) return null;

    try {
      const msgUrl = `${mirrorBaseUrl()}/api/v1/topics/${expectedTopicId}/messages?timestamp=${consensusTimestamp}`;
      const msgRes = await fetchMirrorWithRetry(msgUrl);
      if (!msgRes.ok) return null;
      const msgData = (await msgRes.json()) as MirrorTopicMessagesResponse;
      const msg = msgData.messages?.[0];
      if (!msg || !msg.message) return null;

      // Reject chunked messages: messages over the 1024-byte single-chunk
      // limit are auto-chunked by the SDK into multiple transactions, which
      // we never reassemble. Accepting them would drop user-paid messages
      // on JSON.parse downstream.
      if (msg.chunk_info && (msg.chunk_info.total ?? 1) > 1) return null;

      // Decode the base64 message content
      const messageJson = Buffer.from(msg.message, "base64").toString("utf-8");

      // Reject oversized single-chunk messages outright (belt-and-braces:
      // clients enforce a ~900-byte cap before the user signs and pays).
      if (Buffer.byteLength(messageJson, "utf-8") > MAX_HCS_SINGLE_CHUNK_BYTES) {
        return null;
      }

      return {
        topicId: tx.entity_id,
        payer,
        message: messageJson,
        sequenceNumber: msg.sequence_number,
      };
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}
