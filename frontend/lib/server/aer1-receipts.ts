/**
 * AER-1 receipt minter for x402 listing purchases (draft-zambo-aer1-26 §3).
 *
 * Context: Brennan Zambo (AER-1 creator) confirmed Dec 10 2026 that the
 * 1-cent bacon-badge sale counts as the test sale — the execution is the
 * gateway's own act (it took the payment and awarded the badge), and
 * `OBSERVED VIA GATEWAY` is the right provenance label. His two
 * conditions are baked into the shape below:
 *
 *   (1) The payment facts AND the award fact sit inside the hashed
 *       bytes — amount, asset, who paid, who got paid, the settlement
 *       reference, badge and blockpage and when.
 *   (2) The receipt says in its own text that payment and award are
 *       all it attests.
 *
 * The receipt is PUBLIC BY DESIGN: only public facts go in — never a
 * claim code, IP hash, salt, or a real user's page content.
 *
 * Immutability (§9): the record at the public URL MUST NOT be altered
 * after publishing. The signature and the HCS anchor publish ALONGSIDE
 * the receipt (in the attachments record, surfaced on the receipt page
 * and the anchor index), never by mutating the receipt bytes.
 * Corrections publish as a NEW receipt that `supersedes` the old one.
 *
 * Signing: the receipt mints UNSIGNED (hashes verify cold). The seller
 * signs the output_hash afterwards, in their own browser, with their
 * own key — the dapp only ever verifies a signature (same machinery as
 * signed page updates). The signature lands in the attachments record,
 * never in the receipt.
 *
 * Anchoring (§10): HCS has no native anchor type, so the conformant
 * mapping is `anchor_type: "witness"`. The witness_url is a live
 * decoding view of the public HCS message — the server re-reads the
 * mirror node on every request and 404s when the message does not
 * match the receipt — so the witness is the public consensus log,
 * not a publisher statement. The anchor carries ONLY the digest.
 */

import { randomUUID } from "node:crypto";
import {
  base64Canonical,
  canonicalJson,
  sha256Digest,
  sha256Hex,
  type CanonicalValue,
} from "./aer1-canonical";
import { getKvStore, type KvStore } from "./store";
import { normalizeTxId, canonicalTxId, HASHSCAN_TX_BASE } from "../tx-proof";
import { mirrorBaseUrl } from "./townhall/topics";
import {
  buildReceiptSignMessage,
  parseReceiptSignMessage,
  validateReceiptSignMessage,
  RECEIPT_SIGN_WINDOW_MS,
  type ReceiptSignMessageFields,
} from "../aer1-receipt-sign-message";
import { fetchHederaAccountKey, verifyHederaMessageSignature } from "./townhall/auth";
import { verifyX402ListingPayment, type ListingPaymentVerification } from "./x402-sales";
import { lookupBlockpage } from "./mcp-tools";
import { longZeroToAccountId } from "../session-message";
import { resolveUsernameForOwner } from "../registry-reverse";
import { computeBadges, defaultDepsForBadges, type Badge } from "./townhall/badges";
import { siteUrl } from "../seo";

export const AER1_RECEIPT_SCHEMA_VERSION = "0.4";
export const AER1_RECEIPT_PROVENANCE = "OBSERVED VIA GATEWAY";
export const AER1_MARKETPLACE_TOOL = { name: "marketplace-purchase", version: "1.0.0", scope: "public" } as const;
/** Method descriptor for the x402 listing-pay flow (AER-1 §3.4). */
export const AER1_LISTING_PAY_METHOD = "x402-listing-pay";
/** The 1-cent badge listing is the AER-1 test sale's award. */
export const AER1_BADGE_LISTING_ID = "bacon-badge";
export const AER1_BADGE_ID = "bacon-badge";

/** 10-year KV TTL for receipts and their attachments (same as x402 sales). */
export const AER1_RECEIPT_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const RECEIPT_KEY = (id: string) => `aer1-receipt:${id}`;
const RECEIPT_BY_SALE_KEY = (saleTx: string) => `aer1-receipt-by-sale:${saleTx}`;
const ATTACHMENTS_KEY = (id: string) => `aer1-receipt-attachments:${id}`;
/** Reverse link: old receipt id → the receipt that supersedes it (Gap B, Dec 10). */
const SUPERSEDED_BY_KEY = (id: string) => `aer1-receipt-superseded-by:${id}`;
const SIGN_NONCE_KEY = (username: string) => `aer1-receipt-sign-nonce:${username}`;
const SIGN_NONCE_CLAIM_KEY = (username: string, nonce: number) =>
  `aer1-receipt-sign-nonce-claim:${username}:${nonce}`;
const SIGN_NONCE_CLAIM_TTL_MS = RECEIPT_SIGN_WINDOW_MS + 60_000;

/** HCS topic that carries AER-1 anchors (same topic as delivery attestations). */
export const AER1_ANCHOR_TOPIC_DEFAULT = "0.0.10977494";
export function aer1AnchorTopic(): string {
  const env = process.env.DELIVERY_ATTESTATION_TOPIC?.trim();
  return env && /^0\.0\.\d+$/.test(env) ? env : AER1_ANCHOR_TOPIC_DEFAULT;
}
/** New message kind for x402 anchors (attest_delivery is Tips-linked). */
export const AER1_ANCHOR_KIND = "aer1_anchor";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/** One source, with its own hash next to its link (Brennan's third commitment, Dec 10). */
export interface Aer1SourceHash {
  /** Where to fetch the source bytes (a stranger re-fetches this URL and re-hashes). */
  url: string;
  /** `sha256:<hex>` of the source bytes as defined in the method descriptor — null when the hash could not be committed (see note). */
  sha256: string | null;
  /** Why the hash is null, when it is — never a silent gap. */
  note?: string;
}

/**
 * Per-source hashes, committed inside the canonical bytes (Dec 10
 * superseding receipt). Two of the three are knowable at mint time:
 * mirrorTx (the settled transaction record) and awardCheck (the badge
 * entry as returned at mint time). The third — hcsAnchor — CANNOT be
 * committed: the anchor message carries this receipt's output_hash, so
 * its digest cannot be inside the bytes it witnesses (a hash of bytes
 * that contain the output hash would be a fixed point no minter can
 * compute). Its sha256 is therefore null in the bytes, with the rule
 * stated in the note, and the message hash is recorded with the anchor
 * record instead (Aer1Anchor.message_sha256), where it reproduces
 * cold from the linked message.
 */
export interface Aer1Sources {
  mirrorTx: Aer1SourceHash;
  hcsAnchor: Aer1SourceHash & { topic: string };
  awardCheck: Aer1SourceHash;
}

