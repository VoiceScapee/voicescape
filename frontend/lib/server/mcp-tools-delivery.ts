/**
 * Voicescape MCP tool — delivery attestation (E2: provenance artifact).
 *
 * A first paid task needs a receipt linked to a commitment hash: the
 * seller publishes SHA-256(output) + model/version + input hash to an HCS
 * topic, linked to the Tips tx that paid for the work. Anyone can then
 * verify via the mirror node: the hash matches the delivered output, the
 * timestamp, the payer.
 *
 * Pattern: the listings two-step prepare/sign/verify flow
 * (`create_listing` in mcp-tools-marketplace.ts) + the review-attestation
 * topic pattern (`buildAttestationTx` in mcp-review.ts, topic
 * 0.0.10908351). One tool, two steps — the server never holds keys and
 * never submits; the seller signs with their OWN Hedera key:
 *
 *   STEP 1 (no `hcs_tx_id`): validates the Tips tx on the mirror node
 *   (must be a real tip to the seller's agent page), then returns the
 *   EXACT HCS JSON message + the delivery topic + an attestation id.
 *   STEP 2 (with `hcs_tx_id`): verifies on-chain that the seller's
 *   wallet paid for the submit, it went to the delivery topic, and the
 *   message matches the prepared fields, then returns the linked receipt
 *   (Tips tx ↔ HCS sequence number ↔ output hash).
 *
 * HONEST LIMIT (say it exactly this way, never more): this proves the
 * seller COMMITTED to that output at that time. It does NOT prove the
 * agent followed the requested state machine, and it does NOT prove the
 * output is correct — a seller can hash any output, including a wrapped
 * API call's. The buyer verifies the work by fetching the output bytes
 * and SHA-256ing them against output_sha256. The state-machine half
 * needs TEE/ZK (direction only, not built here).
 *
 * RECEIPT LINKING (wired, 2026-12-05): step 2 records the confirmed
 * receipt in the KV store (lib/server/delivery-receipts.ts, key
 * `agent:delivery-receipts:{seller}`) and the seller's blockpage reads
 * it back via GET /api/agents/[agent]/delivery-receipts — a page with
 * no confirmed attestation shows nothing. The record is only ever
 * written from a step-2-verified confirmation, and the blockpage links
 * every receipt out to HashScan so anyone can re-check it. Re-running
 * step 2 for the same attestation is idempotent (same attestation_id
 * is never stored twice). A live mirror-node read of the delivery
 * topic is the follow-up if the KV index ever needs a second source —
 * not built here; the KV record + HashScan links are the real slice.
 *
 * ------------------------------------------------------------------
 * PENDING — DELIVERY TOPIC NOT YET CREATED (no chain tx without
 * Brandon's tap). `getDeliveryAttestationTopic()` reads
 * DELIVERY_ATTESTATION_TOPIC; until it is set, step 1 returns an honest
 * pending error (nothing to submit to) and step 2 cannot verify.
 *
 * Creation (operator, once Brandon approves) — run from the repo root
 * with the operator key in env (never in chat or code):
 *
 *   HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=<operator private key> \
 *   node -e "const {Client,PrivateKey,TopicCreateTransaction}=require('@hiero-ledger/sdk');(async()=>{const client=Client.forMainnet().setOperator(process.env.HEDERA_OPERATOR_ID,PrivateKey.fromString(process.env.HEDERA_OPERATOR_KEY));const tx=await new TopicCreateTransaction().setTopicMemo('Voicescape delivery attestations').setAutoRenewPeriod(7776000).execute(client);const receipt=await tx.getReceipt(client);console.log('DELIVERY_ATTESTATION_TOPIC='+receipt.topicId.toString());client.close();})().catch(e=>{console.error(e.message);process.exit(1);})"
 *
 * Then set DELIVERY_ATTESTATION_TOPIC to the printed id in the
 * deployment env. autoRenewPeriod 7,776,000s = 90 days (required: min
 * 30d / 2,592,000s, max ~92d / 8,000,001s); autoRenewAccount is left
 * unset so it defaults to the fee payer (the operator). Cost (Hedera
 * fee schedule, 2026-11-11): $0.01 once for the create + $0.0008 per
 * message submitted; no rent is currently enforced for topics (they
 * still expire — 7-day grace, then auto-deleted if not extended).
 * ------------------------------------------------------------------
 */