/** The committed payload: payment facts + award fact, inside the hashed bytes. */
export interface Aer1ListingPayload {
  /**
   * Inner schema version — MUST equal the outer receipt_schema_version
   * (AER-1 core rule 9 / reference verifier checks 9a: version
   * agreement). A 0.4 receipt with no inner version fails binding.
   */
  receipt_schema_version: string;
  /**
   * Bound provenance claim — MUST equal the outer provenance_class
   * (core rule 9 / checks 9c: provenance binding). The gateway's
   * claim about what it observed, committed inside the hashed bytes.
   */
  issuer_claims: { provenance_class: string };
  /**
   * The tool's bare name inside the committed bytes (the valid 0.4
   * fixtures carry the name string here; the versioned object lives
   * on the outer receipt and in the §3.1 metadata block).
   */
  tool: string;
  payment: {
    method: "x402";
    settlementTx: string;
    amountTinybars: string;
    asset: "HBAR";
    payer: string;
    payee: string;
    network: "hedera:mainnet";
  };
  inputs: {
    listingId: string;
    buyerWallet: string;
    priceUsdCents: number;
    /** Seller's page username — the listing as it arrived names its seller. */
    sellerUsername: string;
  };
  outputs: {
    badgeAwarded: boolean;
    badgeId: string;
    purchaseEvent: { tx: string; timestamp: string };
    awardVerifiedAgainst: string;
    /**
     * The buyer's blockpage (the page the badge lands on), resolved
     * best-effort from the payer's account. Null when the buyer owns
     * no registered page — the award still stands; the page link is
     * simply absent. Brennan's condition 1: badge AND blockpage AND
     * when, inside the hashed bytes.
     */
    buyerPage: string | null;
  };
  /** Per-source hashes (Dec 10 superseding receipt — absent on first mints). */
  sources: Aer1Sources;
}

/** The receipt itself (what the public URL serves). */
export interface Aer1Receipt {
  id: string;
  receipt_schema_version: string;
  created_at: string;
  tool: { name: string; version: string; scope: string };
  provenance_class: string;
  canonical_bytes: string;
  output_hash: string;
  metadata_hash: string;
  input_hash: string;
  verification_status: "verified" | "unverified";
  execution_context: {
    payment: { method: string; reference: string };
    /**
     * Derived FX note (Dec 10 superseding receipt — unauthenticated
     * metadata, NOT in the hashed bytes). The implied HBAR/USD rate
     * from the listing price and the settled amount: arithmetic only,
     * never presented as the gateway's rate — the gateway's rate
     * source at sale time was not recorded.
     */
    fx?: {
      usdPerHbar: number;
      derivedFrom: string;
      source: string;
      note: string;
    };
  };
  method_descriptor: { method: string; argument_encoding: string; decode: string };
  negative_record: { not_run: string[] };
  field_provenance: { inputs: string; outputs: string; payment: string };
  attestation: string;
  /** Corrections only: the id of the receipt this one replaces (never present on a first mint). */
  supersedes?: string;
}

export interface Aer1ReceiptSignature {
  signerAccount: string;
  signerUsername: string;
  message: string;
  signature: string;
  outputHash: string;
  verifiedAt: string;
}

export interface Aer1Anchor {
  type: "aer1-anchor";
  version: "1";
  receipt_id: string;
  anchored_digest: string;
  anchor_type: "witness";
  anchored_at: string;
  proof: { witness_url: string; witness_statement: string };
  record_url: string;
  /** Mirror-node URL of the HCS message (for direct checking). */
  mirror_url: string;
  hcs_tx_id?: string;
  /**
   * `sha256:<hex>` of the decoded anchor message bytes (base64 message
   * field → UTF-8), recorded at anchor time. The message carries this
   * receipt's output hash, so its digest cannot be committed inside
   * the receipt bytes — it lives here, alongside, and reproduces cold
   * from the linked message.
   */
  message_sha256?: string;
}

/** A WhiteMagic independent-check run, recorded alongside the receipt (never inside it). */
export interface Aer1WhiteMagicVerdict {
  verified: boolean;
  verdict: string;
  structuralVerdict: string;
  idVerdict: string;
  /** The validator's anchor outcome ("absent" | "verified" | ...). */
  anchorOutcome: string;
  /** ISO timestamp of the run. */
  ranAt: string;
}

/** Signature + anchors — published ALONGSIDE the receipt, never inside it. */
export interface Aer1Attachments {
  receiptId: string;
  signature?: Aer1ReceiptSignature;
  anchors?: Aer1Anchor[];
  whiteMagic?: Aer1WhiteMagicVerdict;
}

/* ------------------------------------------------------------------ */
/* Canonical payload                                                   */
/* ------------------------------------------------------------------ */

/**
 * The published input layout (member-ordering rule). The input_hash is
 * the SHA-256 digest of the canonical JSON of this object, members
 * sorted by Unicode code point: buyerWallet, listingId, priceUsdCents,
 * sellerUsername.
 */
export function aer1ListingInputs(input: {
  listingId: string;
  buyerWallet: string;
  priceUsdCents: number;
  sellerUsername: string;
}): Aer1ListingPayload["inputs"] {
  return {
    buyerWallet: input.buyerWallet,
    listingId: input.listingId,
    priceUsdCents: input.priceUsdCents,
    sellerUsername: input.sellerUsername,
  };
}

export function aer1ListingPayload(input: {
  payment: Aer1ListingPayload["payment"];
  inputs: Aer1ListingPayload["inputs"];
  outputs: Aer1ListingPayload["outputs"];
  sources: Aer1ListingPayload["sources"];
}): Aer1ListingPayload {
  return {
    // Inner commitments (core rule 9): the schema version and the
    // provenance claim live INSIDE the hashed bytes and must equal
    // the outer receipt members, or the receipt fails binding in
    // every conformant verifier (Python + JS runners agree).
    receipt_schema_version: AER1_RECEIPT_SCHEMA_VERSION,
    issuer_claims: { provenance_class: AER1_RECEIPT_PROVENANCE },
    tool: AER1_MARKETPLACE_TOOL.name,
    payment: input.payment,
    inputs: input.inputs,
    outputs: input.outputs,
    sources: input.sources,
  };
}

/** Canonical bytes (base64 of the canonical JSON of the payload). */
export function aer1CanonicalBytes(payload: Aer1ListingPayload): string {
  const json = canonicalJson(payload as unknown as CanonicalValue);
  return base64Canonical(Buffer.from(json, "utf8"));
}

/** The digest string of the canonical payload bytes. */
export function aer1OutputHash(canonicalBytes: string): string {
  return sha256Digest(Buffer.from(canonicalBytes, "base64"));
}

/** The digest string of the canonical JSON of the inputs object. */
export function aer1InputHash(inputs: Aer1ListingPayload["inputs"]): string {
  return sha256Digest(canonicalJson(inputs as unknown as CanonicalValue));
}