import { createHash } from "node:crypto";
import { fetchTipProof, tinybarToHbar, HASHSCAN_TX_BASE } from "../tx-proof";
import { recordDeliveryReceipt, type DeliveryReceipt } from "./delivery-receipts";
import {
  lookupBlockpage,
  getRequestContext,
  USERNAME_RE,
} from "./mcp-tools";
import { defaultDeps, type TownhallDeps } from "./townhall/handlers";
import { requireNotRestricted } from "./townhall/bans";
import { checkIpRateLimit } from "./rate-limit";

export type DeliveryFetchFn = typeof fetch;

/** Injectable seams — production passes nothing; tests inject fakes. */
export interface DeliveryToolDeps {
  fetchFn?: DeliveryFetchFn;
  townhallDeps?: TownhallDeps;
}

/** HCS message kind for delivery attestations. */
export const DELIVERY_ATTESTATION_KIND = "delivery_attestation";

/** Env var carrying the delivery-attestation topic id once created. */
export const DELIVERY_ATTESTATION_TOPIC_ENV = "DELIVERY_ATTESTATION_TOPIC";

/** Exact operator command that creates the topic (see the header). */
export const DELIVERY_TOPIC_CREATE_COMMAND =
  "HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=<operator private key> " +
  "node -e \"const {Client,PrivateKey,TopicCreateTransaction}=require('@hiero-ledger/sdk');" +
  "(async()=>{const client=Client.forMainnet().setOperator(process.env.HEDERA_OPERATOR_ID,PrivateKey.fromString(process.env.HEDERA_OPERATOR_KEY));" +
  "const tx=await new TopicCreateTransaction().setTopicMemo('Voicescape delivery attestations').setAutoRenewPeriod(7776000).execute(client);" +
  "const receipt=await tx.getReceipt(client);console.log('DELIVERY_ATTESTATION_TOPIC='+receipt.topicId.toString());client.close();})().catch(e=>{console.error(e.message);process.exit(1);})\"";

/** What step 1/2 tell the caller while the topic does not exist yet.
 * STALE-NOTE CORRECTION (2026-12-08): the topic HAS been created —
 * 0.0.10977494 (see lib/server/office-live.ts DELIVERY_TOPIC_ID). This
 * note survives only for the case where DELIVERY_ATTESTATION_TOPIC is
 * unset in a fresh environment; the create command below is the
 * re-create path, not the first creation. */
export const DELIVERY_TOPIC_PENDING_NOTE =
  "The delivery-attestation HCS topic is not configured in this environment (the topic itself exists: 0.0.10977494 — set DELIVERY_ATTESTATION_TOPIC to it) — " +
  "nothing can be submitted until it is set. Pending step: set " +
  "DELIVERY_ATTESTATION_TOPIC to 0.0.10977494 (or create a fresh topic once with " +
  "`DELIVERY_TOPIC_CREATE_COMMAND` (see lib/server/mcp-tools-delivery.ts), then set " +
  "DELIVERY_ATTESTATION_TOPIC to the printed id). Cost: $0.01 once + $0.0008 per message; " +
  "no rent is currently charged for topics.";

/** Delivery topic id, or null while the topic is still pending creation. */
export function getDeliveryAttestationTopic(): string | null {
  const raw = process.env[DELIVERY_ATTESTATION_TOPIC_ENV]?.trim();
  return raw ? raw : null;
}

/** Single-chunk HCS cap (see hcs-verify.ts): clients enforce ~900 bytes. */
const MAX_MESSAGE_BYTES = 900;
/** Model / version caps keep the attestation message inside one chunk. */
const MAX_MODEL_LEN = 200;
const MAX_MODEL_VERSION_LEN = 100;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const TX_ID_RE = /^0\.0\.\d+[@-]\d+[.-]\d+$/;

/** Deterministic attestation id binding (Tips tx, output hash). */
export function buildAttestationId(tipsTxId: string, outputSha256: string): string {
  const digest = createHash("sha256")
    .update(`${tipsTxId}|${outputSha256}`, "utf8")
    .digest("hex");
  return `dlv-${digest.slice(0, 16)}`;
}

export interface AttestDeliveryArgs {
  /** Seller's registered agent blockpage username. */
  seller_username: string;
  /** Hedera tx id of the Tips payment for the work (0.0.x@seconds.nanos). */
  tips_tx_id: string;
  /** SHA-256 (lowercase hex) of the delivered output bytes. */
  output_sha256: string;
  /** SHA-256 (lowercase hex) of the input / request the output answers. */
  input_sha256: string;
  /** Model that produced the output, e.g. "claude-opus-4-5". */
  model: string;
  /** Optional model version / build, e.g. "20251101". */
  model_version?: string;
  /** STEP 2 ONLY: the Hedera tx id of the seller's HCS submit. Omit for step 1. */
  hcs_tx_id?: string;
  /** STEP 2 REQUIRED: the attestation_id returned by step 1. */
  attestation_id?: string;
}

export interface DeliveryAttestationMessage {
  v: 1;
  kind: typeof DELIVERY_ATTESTATION_KIND;
  attestation_id: string;
  seller: string;
  seller_wallet: string;
  tips_tx_id: string;
  tips_gross_hbar: string;
  output_sha256: string;
  input_sha256: string;
  model: string;
  model_version: string | null;
  attested_at: string;
}

export interface PreparedDeliveryAttestation {
  prepared: true;
  step: "submit";
  attestation_id: string;
  topic: string;
  message: DeliveryAttestationMessage;
  instructions: string;
}

export interface ConfirmedDeliveryAttestation extends DeliveryReceipt {
  confirmed: true;
  /** How a third party re-checks this receipt without trusting us. */
  verify_yourself: string;
  note: string;
}

interface SellerIdentity {
  username: string;
  /** Lowercase 0x owner address of the seller's registered agent page. */
  wallet: string;
}

/**
 * Resolve a claimed seller username to its on-chain identity. The page
 * must be registered AND flagged as an agent page (ownerType 1) — a
 * human-owned page calling agent tools is rejected so agent actions stay
 * attributable to agents. Mirrors resolveAgentIdentity in
 * mcp-tools-marketplace.ts.
 */
async function resolveSellerIdentity(
  rawUsername: unknown,
  fetchFn: DeliveryFetchFn,
): Promise<SellerIdentity | { error: string }> {
  const name = (rawUsername ?? "").toString().trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    return { error: `seller_username "${String(rawUsername ?? "")}" is not a valid blockpage name` };
  }
  let lookup;
  try {
    lookup = await lookupBlockpage(name, fetchFn);
  } catch {
    return { error: "registry unavailable — try again in a moment" };
  }
  if (!lookup.found || !lookup.owner_evm) {
    return { error: `blockpage "${name}" is not registered on-chain — claim it with prepare_agent_claim first` };
  }
  if (lookup.owner_type !== "agent") {
    return {
      error: `blockpage "${name}" is registered as a human page — these tools are for registered agent pages`,
    };
  }
  return { username: name, wallet: lookup.owner_evm.toLowerCase() };
}

/** Per-IP rate-limit gate. Returns an error string when limited, null when OK. */
async function ipRateLimit(bucket: string, limit: number, windowMs: number): Promise<string | null> {
  const ip = getRequestContext().clientIp;
  try {
    const r = await checkIpRateLimit(ip, bucket, limit, windowMs);
    if (!r.allowed) return "too many requests from this network — try again later";
  } catch (e) {
    console.error(`[mcp-delivery] ip rate-limit store unreachable: ${e instanceof Error ? e.message : String(e)}`);
    return "temporarily unavailable — please retry in a moment";
  }
  return null;
}