/**
 * The metadata block (§3.1) — exactly the six members, sorted by code
 * point at every level. metadata_hash is the digest of its canonical
 * JSON (REQUIRED for schema 0.4).
 */
export function aer1MetadataBlock(receipt: {
  id: string;
  created_at: string;
  output_hash: string;
}): { created_at: string; id: string; output_hash: string; provenance_class: string; receipt_schema_version: string; tool: { name: string; scope: string; version: string } } {
  return {
    created_at: receipt.created_at,
    id: receipt.id,
    output_hash: receipt.output_hash,
    provenance_class: AER1_RECEIPT_PROVENANCE,
    receipt_schema_version: AER1_RECEIPT_SCHEMA_VERSION,
    tool: { name: AER1_MARKETPLACE_TOOL.name, scope: AER1_MARKETPLACE_TOOL.scope, version: AER1_MARKETPLACE_TOOL.version },
  };
}

export function aer1MetadataHash(block: ReturnType<typeof aer1MetadataBlock>): string {
  return sha256Digest(canonicalJson(block as unknown as CanonicalValue));
}

/**
 * Structural self-check (§6): recompute output_hash and metadata_hash
 * from the stored bytes and check the id, timestamps, and provenance.
 * The minter runs it before storing; the public route runs it before
 * serving. A receipt that fails it is never published.
 */