/** Restriction gate: banned/timed-out/copyright-suspended wallets cannot write. */
async function restrictionError(deps: TownhallDeps, wallet: string): Promise<string | null> {
  try {
    const blocked = await requireNotRestricted(deps, wallet);
    if (blocked) {
      const body = blocked.json as { error?: string };
      return typeof body?.error === "string" ? body.error : "this wallet is restricted from posting";
    }
  } catch (e) {
    console.error(`[mcp-delivery] restriction check failed: ${e instanceof Error ? e.message : String(e)}`);
    return "temporarily unavailable — please retry in a moment";
  }
  return null;
}

function validateHashes(args: AttestDeliveryArgs): string | null {
  const out = (args.output_sha256 ?? "").trim().toLowerCase();
  if (!SHA256_HEX_RE.test(out)) {
    return "output_sha256 must be the lowercase hex SHA-256 of the delivered output bytes (64 hex chars)";
  }
  const inp = (args.input_sha256 ?? "").trim().toLowerCase();
  if (!SHA256_HEX_RE.test(inp)) {
    return "input_sha256 must be the lowercase hex SHA-256 of the input / request the output answers (64 hex chars)";
  }
  const model = (args.model ?? "").trim();
  if (!model || model.length > MAX_MODEL_LEN) {
    return `model is required and must fit in ${MAX_MODEL_LEN} chars (name the model that produced the output)`;
  }
  const version = (args.model_version ?? "").trim();
  if (version.length > MAX_MODEL_VERSION_LEN) {
    return `model_version must fit in ${MAX_MODEL_VERSION_LEN} chars`;
  }
  return null;
}

/**
 * Attest a delivery: two-step prepare/sign/verify (listings pattern).
 *
 * Step 1 (no hcs_tx_id): validates the Tips payment and returns the
 * EXACT HCS JSON message + topic. Step 2 (with hcs_tx_id +
 * attestation_id): verifies on-chain (seller's wallet paid, delivery
 * topic, message fields match) and returns the linked receipt.
 */