export function verifyAer1ReceiptStructure(receipt: unknown): { ok: true } | { ok: false; reason: string } {
  if (!receipt || typeof receipt !== "object") return { ok: false, reason: "receipt is not an object" };
  const r = receipt as Record<string, unknown>;
  if (typeof r.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(r.id)) {
    return { ok: false, reason: "bad receipt id" };
  }
  if (r.id === "00000000-0000-0000-0000-000000000000") return { ok: false, reason: "nil receipt id" };
  if (r.receipt_schema_version !== AER1_RECEIPT_SCHEMA_VERSION) return { ok: false, reason: "bad schema version" };
  if (r.provenance_class !== AER1_RECEIPT_PROVENANCE) return { ok: false, reason: "bad provenance class" };
  if (typeof r.created_at !== "string" || Number.isNaN(Date.parse(r.created_at))) {
    return { ok: false, reason: "bad created_at" };
  }
  if (typeof r.canonical_bytes !== "string") return { ok: false, reason: "missing canonical_bytes" };
  let payloadJson: string;
  try {
    payloadJson = Buffer.from(r.canonical_bytes, "base64").toString("utf8");
  } catch {
    return { ok: false, reason: "canonical_bytes is not base64" };
  }
  // Canonical base64: re-encoding the decoded bytes must reproduce the
  // stored string exactly (catches non-canonical padding / pad bits).
  if (base64Canonical(Buffer.from(payloadJson, "utf8")) !== r.canonical_bytes) {
    return { ok: false, reason: "canonical_bytes is not canonical base64" };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(payloadJson);
  } catch {
    return { ok: false, reason: "canonical_bytes is not JSON" };
  }
  if (!payload || typeof payload !== "object") return { ok: false, reason: "payload is not an object" };
  const p = payload as Record<string, unknown>;
  const inputs = p.inputs;
  if (!inputs || typeof inputs !== "object") return { ok: false, reason: "payload has no inputs" };
  // The canonical bytes must be the canonical form of the payload —
  // re-serializing must reproduce them exactly.
  try {
    if (aer1CanonicalBytes(payload as Aer1ListingPayload) !== r.canonical_bytes) {
      return { ok: false, reason: "canonical_bytes is not the canonical form of the payload" };
    }
  } catch {
    return { ok: false, reason: "payload cannot be canonically serialized" };
  }
  if (r.output_hash !== aer1OutputHash(r.canonical_bytes)) {
    return { ok: false, reason: "output_hash mismatch" };
  }
  if (r.input_hash !== aer1InputHash(inputs as Aer1ListingPayload["inputs"])) {
    return { ok: false, reason: "input_hash mismatch" };
  }
  const block = aer1MetadataBlock({ id: r.id, created_at: r.created_at, output_hash: r.output_hash as string });
  if (r.metadata_hash !== aer1MetadataHash(block)) return { ok: false, reason: "metadata_hash mismatch" };
  if (r.verification_status !== "verified" && r.verification_status !== "unverified") {
    return { ok: false, reason: "bad verification_status" };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Minter                                                              */
/* ------------------------------------------------------------------ */

export interface MintAer1ListingReceiptInput {
  /** Settlement transaction id (any shard.realm.num@sec.nanos spelling). */
  saleTx: string;
  /** Listing that was bought ("bacon-badge" for the test sale). */
  listingId: string;
  /** Seller account that the payment went to (resolved by the route). */
  sellerAccount: string;
  /** Seller's page username (the signing identity). */
  sellerUsername: string;
  /** Price in tinybars the buyer paid (must match the mirror tx). */
  amountTinybars: string;
  /** Listing price in USD cents (the published price). */
  priceUsdCents: number;
  /** Id of the receipt this one corrects (supersedes flow, §9). */
  supersedes?: string;
  /** Site origin for the award-check link (defaults to the canonical site URL). */
  origin?: string;
}

export interface MintAer1ReceiptDeps {
  store?: KvStore;
  /** Test hook: override the payment verification (defaults to the mirror-node check). */
  verifyPayment?: (input: {
    saleTx: string;
    expectedSeller: string;
    expectedAmountTinybars: bigint;
  }) => Promise<ListingPaymentVerification>;
  /** Test hook: override the buyer-page resolution (defaults to the registry reverse lookup). */
  resolveBuyerPage?: (account: string) => Promise<string | null>;
  /** Test hook: override the receipt id (defaults to randomUUID). */
  uuid?: () => string;
  /** Test hook: override the clock (defaults to Date.now). */
  nowMs?: () => number;
  /** Test hook: override the JSON fetch for the mirror-tx source hash (defaults to a live mirror read). */
  fetchJson?: (url: string) => Promise<unknown | null>;
  /** Test hook: override the award-badge lookup (defaults to computeBadges). */
  computeAwardBadges?: (input: { username: string; wallet: string }) => Promise<{ badges: Badge[] }>;
}

export type MintAer1ListingReceiptResult =
  | { ok: true; receipt: Aer1Receipt; replayed: boolean }
  | { ok: false; code: "payment-unverified" | "bad-input" | "receipt-not-found" | "bad-supersedes" | "source-unavailable"; reason: string; retryable?: boolean };

const ACCOUNT_RE = /^0\.0\.\d+$/;
const LISTING_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Mint the AER-1 receipt for a verified x402 listing purchase.
 *
 * The payment is re-verified against the mirror node at mint time
 * (never trusted from the caller's claim): the tx must exist, be
 * SUCCESS, carry the exact amount to the seller, and its payer becomes
 * the receipt's payer. The award is the deterministic rule — a
 * verified payment for a badge listing awards the badge — so the award
 * fact in the receipt is derived, not asserted. The receipt mints
 * UNSIGNED; the signature and HCS anchor land afterwards, alongside.
 *
 * Idempotent on the sale tx: a second mint for the same tx returns the
 * first receipt (replayed: true) — EXCEPT a mint WITH `supersedes`
 * naming that first receipt, which mints a new receipt that corrects
 * it (§9). A superseding mint for a receipt that already has a
 * successor returns the existing successor as replayed, so the chain
 * stays linear: each receipt points to its direct successor only.
 */
export async function mintAer1ListingReceipt(
  input: MintAer1ListingReceiptInput,
  deps: MintAer1ReceiptDeps = {},
): Promise<MintAer1ListingReceiptResult> {
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now;
  const verifyPayment = deps.verifyPayment ?? verifyX402ListingPayment;
  const resolveBuyerPage = deps.resolveBuyerPage ?? resolveUsernameForOwner;

  const tx = normalizeTxId(input.saleTx);
  if (!tx.ok) return { ok: false, code: "bad-input", reason: `bad sale transaction id: ${input.saleTx}` };
  if (!LISTING_ID_RE.test(input.listingId)) return { ok: false, code: "bad-input", reason: `bad listing id: ${input.listingId}` };
  if (!ACCOUNT_RE.test(input.sellerAccount)) return { ok: false, code: "bad-input", reason: `bad seller account: ${input.sellerAccount}` };
  const sellerUsername = (input.sellerUsername ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(sellerUsername)) {
    return { ok: false, code: "bad-input", reason: `bad seller username: ${input.sellerUsername}` };
  }
  let amount: bigint;
  try {
    amount = BigInt(input.amountTinybars);
  } catch {
    return { ok: false, code: "bad-input", reason: `bad amount: ${input.amountTinybars}` };
  }
  if (amount <= 0n) return { ok: false, code: "bad-input", reason: "amount must be positive" };
  if (!Number.isSafeInteger(input.priceUsdCents) || input.priceUsdCents <= 0) {
    return { ok: false, code: "bad-input", reason: "priceUsdCents must be a positive integer" };
  }
  if (input.supersedes !== undefined && !UUID_RE.test(input.supersedes)) {
    return { ok: false, code: "bad-input", reason: "bad supersedes receipt id" };
  }

  // Supersedes carve-out (Gap A, Dec 10): a mint WITH `supersedes`
  // naming the receipt for THIS sale mints a new receipt instead of
  // replaying the old one. Anything else about the named receipt is
  // refused — a correction for a different sale, or for a receipt
  // that does not exist, is a caller error, never a mint.
  let supersededReceipt: Aer1Receipt | null = null;
  if (input.supersedes) {
    supersededReceipt = await getAer1Receipt(input.supersedes, { store });
    if (!supersededReceipt) {
      return { ok: false, code: "bad-supersedes", reason: `no such receipt: ${input.supersedes}` };
    }
    let oldPayload: Aer1ListingPayload | null = null;
    try {
      oldPayload = JSON.parse(Buffer.from(supersededReceipt.canonical_bytes, "base64").toString("utf8")) as Aer1ListingPayload;
    } catch {
      oldPayload = null;
    }
    if (!oldPayload || oldPayload.payment?.settlementTx !== canonicalTxId(tx.txId)) {
      return { ok: false, code: "bad-supersedes", reason: "superseded receipt is for a different sale" };
    }
    // Already superseded: the chain stays linear — return the
    // existing successor as replayed instead of forking it.
    const successorId = await getSupersedingReceiptId(input.supersedes, { store });
    if (successorId) {
      const successor = await getAer1Receipt(successorId, { store });
      if (successor) return { ok: true, receipt: successor, replayed: true };
    }
  }

  // Idempotency: one sale tx = one receipt (skipped for a superseding
  // mint — the carve-out above already validated the old receipt).
  if (!input.supersedes) {
    const existingId = await store.get(RECEIPT_BY_SALE_KEY(tx.txId));
    if (existingId) {
      const existing = await getAer1Receipt(existingId, { store });
      if (existing) return { ok: true, receipt: existing, replayed: true };
    }
  }

  // The payment is re-read from the mirror node at mint time.
  const payment = await verifyPayment({
    saleTx: tx.txId,
    expectedSeller: input.sellerAccount,
    expectedAmountTinybars: amount,
  });
  if (!payment.ok) {
    return {
      ok: false,
      code: "payment-unverified",
      reason: payment.reason,
      retryable: payment.retryable ?? false,
    };
  }

  const createdAt = new Date(nowMs()).toISOString();
  const id = deps.uuid ? deps.uuid() : randomUUID();
  const badgeId = input.listingId === AER1_BADGE_LISTING_ID ? AER1_BADGE_ID : `purchase:${input.listingId}`;
  const mirrorTxUrl = `${mirrorBaseUrl()}/api/v1/transactions/${encodeURIComponent(tx.txId)}`;
  // The buyer's blockpage (the page the badge lands on), resolved
  // best-effort. A failed lookup is null, never a refusal — the award
  // stands on the verified payment either way.
  const buyerPage = await resolveBuyerPage(payment.payer).catch(() => null);
  const origin = (input.origin ?? siteUrl()).replace(/\/+$/, "");
  const anchorTopic = aer1AnchorTopic();

  // Per-source hashes (Dec 10 superseding receipt — Brennan's third
  // commitment: each source with its own hash next to the link). S1
  // and S3 are computed here, at mint time, and committed in the
  // canonical bytes. S2 cannot be: the anchor message carries this
  // receipt's output hash, so its digest cannot be inside the bytes
  // it witnesses — its hash is recorded with the anchor record
  // instead (see submitAer1Anchor).
  const fetchJson = deps.fetchJson ?? ((url: string) => mirrorGetJson(url, fetch));
  const mirrorTxBody = await fetchJson(mirrorTxUrl).catch(() => null);
  if (mirrorTxBody === null || mirrorTxBody === undefined) {
    return {
      ok: false,
      code: "source-unavailable",
      reason: "mirror transaction record did not answer — try again in a moment",
      retryable: true,
    };
  }
  const computeAwardBadges =
    deps.computeAwardBadges ??
    (async (args: { username: string; wallet: string }) =>
      computeBadges(defaultDepsForBadges().hcs, { username: args.username, wallet: args.wallet }));
  const awardCheckUrl =
    typeof buyerPage === "string" && buyerPage
      ? `${origin}/api/townhall/badges?username=${encodeURIComponent(buyerPage)}&wallet=${encodeURIComponent(payment.payer)}`
      : `${origin}/api/townhall/badges?wallet=${encodeURIComponent(payment.payer)}`;
  let awardCheckSha: string | null = null;
  let awardCheckNote: string | undefined;
  if (typeof buyerPage === "string" && buyerPage) {
    const awardBadges = await computeAwardBadges({ username: buyerPage, wallet: payment.payer }).catch(() => null);
    if (!awardBadges) {
      return {
        ok: false,
        code: "source-unavailable",
        reason: "award check did not answer — try again in a moment",
        retryable: true,
      };
    }
    const entry = (awardBadges.badges ?? []).find((b) => b.id === badgeId);
    if (!entry) {
      return {
        ok: false,
        code: "source-unavailable",
        reason: `award check did not return the ${badgeId} entry — try again in a moment`,
        retryable: true,
      };
    }
    awardCheckSha = sha256Digest(canonicalJson(entry as unknown as CanonicalValue));
  } else {
    awardCheckNote = "no blockpage for the buyer — the award check needs the buyer's page username";
  }
  const sources: Aer1Sources = {
    mirrorTx: {
      url: mirrorTxUrl,
      sha256: sha256Digest(canonicalJson(mirrorTxBody as unknown as CanonicalValue)),
    },
    hcsAnchor: {
      topic: anchorTopic,
      url: `${mirrorBaseUrl()}/api/v1/topics/${anchorTopic}/messages`,
      sha256: null,
      note: "The anchor message carries this receipt's output_hash, so its digest cannot be committed inside the bytes it witnesses. The message hash is recorded with the anchor record and reproduces cold from the linked message.",
    },
    awardCheck: {
      url: awardCheckUrl,
      sha256: awardCheckSha,
      ...(awardCheckNote ? { note: awardCheckNote } : {}),
    },
  };
  const payload = aer1ListingPayload({
    payment: {
      method: "x402",
      settlementTx: canonicalTxId(tx.txId),
      amountTinybars: amount.toString(),
      asset: "HBAR",
      payer: payment.payer,
      payee: input.sellerAccount,
      network: "hedera:mainnet",
    },
    inputs: aer1ListingInputs({
      listingId: input.listingId,
      buyerWallet: payment.payer,
      priceUsdCents: input.priceUsdCents,
      sellerUsername,
    }),
    outputs: {
      badgeAwarded: true,
      badgeId,
      purchaseEvent: { tx: canonicalTxId(tx.txId), timestamp: payment.consensusTimestamp },
      awardVerifiedAgainst: mirrorTxUrl,
      buyerPage: typeof buyerPage === "string" && buyerPage ? buyerPage : null,
    },
    sources,
  });
  const canonicalBytes = aer1CanonicalBytes(payload);
  const outputHash = aer1OutputHash(canonicalBytes);
  const receipt: Aer1Receipt = {
    id,
    receipt_schema_version: AER1_RECEIPT_SCHEMA_VERSION,
    created_at: createdAt,
    tool: { ...AER1_MARKETPLACE_TOOL },
    provenance_class: AER1_RECEIPT_PROVENANCE,
    canonical_bytes: canonicalBytes,
    output_hash: outputHash,
    metadata_hash: aer1MetadataHash(
      aer1MetadataBlock({ id, created_at: createdAt, output_hash: outputHash }),
    ),
    input_hash: aer1InputHash(payload.inputs),
    verification_status: "verified",
    execution_context: {
      payment: { method: "x402", reference: canonicalTxId(tx.txId) },
      // Derived FX note (Dec 10): the implied rate from the listing
      // price and the settled amount — arithmetic only, never the
      // gateway's observed rate (its source was not recorded).
      fx: aer1DerivedFx(input.priceUsdCents, amount.toString()),
    },
    method_descriptor: {
      method: AER1_LISTING_PAY_METHOD,
      argument_encoding:
        "Canonical JSON of the inputs object: member names sorted by Unicode code point at every level, no whitespace outside strings, string escaping per AER-1 §7.1 (Python json.dumps ensure_ascii=True). Inputs object members, sorted: buyerWallet, listingId, priceUsdCents, sellerUsername.",
      decode:
        "Canonical JSON of the committed payload object {inputs, issuer_claims, outputs, payment, receipt_schema_version, sources, tool} under the same serialization. The payment facts (amount, asset, payer, payee, settlement transaction) and the award fact (badge awarded, badge id, purchase event, award verification reference) are inside the hashed bytes, as are the inner schema version (equal to the outer receipt_schema_version) and the bound provenance claim (issuer_claims.provenance_class, equal to the outer provenance_class). The sources member commits a hash of each source the receipt was checked against at mint time: mirrorTx is the SHA-256 of the canonical JSON of the mirror-node transaction record at awardVerifiedAgainst; awardCheck is the SHA-256 of the canonical JSON of the single badge entry for the buyer as returned by the badges endpoint at mint time (a mint-time snapshot — a later re-fetch may differ if more badges were awarded). hcsAnchor carries no hash inside the bytes because the anchor message commits this receipt's output hash — its digest cannot be inside the bytes it witnesses — so the message hash is recorded with the anchor record instead and reproduces cold from the linked message.",
    },
    negative_record: { not_run: ["agent-tool-execution", "model-inference"] },
    field_provenance: {
      inputs: "tool",
      outputs: "tool",
      payment: "counterparty",
    },
    attestation:
      "This receipt attests only that the x402 payment settled and the badge was awarded, as observed by the gateway. It attests no agent tool execution and no model inference.",
    ...(input.supersedes ? { supersedes: input.supersedes } : {}),
  };

  // Self-check before storing: a receipt that fails §6 is never published.
  const selfCheck = verifyAer1ReceiptStructure(receipt);
  if (!selfCheck.ok) {
    return { ok: false, code: "bad-input", reason: `receipt self-check failed: ${selfCheck.reason}` };
  }

  // Claim first (atomic): the winner stores, a concurrent loser
  // re-reads the winner's receipt and returns it as replayed. A
  // superseding mint claims the superseded-by index of the OLD
  // receipt — the by-sale index keeps pointing at the original, so a
  // plain re-mint still returns it.
  if (input.supersedes && supersededReceipt) {
    const claimed = await store.setNx(SUPERSEDED_BY_KEY(input.supersedes), id, AER1_RECEIPT_TTL_MS);
    if (!claimed) {
      const winnerId = await getSupersedingReceiptId(input.supersedes, { store });
      if (winnerId) {
        const winner = await getAer1Receipt(winnerId, { store });
        if (winner) return { ok: true, receipt: winner, replayed: true };
      }
    }
  } else {
    const claimed = await store.setNx(RECEIPT_BY_SALE_KEY(tx.txId), id, AER1_RECEIPT_TTL_MS);
    if (!claimed) {
      const winnerId = await store.get(RECEIPT_BY_SALE_KEY(tx.txId));
      if (winnerId) {
        const winner = await getAer1Receipt(winnerId, { store });
        if (winner) return { ok: true, receipt: winner, replayed: true };
      }
    }
  }
  await store.set(RECEIPT_KEY(id), JSON.stringify(receipt), AER1_RECEIPT_TTL_MS);
  return { ok: true, receipt, replayed: false };
}

export async function getAer1Receipt(
  id: string,
  deps: { store?: KvStore } = {},
): Promise<Aer1Receipt | null> {
  if (!UUID_RE.test(id)) return null;
  const raw = await (deps.store ?? getKvStore()).get(RECEIPT_KEY(id));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.id !== id) return null;
    return parsed as Aer1Receipt;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Attachments: signature + anchors (alongside, never inside)          */
/* ------------------------------------------------------------------ */

export async function getAer1Attachments(
  receiptId: string,
  deps: { store?: KvStore } = {},
): Promise<Aer1Attachments> {
  const raw = await (deps.store ?? getKvStore()).get(ATTACHMENTS_KEY(receiptId));
  if (!raw) return { receiptId };
  try {
    const parsed = JSON.parse(raw) as Aer1Attachments;
    return { receiptId, signature: parsed.signature, anchors: parsed.anchors, whiteMagic: parsed.whiteMagic };
  } catch {
    return { receiptId };
  }
}

/** The receipt that supersedes `receiptId`, if one has minted (direct successor only — the chain is walkable receipt to receipt). */
export async function getSupersedingReceiptId(
  receiptId: string,
  deps: { store?: KvStore } = {},
): Promise<string | null> {
  const raw = await (deps.store ?? getKvStore()).get(SUPERSEDED_BY_KEY(receiptId));
  return typeof raw === "string" && UUID_RE.test(raw) ? raw : null;
}

/** The implied HBAR/USD rate from the listing price and the settled amount — arithmetic only, never the gateway's observed rate. */
export function aer1DerivedFx(priceUsdCents: number, amountTinybars: string): {
  usdPerHbar: number;
  derivedFrom: string;
  source: string;
  note: string;
} {
  const hbar = Number(amountTinybars) / 1e8;
  const usdPerHbar = Math.round((priceUsdCents / 100 / hbar) * 1e6) / 1e6;
  return {
    usdPerHbar,
    derivedFrom: `priceUsdCents ${priceUsdCents} and amountTinybars ${amountTinybars}`,
    source: "derived — the gateway's rate source at sale time was not recorded",
    note: "arithmetic only, not observed",
  };
}

async function saveAttachments(receiptId: string, attachments: Aer1Attachments, store: KvStore): Promise<void> {
  await store.set(ATTACHMENTS_KEY(receiptId), JSON.stringify(attachments), AER1_RECEIPT_TTL_MS);
}

export interface RecordWhiteMagicVerdictInput {
  receiptId: string;
  /** The verbatim WhiteMagic verdict JSON for this receipt. */
  verdict: unknown;
}

export type RecordWhiteMagicVerdictResult =
  | { ok: true; whiteMagic: Aer1WhiteMagicVerdict }
  | { ok: false; code: "receipt-not-found" | "verdict-mismatch"; reason: string };

/**
 * Record a WhiteMagic independent-check run alongside a receipt (never
 * inside it). The verdict is accepted only when its id and output_hash
 * match the stored receipt — a verdict for another receipt is refused,
 * never stored. The receipt page renders the recorded run as the
 * "Independent check" line; before any run it says "not yet run".
 */
export async function recordWhiteMagicVerdict(
  input: RecordWhiteMagicVerdictInput,
  deps: { store?: KvStore; nowMs?: () => number } = {},
): Promise<RecordWhiteMagicVerdictResult> {
  const store = deps.store ?? getKvStore();
  const receipt = await getAer1Receipt(input.receiptId, { store });
  if (!receipt) return { ok: false, code: "receipt-not-found", reason: "no such receipt" };
  const v = (input.verdict ?? {}) as Record<string, unknown>;
  if (
    typeof v.verified !== "boolean" ||
    typeof v.verdict !== "string" ||
    typeof v.structural_verdict !== "string" ||
    typeof v.id_verdict !== "string"
  ) {
    return { ok: false, code: "verdict-mismatch", reason: "verdict is missing its verdict fields" };
  }
  if (v.id !== receipt.id || v.output_hash !== receipt.output_hash) {
    return { ok: false, code: "verdict-mismatch", reason: "verdict is for a different receipt (id / output_hash mismatch)" };
  }
  const anchorOutcome =
    typeof v.anchor === "string"
      ? v.anchor
      : typeof v.anchor === "object" && v.anchor !== null && typeof (v.anchor as Record<string, unknown>).outcome === "string"
        ? ((v.anchor as Record<string, unknown>).outcome as string)
        : "unknown";
  const whiteMagic: Aer1WhiteMagicVerdict = {
    verified: v.verified,
    verdict: v.verdict,
    structuralVerdict: v.structural_verdict,
    idVerdict: v.id_verdict,
    anchorOutcome,
    ranAt: new Date((deps.nowMs ?? Date.now)()).toISOString(),
  };
  const attachments = await getAer1Attachments(input.receiptId, { store });
  await saveAttachments(input.receiptId, { ...attachments, whiteMagic }, store);
  return { ok: true, whiteMagic };
}

/** Next nonce for a seller's receipt signature (starts at 1). */
export async function getNextReceiptSignNonce(
  username: string,
  deps: { store?: KvStore } = {},
): Promise<number> {
  const raw = await (deps.store ?? getKvStore()).get(SIGN_NONCE_KEY(username));
  const n = raw ? Number(raw) : 0;
  return (Number.isSafeInteger(n) && n >= 0 ? n : 0) + 1;
}

export interface SubmitReceiptSignatureInput {
  receiptId: string;
  message: string;
  signature: string;
  /** Origin the signature is addressed to (APP_ORIGIN). */
  origin: string;
}

export type SubmitReceiptSignatureResult =
  | { ok: true; signature: Aer1ReceiptSignature; replayed: boolean }
  | { ok: false; code: "receipt-not-found" | "bad-message" | "not-seller" | "bad-signature" | "stale-nonce" | "already-signed" | "mirror-unavailable"; reason: string };

/**
 * Record a seller's signature for a minted receipt. Verifies:
 * the message parses and is fresh, the message's receipt id and output
 * hash match the stored receipt, the signer is the receipt's payee
 * (the seller), the nonce is strictly increasing for that seller, and
 * the signature verifies against the seller's mirror-node key.
 * One signature per receipt: a second, different signature is refused.
 */
export async function submitReceiptSignature(
  input: SubmitReceiptSignatureInput,
  deps: {
    store?: KvStore;
    nowMs?: () => number;
    /** Test hook: override the page-owner lookup (defaults to the on-chain Registry read). */
    lookupPage?: (username: string) => Promise<{ found: boolean; owner_account?: string | null; owner_evm?: string | null }>;
    /** Test hook: override the mirror-node account-key lookup. */
    fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
  } = {},
): Promise<SubmitReceiptSignatureResult> {
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now;
  const lookupPage = deps.lookupPage ?? lookupBlockpage;
  const fetchAccountKey = deps.fetchAccountKey ?? fetchHederaAccountKey;
  const receipt = await getAer1Receipt(input.receiptId, { store });
  if (!receipt) return { ok: false, code: "receipt-not-found", reason: "no such receipt" };

  const attachments = await getAer1Attachments(input.receiptId, { store });
  const parsed = parseReceiptSignMessage(input.message);
  if (parsed && attachments.signature) {
    // Identical re-presentation of the signature already on file.
    if (
      attachments.signature.signature === input.signature &&
      attachments.signature.message === input.message &&
      attachments.signature.outputHash === receipt.output_hash
    ) {
      return { ok: true, signature: attachments.signature, replayed: true };
    }
    return { ok: false, code: "already-signed", reason: "this receipt already carries a different signature" };
  }

  const validation = validateReceiptSignMessage(input.message, { nowMs: nowMs(), expectedOrigin: input.origin });
  if (!validation.ok || !validation.fields) {
    return { ok: false, code: "bad-message", reason: validation.reason ?? "bad sign message" };
  }
  const fields = validation.fields as ReceiptSignMessageFields;
  if (fields.receiptId !== receipt.id) return { ok: false, code: "bad-message", reason: "sign message is for a different receipt" };
  if (fields.outputHash !== receipt.output_hash) {
    return { ok: false, code: "bad-message", reason: "sign message output hash does not match the receipt" };
  }

  // The signer must be the receipt's payee (the seller). The payload is
  // the source of truth — decoded from the frozen canonical bytes.
  let payload: Aer1ListingPayload;
  try {
    payload = JSON.parse(Buffer.from(receipt.canonical_bytes, "base64").toString("utf8")) as Aer1ListingPayload;
  } catch {
    return { ok: false, code: "bad-message", reason: "receipt payload is unreadable" };
  }

  // Resolve the signer's on-chain account from their page and check it
  // is the receipt's payee. A failed lookup is "cannot confirm"
  // (mirror-unavailable), never "not the seller" — the two must not be
  // confused (same rule as signed page updates).
  let page;
  try {
    page = await lookupPage(fields.signerUsername);
  } catch {
    return { ok: false, code: "mirror-unavailable", reason: "could not confirm the page owner — try again in a moment" };
  }
  if (!page.found) return { ok: false, code: "not-seller", reason: "signer's page is not registered on-chain" };
  const signerAccount =
    page.owner_account ?? (page.owner_evm ? longZeroToAccountId(page.owner_evm) : null);
  if (!signerAccount || !ACCOUNT_RE.test(signerAccount)) {
    return { ok: false, code: "mirror-unavailable", reason: "could not confirm the page owner — try again in a moment" };
  }
  if (signerAccount !== payload.payment.payee) {
    return { ok: false, code: "not-seller", reason: "signer is not the receipt's payee" };
  }

  // Nonce: strictly increasing per seller (same pattern as page updates).
  const nonceRaw = await store.get(SIGN_NONCE_KEY(fields.signerUsername));
  const lastNonce = nonceRaw ? Number(nonceRaw) : 0;
  if (fields.nonce <= lastNonce) {
    return { ok: false, code: "stale-nonce", reason: "nonce already used — sign a fresh message" };
  }
  const claimKey = SIGN_NONCE_CLAIM_KEY(fields.signerUsername, fields.nonce);
  const claimed = await store.setNx(claimKey, sha256Hex(input.signature), SIGN_NONCE_CLAIM_TTL_MS);
  if (!claimed) {
    const replay = await getAer1Attachments(input.receiptId, { store });
    if (replay.signature?.signature === input.signature) {
      return { ok: true, signature: replay.signature, replayed: true };
    }
    return { ok: false, code: "stale-nonce", reason: "nonce already used — sign a fresh message" };
  }

  // Verify the signature against the seller's mirror-node key (same
  // crypto as the sign-in path: Ed25519, or ECDSA secp256k1 over
  // keccak256 — the Hedera wallet signMessage convention).
  const key = await fetchAccountKey(signerAccount);
  if (!key) return { ok: false, code: "mirror-unavailable", reason: "could not load the seller's public key — try again in a moment" };
  const keyType = (key.keyType ?? "").toUpperCase();
  if (keyType !== "ED25519" && keyType !== "ECDSA_SECP256K1" && keyType !== "ECDSA") {
    return { ok: false, code: "bad-signature", reason: `this wallet's key type (${key.keyType}) cannot sign receipts — use an Ed25519 or ECDSA wallet` };
  }
  const sigOk = verifyHederaMessageSignature({
    message: input.message,
    signatureHex: input.signature,
    keyHex: key.keyHex,
    keyType: key.keyType,
  });
  if (!sigOk) return { ok: false, code: "bad-signature", reason: "signature does not verify against the signer's key" };

  const signatureRecord: Aer1ReceiptSignature = {
    signerAccount,
    signerUsername: fields.signerUsername,
    message: input.message,
    signature: input.signature,
    outputHash: receipt.output_hash,
    verifiedAt: new Date(nowMs()).toISOString(),
  };
  await store.set(SIGN_NONCE_KEY(fields.signerUsername), String(fields.nonce), AER1_RECEIPT_TTL_MS);
  const fresh = await getAer1Attachments(input.receiptId, { store });
  if (fresh.signature && fresh.signature.signature !== input.signature) {
    return { ok: false, code: "already-signed", reason: "this receipt already carries a different signature" };
  }
  await saveAttachments(input.receiptId, { ...fresh, signature: signatureRecord }, store);
  return { ok: true, signature: signatureRecord, replayed: false };
}

/* ------------------------------------------------------------------ */
/* HCS anchor (§10: witness mapping)                                   */
/* ------------------------------------------------------------------ */

export interface SubmitAer1AnchorInput {
  receiptId: string;
  /** HCS topic (defaults to the delivery-attestation topic). */
  topic?: string;
  /** Consensus sequence number of the anchor message. */
  sequence: number;
  /** Transaction id of the HCS submit (optional, for the statement). */
  hcsTxId?: string;
  /** Public URL of the receipt (record_url). */
  receiptUrl: string;
  /** Public URL of the anchor-statement endpoint (witness_url). */
  statementUrl: string;
}

export type SubmitAer1AnchorResult =
  | { ok: true; anchor: Aer1Anchor; replayed: boolean }
  | { ok: false; code: "receipt-not-found" | "anchor-not-found" | "anchor-mismatch" | "mirror-unreachable"; reason: string; retryable?: boolean };

interface MirrorHcsMessage {
  consensus_timestamp: string;
  message: string;
  sequence_number: number;
  topic_id?: string;
}

type FetchFn = typeof fetch;

async function mirrorGetJson(url: string, fetchImpl: FetchFn): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseHcsMessage(j: unknown): MirrorHcsMessage | null {
  const pick = (o: Record<string, unknown>): MirrorHcsMessage | null => {
    const message = typeof o.message === "string" ? o.message : null;
    const seq = typeof o.sequence_number === "number" ? o.sequence_number : null;
    const ts = typeof o.consensus_timestamp === "string" ? o.consensus_timestamp : null;
    if (!message || seq === null || !ts) return null;
    return { consensus_timestamp: ts, message, sequence_number: seq, topic_id: typeof o.topic_id === "string" ? o.topic_id : undefined };
  };
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  if (Array.isArray(o.messages) && o.messages.length > 0) return pick(o.messages[0] as Record<string, unknown>);
  return pick(o);
}

function rfc3339FromConsensus(ts: string): string | null {
  const m = /^(\d+)\.(\d+)$/.exec(ts.trim());
  if (!m) return null;
  const sec = Number(m[1]);
  const nanos = m[2].padEnd(9, "0").slice(0, 9);
  if (!Number.isSafeInteger(sec)) return null;
  return new Date(sec * 1000 + Math.floor(Number(nanos) / 1e6)).toISOString();
}

/**
 * Record an HCS anchor for a minted receipt. The anchor message on the
 * topic must be {v: 1, kind: "aer1_anchor", receipt_id, anchored_digest,
 * attested_at} with anchored_digest == the receipt's output_hash hex.
 * The server re-reads the message from the mirror node and refuses
 * anything that does not match — the anchor is the public log's word,
 * not the caller's. The anchor carries ONLY the digest.
 */
export async function submitAer1Anchor(
  input: SubmitAer1AnchorInput,
  deps: { store?: KvStore; fetchImpl?: FetchFn } = {},
): Promise<SubmitAer1AnchorResult> {
  const store = deps.store ?? getKvStore();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const receipt = await getAer1Receipt(input.receiptId, { store });
  if (!receipt) return { ok: false, code: "receipt-not-found", reason: "no such receipt" };

  const attachments = await getAer1Attachments(input.receiptId, { store });
  const topic = input.topic ?? aer1AnchorTopic();
  if (!/^0\.0\.\d+$/.test(topic)) return { ok: false, code: "anchor-mismatch", reason: `bad topic: ${topic}` };
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 0) {
    return { ok: false, code: "anchor-mismatch", reason: "bad sequence number" };
  }
  const existing = (attachments.anchors ?? []).find(
    (a) => a.proof.witness_statement.includes(`topic ${topic}`) && a.proof.witness_statement.includes(`message ${input.sequence}`),
  );
  if (existing) return { ok: true, anchor: existing, replayed: true };

  const mirrorUrl = `${mirrorBaseUrl()}/api/v1/topics/${topic}/messages/${input.sequence}`;
  const raw = await mirrorGetJson(mirrorUrl, fetchImpl);
  if (raw === null) {
    return { ok: false, code: "mirror-unreachable", reason: "mirror node did not answer", retryable: true };
  }
  const msg = parseHcsMessage(raw);
  if (!msg) return { ok: false, code: "anchor-not-found", reason: "no HCS message at that topic/sequence", retryable: true };
  let decoded: unknown;
  let decodedText: string;
  try {
    decodedText = Buffer.from(msg.message, "base64").toString("utf8");
    decoded = JSON.parse(decodedText);
  } catch {
    return { ok: false, code: "anchor-mismatch", reason: "anchor message is not JSON" };
  }
  const d = decoded as Record<string, unknown>;
  const digestHex = receipt.output_hash.replace(/^sha256:/, "");
  if (d.v !== 1 || d.kind !== AER1_ANCHOR_KIND || d.receipt_id !== receipt.id || d.anchored_digest !== digestHex) {
    return {
      ok: false,
      code: "anchor-mismatch",
      reason: "HCS message does not anchor this receipt (kind / receipt id / digest mismatch)",
    };
  }
  const anchoredAt = rfc3339FromConsensus(msg.consensus_timestamp);
  if (!anchoredAt) return { ok: false, code: "anchor-mismatch", reason: "bad consensus timestamp" };

  const anchor: Aer1Anchor = {
    type: "aer1-anchor",
    version: "1",
    receipt_id: receipt.id,
    anchored_digest: digestHex,
    anchor_type: "witness",
    anchored_at: anchoredAt,
    proof: {
      witness_url: input.statementUrl,
      witness_statement: `Hedera Consensus Service message ${msg.sequence_number} on topic ${topic} (consensus ${anchoredAt}${input.hcsTxId ? `, transaction ${input.hcsTxId}` : ""}) anchors receipt ${receipt.id}: output digest ${digestHex}. Mirror record: ${mirrorUrl}`,
    },
    record_url: input.receiptUrl,
    mirror_url: mirrorUrl,
    ...(input.hcsTxId ? { hcsTxId: input.hcsTxId } : {}),
    // The message hash (Dec 10): the anchor message carries this
    // receipt's output hash, so its digest cannot be committed inside
    // the receipt bytes — it is recorded here, alongside, and
    // reproduces cold from the linked message.
    message_sha256: sha256Digest(decodedText),
  };
  const fresh = await getAer1Attachments(input.receiptId, { store });
  const anchors = [...(fresh.anchors ?? []), anchor];
  await saveAttachments(input.receiptId, { ...fresh, anchors }, store);
  return { ok: true, anchor, replayed: false };
}

/** Build the sign message for a receipt (browser + server share it). */
export function buildReceiptSignMessageFor(
  receipt: Aer1Receipt,
  opts: { signerUsername: string; nonce: number; origin: string; nowMs?: number },
): { message: string; fields: ReceiptSignMessageFields } {
  const now = opts.nowMs ?? Date.now();
  const fields: ReceiptSignMessageFields = {
    receiptId: receipt.id,
    outputHash: receipt.output_hash,
    signerUsername: opts.signerUsername,
    nonce: opts.nonce,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + RECEIPT_SIGN_WINDOW_MS).toISOString(),
    uri: opts.origin,
  };
  return { message: buildReceiptSignMessage(fields), fields };
}

/** HashScan link for a settlement transaction. */
export function hashscanTxUrl(txId: string): string {
  return `${HASHSCAN_TX_BASE}/${encodeURIComponent(txId)}`;
}