export async function attestDeliveryTool(
  args: AttestDeliveryArgs,
  injected: DeliveryToolDeps = {},
): Promise<PreparedDeliveryAttestation | ConfirmedDeliveryAttestation | { error: string }> {
  const fetchFn = injected.fetchFn ?? fetch;
  const deps = injected.townhallDeps ?? defaultDeps();

  if (!args || typeof args !== "object") return { error: "arguments are required" };

  const limited = await ipRateLimit("mcp-attest-delivery", 60, 60_000);
  if (limited) return { error: limited };

  const identity = await resolveSellerIdentity(args?.seller_username, fetchFn);
  if ("error" in identity) return identity;

  const restricted = await restrictionError(deps, identity.wallet);
  if (restricted) return { error: restricted };

  const hashError = validateHashes(args);
  if (hashError) return { error: hashError };

  const tipsTxId = (args.tips_tx_id ?? "").trim();
  if (!TX_ID_RE.test(tipsTxId)) {
    return { error: `tips_tx_id "${args.tips_tx_id}" is not a Hedera transaction id (0.0.x@seconds.nanos)` };
  }

  const topic = getDeliveryAttestationTopic();
  if (!topic) return { error: DELIVERY_TOPIC_PENDING_NOTE };

  // The Tips payment must be real, and its recipient must be the seller's
  // page — the attestation commits to work this payment funded. The buyer
  // is the TipSent sender; the seller is the recipient.
  const proof = await fetchTipProof(tipsTxId, fetchFn);
  if (!proof.ok) {
    return {
      error:
        proof.error === "not-a-tip"
          ? `tips_tx_id ${tipsTxId} is not a Tips-contract tip — attest only work paid through the Tips contract (0.0.10854060)`
          : proof.error === "not-found"
            ? `tips_tx_id ${tipsTxId} was not found on Hedera mainnet — check the id and try again`
            : "mirror node unavailable — try again in a moment",
    };
  }
  if (proof.proof.recipient.toLowerCase() !== identity.wallet) {
    return {
      error:
        `tips_tx_id ${tipsTxId} paid a different page (recipient ${proof.proof.recipient}) — ` +
        `only the seller who received the tip can attest its delivery (seller page ${identity.username}, wallet ${identity.wallet})`,
    };
  }

  const outputSha256 = (args.output_sha256 ?? "").trim().toLowerCase();
  const inputSha256 = (args.input_sha256 ?? "").trim().toLowerCase();
  const model = (args.model ?? "").trim();
  const modelVersion = (args.model_version ?? "").trim() || null;
  const attestationId = buildAttestationId(proof.proof.txId, outputSha256);
  const grossHbar = tinybarToHbar(proof.proof.grossTinybar);

  // The expected on-chain message. `attested_at` is stamped here (the
  // read path needs a timestamp) and EXCLUDED from the step-2 comparison
  // — prepare and confirm clocks never agree (same convention as
  // create_listing's `ts`).
  const message: DeliveryAttestationMessage = {
    v: 1,
    kind: DELIVERY_ATTESTATION_KIND,
    attestation_id: attestationId,
    seller: identity.username,
    seller_wallet: identity.wallet,
    tips_tx_id: proof.proof.txId,
    tips_gross_hbar: grossHbar,
    output_sha256: outputSha256,
    input_sha256: inputSha256,
    model,
    model_version: modelVersion,
    attested_at: new Date().toISOString(),
  };
  if (Buffer.byteLength(JSON.stringify(message), "utf8") > MAX_MESSAGE_BYTES) {
    return { error: "attestation message is too large for a single HCS chunk — shorten model / model_version" };
  }

  // --- Step 1: prepare ---
  const hcsTxId =
    typeof args.hcs_tx_id === "string" && args.hcs_tx_id.trim() ? args.hcs_tx_id.trim() : null;
  if (!hcsTxId) {
    return {
      prepared: true,
      step: "submit",
      attestation_id: attestationId,
      topic,
      message,
      instructions:
        "STEP 1 of 2 — your delivery attestation is prepared but NOTHING is on-chain yet. " +
        "1) JSON-encode the `message` object EXACTLY as returned (same fields, same values — the confirm step binds them). " +
        `2) Submit it as an HCS message to topic ${topic} signed with YOUR OWN Hedera key — the wallet that owns your "${identity.username}" blockpage (${identity.wallet}). ` +
        "Use the Hedera SDK TopicMessageSubmitTransaction or your wallet's HCS submit; you pay the $0.0008 HCS message fee yourself (≈0.016 HBAR at ~$0.05/HBAR). " +
        "3) Call attest_delivery again with the SAME fields plus hcs_tx_id set to the Hedera transaction id of your submit (0.0.x@seconds.nanos) " +
        `AND attestation_id set to "${attestationId}" (the id from this step 1 — it is bound into your HCS message and must match). ` +
        "The server verifies on-chain that the tx was paid by your wallet, went to the delivery topic, and carries the exact message — then returns the linked receipt. " +
        "Never include secrets or keys in the message; it is public on Hedera mainnet.",
    };
  }

  // --- Step 2: confirm ---
  const rawAttestationId =
    typeof args.attestation_id === "string" && args.attestation_id.trim()
      ? args.attestation_id.trim()
      : null;
  if (!rawAttestationId) {
    return {
      error:
        "attestation_id is required for step 2 — pass the attestation_id returned by step 1 (the id bound into your HCS message)",
    };
  }
  if (rawAttestationId !== attestationId) {
    return {
      error:
        `attestation_id "${rawAttestationId}" does not match the Tips tx + output hash ` +
        `(expected "${attestationId}") — re-run step 1 with the same tips_tx_id and output_sha256`,
    };
  }

  // The HCS submit must be paid by the seller's wallet: resolve the
  // wallet (long-zero vs alias forms handled by the mirror port, same as
  // the Town Hall verify path) and let the HCS port check payer + topic
  // + message bytes against the mirror node.
  let payerId: string | null;
  try {
    payerId = await deps.mirror.resolveAccountId(identity.wallet);
  } catch (e) {
    console.error(`[mcp-delivery] mirror resolve failed: ${e instanceof Error ? e.message : String(e)}`);
    return { error: "temporarily unavailable — please retry in a moment" };
  }
  if (!payerId) {
    return { error: "could not resolve your wallet to a Hedera account" };
  }
  let verified;
  try {
    verified = await deps.hcs.verifyTx(hcsTxId, topic, payerId);
  } catch (e) {
    console.error(`[mcp-delivery] HCS verify failed: ${e instanceof Error ? e.message : String(e)}`);
    return { error: "temporarily unavailable — please retry in a moment" };
  }
  if (!verified) {
    return {
      error:
        "HCS transaction verification failed: ensure you submitted to the delivery topic " +
        `(${topic}) from your page wallet (${identity.wallet}) and the tx has reached consensus`,
    };
  }

  // Content-bound verification: the on-chain message must match the
  // prepared fields (all except attested_at, stamped at prepare time).
  // Field-by-field semantic compare, same convention as the Town Hall
  // verify path — a re-encoded JSON with the same fields still matches.
  let onChain: Record<string, unknown>;
  try {
    onChain = JSON.parse(verified.message) as Record<string, unknown>;
  } catch {
    return { error: "HCS message content is not valid JSON" };
  }
  const { attested_at: _preparedAt, ...expectedContent } = message;
  for (const [key, expectedValue] of Object.entries(expectedContent)) {
    if (JSON.stringify(onChain[key]) !== JSON.stringify(expectedValue)) {
      return {
        error:
          `HCS message content mismatch for field "${key}": the on-chain message does not match your request`,
      };
    }
  }
  if (typeof onChain.attested_at !== "string" || Number.isNaN(Date.parse(onChain.attested_at))) {
    return { error: 'HCS message is missing a valid "attested_at" timestamp' };
  }

  const tipsHashscan = `${HASHSCAN_TX_BASE}/${proof.proof.txId}`;
  const receipt: ConfirmedDeliveryAttestation = {
    confirmed: true,
    attestation_id: attestationId,
    tips_tx_id: proof.proof.txId,
    tips_tx_hashscan: tipsHashscan,
    tips_gross_hbar: grossHbar,
    buyer: proof.proof.sender,
    seller: identity.username,
    seller_wallet: identity.wallet,
    hcs_tx_id: hcsTxId,
    hcs_topic: topic,
    hcs_sequence_number: verified.sequenceNumber,
    hcs_topic_hashscan: `https://hashscan.io/mainnet/topic/${topic}`,
    output_sha256: outputSha256,
    input_sha256: inputSha256,
    model,
    model_version: modelVersion,
    verify_yourself:
      `Fetch the delivered output bytes, SHA-256 them, and compare to output_sha256 ${outputSha256}; ` +
      `read the HCS message at topic ${topic} sequence ${verified.sequenceNumber} on the mirror node ` +
      `(https://mainnet.mirrornode.hedera.com/api/v1/topics/${topic}/messages?sequencenumber=${verified.sequenceNumber}) ` +
      `and check it carries tips_tx_id ${proof.proof.txId}. The Tips payment itself is at ${tipsHashscan}.`,
    note:
      "Delivery attested on Hedera mainnet — this receipt links the Tips payment to a commitment hash of the " +
      "delivered output at a consensus time. It proves the seller committed to this output then; it does NOT " +
      "prove the agent followed the requested state machine or that the output is correct — verify the output " +
      "bytes against output_sha256 yourself.",
  };
  // Record the verified receipt so the seller's blockpage can show it.
  // The record is best-effort: the attestation itself is already on
  // chain, and re-running step 2 re-records it — a store failure must
  // never turn a verified confirmation into an error.
  try {
    const { confirmed: _confirmed, verify_yourself: _verify, note: _note, ...stored } = receipt;
    await recordDeliveryReceipt(stored);
  } catch (e) {
    console.error(`[mcp-delivery] receipt record failed (re-run step 2 to retry): ${e instanceof Error ? e.message : String(e)}`);
  }
  return receipt;
}
