/**
 * Signed off-chain page updates — server verification + storage.
 *
 * A published blockpage update used to cost the owner gas (~0.12 HBAR for
 * an on-chain updatePage call). The signed path is free: the owner signs
 * a short message with their OWN wallet key — off-chain, no transaction —
 * and this module verifies the signature against the page owner's
 * registered key before the new content is served. The dapp never sees a
 * private key; it only ever verifies a signature.
 *
 * Trust model (read the trade-off before reusing this):
 * - The on-chain Registry record stays the source of truth for IDENTITY
 *   (who owns the name) and the fallback content pointer. A signed
 *   update only ever overrides the CONTENT pointer, and only while its
 *   base CID still equals the on-chain CID — a later on-chain updatePage
 *   silently retires any signed update built on the old pointer.
 * - The update itself carries NO on-chain receipt. A reader can verify
 *   the signature (the record keeps the message + signature), but there
 *   is no transaction proving the update happened at a given time. That
 *   is the honest cost of zero gas — see the module doc on the message
 *   format for what IS bound (username, CID, base CID, nonce, expiry,
 *   origin).
 * - Only the page owner can update: the signature must verify against
 *   the key the mirror node reports for the Registry owner's account.
 *   Replay is blocked twice: a strictly increasing per-username nonce
 *   (claimed atomically) and a 15-minute signature freshness window.
 * - Fail closed everywhere: mirror unreachable, owner unconfirmable,
 *   unsupported key type, bad signature, stale base CID, unverifiable
 *   content — all reject, nothing is stored on any of those paths.
 * - No server spend anywhere in this path: no chain calls, no fees.
 */

import { createHash } from "crypto";
import { getKvStore, type KvStore } from "./store";
import {
  fetchHederaAccountKey,
  requireAppOrigin,
  verifyHederaMessageSignature,
} from "./townhall/auth";
import { lookupBlockpage } from "./mcp-tools";
import { fetchPageJson, validatePageJson } from "./publish.js";
import { validateWantNext } from "../trade";
import {
  buildPageUpdateMessage,
  parsePageUpdateMessage,
  validatePageUpdateMessage,
  PAGE_UPDATE_WINDOW_MS,
  type PageUpdateMessageFields,
} from "../signed-page-update-message";
import {
  appendSignedHistoryVersion,
  summarizePageChange,
} from "./page-history";
import { longZeroToAccountId } from "../session-message";

/** How long a stored signed update lives (superseded by newer nonces). */
export const SIGNED_PAGE_UPDATE_TTL_MS = 365 * 24 * 3600_000;
/** Nonce claims outlive the signature window so a retry can't double-claim. */
const NONCE_CLAIM_TTL_MS = PAGE_UPDATE_WINDOW_MS + 5 * 60_000;
/** Gateway fetch budget for verifying the new CID's content. */
const CONTENT_FETCH_TIMEOUT_MS = 15_000;
/** Gateways tried in order (Pinata first: fresh CIDs land there first). */
const CONTENT_GATEWAYS = ["gateway.pinata.cloud", "ipfs.io"];

export interface SignedPageUpdateRecord {
  username: string;
  /** New page content CID. */
  cid: string;
  /** On-chain CID this update builds on. */
  baseCid: string;
  nonce: number;
  expiresAtMs: number;
  /** Lowercase hex signature, no 0x prefix. */
  signature: string;
  /** Owner account id (0.0.x) whose key verified the signature. */
  signerAccountId: string;
  /** Exact message text that was signed. */
  message: string;
  updatedAtMs: number;
  source: "signed";
}

/** KV key holding the latest accepted signed update for a username. */
export function signedPageUpdateKey(username: string): string {
  return `signed-page-update:${username.toLowerCase()}`;
}

/** KV key claiming one (username, nonce) pair. */
export function signedPageUpdateNonceClaimKey(username: string, nonce: number): string {
  return `signed-page-update:nonce:${username.toLowerCase()}:${nonce}`;
}

function sigFingerprint(signature: string): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

function isRecord(value: unknown): value is SignedPageUpdateRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<SignedPageUpdateRecord>;
  return (
    typeof r.username === "string" &&
    /^[a-z0-9_-]{3,32}$/.test(r.username) &&
    typeof r.cid === "string" &&
    /^[A-Za-z0-9]{1,128}$/.test(r.cid) &&
    typeof r.baseCid === "string" &&
    /^[A-Za-z0-9]{1,128}$/.test(r.baseCid) &&
    Number.isSafeInteger(r.nonce) &&
    (r.nonce as number) >= 1 &&
    Number.isSafeInteger(r.expiresAtMs) &&
    typeof r.signature === "string" &&
    /^[0-9a-f]{128}$/.test(r.signature) &&
    typeof r.signerAccountId === "string" &&
    /^0\.0\.\d+$/.test(r.signerAccountId) &&
    typeof r.message === "string" &&
    Number.isSafeInteger(r.updatedAtMs) &&
    r.source === "signed"
  );
}

/** Minimal owner lookup shape the submit path needs (lookupBlockpage fits it). */
export interface SignedPageUpdateOwnerLookup {
  found: boolean;
  owner_account?: string | null;
  owner_evm?: string | null;
  ipfs_hash?: string | null;
}

export interface SignedPageUpdateDeps {
  store?: KvStore;
  nowMs?: () => number;
  /** Origin updates must be addressed to. Defaults to requireAppOrigin(). */
  origin?: () => string | null;
  /** Owner lookup (defaults to the on-chain Registry read). */
  lookupPage?: (username: string) => Promise<SignedPageUpdateOwnerLookup>;
  /** Mirror-node account-key lookup. */
  fetchAccountKey?: (accountId: string) => Promise<{ keyHex: string; keyType: string } | null>;
  /**
   * Fetch + validate the new CID's page content. Defaults to a bounded
   * multi-gateway fetch (Pinata, then ipfs.io) with schema + username
   * validation. Return null when the content cannot be verified.
   */
  fetchPageContent?: (cid: string, username: string) => Promise<unknown | null>;
}

function defaultDeps(deps: SignedPageUpdateDeps): Required<
  Pick<SignedPageUpdateDeps, "store" | "nowMs" | "origin" | "lookupPage" | "fetchAccountKey" | "fetchPageContent">
> {
  return {
    store: deps.store ?? getKvStore(),
    nowMs: deps.nowMs ?? (() => Date.now()),
    origin: deps.origin ?? requireAppOrigin,
    lookupPage: deps.lookupPage ?? lookupBlockpage,
    fetchAccountKey: deps.fetchAccountKey ?? fetchHederaAccountKey,
    fetchPageContent: deps.fetchPageContent ?? defaultFetchPageContent,
  };
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("content fetch timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Default content check: fetch the CID from a gateway and validate it as
 * a page document for this username. A CID that doesn't resolve, isn't
 * JSON, fails the schema, or names another username is unverifiable —
 * the update is rejected rather than pointing a live page at garbage.
 */
export async function defaultFetchPageContent(cid: string, username: string): Promise<unknown | null> {
  for (const gateway of CONTENT_GATEWAYS) {
    try {
      const page = await withTimeout(fetchPageJson(cid, gateway), CONTENT_FETCH_TIMEOUT_MS);
      const valid = validatePageJson(page);
      if (valid.username.trim().toLowerCase() !== username.toLowerCase()) return null;
      return valid;
    } catch {
      // Try the next gateway; all failing means unverifiable.
      continue;
    }
  }
  return null;
}

/**
 * Read the latest accepted signed update for a username, or null when
 * there is none (or the stored record is corrupt — never serve a bad
 * record). A store failure also reads as null: the on-chain CID is
 * always the safe fallback.
 */
export async function getSignedPageUpdate(
  username: string,
  deps: SignedPageUpdateDeps = {},
): Promise<SignedPageUpdateRecord | null> {
  const d = defaultDeps(deps);
  let raw: string | null;
  try {
    raw = await d.store.get(signedPageUpdateKey(username));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.username !== username.trim().toLowerCase()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Next nonce for a username (last applied + 1, starting at 1). */
export async function getNextPageUpdateNonce(
  username: string,
  deps: SignedPageUpdateDeps = {},
): Promise<number> {
  const record = await getSignedPageUpdate(username, deps);
  return (record?.nonce ?? 0) + 1;
}

export interface EffectivePage {
  /** The CID readers should serve. */
  cid: string;
  /**
   * The signed update the served CID came from, or null when the
   * on-chain CID is served. Set only while the record's base CID still
   * equals the on-chain CID — a stale record never counts as signed.
   */
  signedUpdate: SignedPageUpdateRecord | null;
}

/**
 * The CID readers should serve for a username, plus the signed record
 * it came from (for the visitor-facing mark): the signed CID when a
 * stored signed update exists AND its base CID still equals the
 * on-chain CID, otherwise the on-chain CID with no record. The
 * base-CID check is what retires a signed update after a later
 * on-chain updatePage — no timestamps, no race.
 */
export async function resolveEffectivePage(
  username: string,
  onChainCid: string,
  deps: SignedPageUpdateDeps = {},
): Promise<EffectivePage> {
  const record = await getSignedPageUpdate(username, deps);
  if (record && record.baseCid === onChainCid) return { cid: record.cid, signedUpdate: record };
  return { cid: onChainCid, signedUpdate: null };
}

/**
 * The CID readers should serve for a username: the signed CID when a
 * stored signed update exists AND its base CID still equals the on-chain
 * CID, otherwise the on-chain CID. The base-CID check is what retires a
 * signed update after a later on-chain updatePage — no timestamps, no
 * race.
 */
export async function resolveEffectivePageCid(
  username: string,
  onChainCid: string,
  deps: SignedPageUpdateDeps = {},
): Promise<string> {
  const { cid } = await resolveEffectivePage(username, onChainCid, deps);
  return cid;
}

export interface SubmitSignedPageUpdateInput {
  username: string;
  cid: string;
  baseCid: string;
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  /** Exact message text the wallet signed. */
  message: string;
  /** Hex signature (0x prefix tolerated). */
  signature: string;
}

export type SubmitSignedPageUpdateResult =
  | { ok: true; record: SignedPageUpdateRecord; replayed: boolean }
  | { ok: false; error: string; code: string; status: number };

/**
 * Verify + store a signed page update. Steps, in order — each fails
 * closed, nothing is stored on any failure path:
 * 1. Rebuild the canonical message from the fields; the submitted text
 *    must match it exactly (the signature covers exactly these fields).
 * 2. Semantic message validation (app, origin, freshness window).
 * 3. On-chain owner lookup: the page must exist and its owner account
 *    must be confirmable.
 * 4. Base CID must equal the current on-chain CID.
 * 5. The signature must verify against the mirror-node key for the
 *    owner's account (Ed25519 or ECDSA secp256k1).
 * 6. Nonce must be strictly greater than the last applied nonce
 *    (claimed atomically; the identical signature re-presented is an
 *    idempotent replay, not an error).
 * 7. The new CID's content must fetch + validate as a page document
 *    for this username.
 */
export async function submitSignedPageUpdate(
  input: SubmitSignedPageUpdateInput,
  deps: SignedPageUpdateDeps = {},
): Promise<SubmitSignedPageUpdateResult> {
  const d = defaultDeps(deps);
  const nowMs = d.nowMs();
  const username = (input.username ?? "").trim().toLowerCase();

  // 1. The submitted text must be exactly the canonical message for
  // these fields — no ambiguity about what was signed.
  const fields: PageUpdateMessageFields = {
    username,
    cid: (input.cid ?? "").trim(),
    baseCid: (input.baseCid ?? "").trim(),
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    uri: input.uri,
  };
  let rebuilt: string;
  try {
    rebuilt = buildPageUpdateMessage(fields);
  } catch {
    return { ok: false, error: "malformed page update", code: "bad-message", status: 400 };
  }
  if (typeof input.message !== "string" || input.message !== rebuilt) {
    return {
      ok: false,
      error: "signed message does not match the update — rebuild it and sign again",
      code: "bad-message",
      status: 400,
    };
  }

  // 2. Semantic validation (shape, app, origin, 15-minute freshness).
  let origin: string | null;
  try {
    origin = d.origin();
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "origin configuration error",
      code: "bad-message",
      status: 500,
    };
  }
  const parsed = parsePageUpdateMessage(input.message);
  if (!parsed) {
    return { ok: false, error: "unrecognized page-update message format", code: "bad-message", status: 400 };
  }
  const v = validatePageUpdateMessage(input.message, { nowMs, expectedOrigin: origin });
  if (!v.ok) {
    return { ok: false, error: v.reason ?? "invalid page-update message", code: "bad-message", status: 400 };
  }

  const signature = (input.signature ?? "").trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signature)) {
    return { ok: false, error: "malformed signature", code: "bad-signature", status: 400 };
  }

  // 3. On-chain owner lookup. A failed lookup is "cannot confirm" (503),
  // never "not the owner" — the two must not be confused.
  let page: SignedPageUpdateOwnerLookup;
  try {
    page = await d.lookupPage(username);
  } catch {
    return {
      ok: false,
      error: "could not confirm the page owner — try again in a moment",
      code: "mirror-unavailable",
      status: 503,
    };
  }
  if (!page.found) {
    return { ok: false, error: "page is not registered on-chain", code: "owner-unknown", status: 404 };
  }
  const ownerAccount =
    page.owner_account ?? (page.owner_evm ? longZeroToAccountId(page.owner_evm) : null);
  if (!ownerAccount || !/^0\.0\.\d+$/.test(ownerAccount)) {
    return {
      ok: false,
      error: "could not confirm the page owner — try again in a moment",
      code: "mirror-unavailable",
      status: 503,
    };
  }
  const onChainCid = typeof page.ipfs_hash === "string" ? page.ipfs_hash : "";

  // 4. The update must build on the current on-chain pointer.
  if (!onChainCid || fields.baseCid !== onChainCid) {
    return {
      ok: false,
      error: "the page changed on-chain since this update was prepared — rebuild it and sign again",
      code: "stale-base",
      status: 409,
    };
  }

  // 5. The signature must verify against the owner's mirror-node key.
  let key: { keyHex: string; keyType: string } | null;
  try {
    key = await d.fetchAccountKey(ownerAccount);
  } catch {
    return {
      ok: false,
      error: "could not load the page owner's public key — try again in a moment",
      code: "mirror-unavailable",
      status: 503,
    };
  }
  if (!key) {
    return {
      ok: false,
      error: "could not load the page owner's public key — try again in a moment",
      code: "mirror-unavailable",
      status: 503,
    };
  }
  const keyType = (key.keyType ?? "").toUpperCase();
  if (keyType !== "ED25519" && keyType !== "ECDSA_SECP256K1" && keyType !== "ECDSA") {
    return {
      ok: false,
      error: `this wallet's key type (${key.keyType}) cannot sign page updates — use an Ed25519 or ECDSA wallet`,
      code: "unsupported-key",
      status: 422,
    };
  }
  const valid = verifyHederaMessageSignature({
    message: input.message,
    signatureHex: signature,
    keyHex: key.keyHex,
    keyType: key.keyType,
  });
  if (!valid) {
    return {
      ok: false,
      error: "signature does not match the page owner's wallet",
      code: "bad-signature",
      status: 401,
    };
  }

  // 6. Nonce monotonicity + atomic claim. The identical signature
  // re-presented is an idempotent replay (client retry after a dropped
  // response); any other use of the nonce is a conflict.
  let existing: SignedPageUpdateRecord | null;
  try {
    existing = await getSignedPageUpdate(username, deps);
  } catch {
    return {
      ok: false,
      error: "update store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (existing && fields.nonce < existing.nonce) {
    return {
      ok: false,
      error: "this update was already superseded — fetch a fresh update and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  if (existing && fields.nonce === existing.nonce) {
    if (existing.signature === signature && existing.cid === fields.cid) {
      return { ok: true, record: existing, replayed: true };
    }
    return {
      ok: false,
      error: "this update nonce was already used — fetch a fresh update and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }
  const claimKey = signedPageUpdateNonceClaimKey(username, fields.nonce);
  let claimed: boolean;
  try {
    claimed = await d.store.setNx(claimKey, sigFingerprint(signature), NONCE_CLAIM_TTL_MS);
  } catch {
    return {
      ok: false,
      error: "update store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }
  if (!claimed) {
    return {
      ok: false,
      error: "this update nonce was already used — fetch a fresh update and sign again",
      code: "nonce-reused",
      status: 409,
    };
  }

  // 7. The new CID must resolve to a real page document for this
  // username — never point a live page at an unverifiable CID.
  let content: unknown;
  try {
    content = await d.fetchPageContent(fields.cid, username);
  } catch {
    content = null;
  }
  if (!content) {
    return {
      ok: false,
      error: "the new page content could not be verified — check the page and sign again",
      code: "content-unverified",
      status: 422,
    };
  }

  // 7b. The "What I want next" field, when present, must hold exactly
  // its four parts and a live date (Boardy, Dec 7 2026; D4: 30-day
  // ceiling). This is the WRITE gate — the read path stays lenient so a
  // field that later goes stale reads as stale, never as missing. At
  // most one field per page: a second one is a builder bug, not a
  // second offer.
  const blocks = (content as { blocks?: unknown })?.blocks;
  if (Array.isArray(blocks)) {
    const fields = blocks.filter(
      (b): b is Record<string, unknown> =>
        !!b && typeof b === "object" && (b as Record<string, unknown>).type === "want-next",
    );
    if (fields.length > 1) {
      return {
        ok: false,
        error: "a page holds one 'What I want next' field — remove the extra one and sign again",
        code: "want-next-duplicate",
        status: 422,
      };
    }
    if (fields.length === 1) {
      // The block carries its "type" key; the field itself is exactly
      // the four parts — strip the type before the strict check.
      const { type: _type, ...four } = fields[0];
      const checked = validateWantNext(four, nowMs);
      if (!checked.ok) {
        return {
          ok: false,
          error: `your 'What I want next' field needs fixing: ${checked.error}`,
          code: "want-next-invalid",
          status: 422,
        };
      }
    }
  }

  const record: SignedPageUpdateRecord = {
    username,
    cid: fields.cid,
    baseCid: fields.baseCid,
    nonce: fields.nonce,
    expiresAtMs: Date.parse(fields.expiresAt),
    signature,
    signerAccountId: ownerAccount,
    message: input.message,
    updatedAtMs: nowMs,
    source: "signed",
  };
  try {
    await d.store.set(signedPageUpdateKey(username), JSON.stringify(record), SIGNED_PAGE_UPDATE_TTL_MS);
  } catch {
    return {
      ok: false,
      error: "update store unavailable — try again in a moment",
      code: "store-unavailable",
      status: 503,
    };
  }

  // History (best-effort — never fails the update): record this version
  // in the page's history list. A replay returns early above, so a
  // replayed submit never appends twice. The base-doc fetch is bounded
  // (10 s) and a failure falls back to the honest "Page updated".
  // Finalize-produced updates flow through this same submit, so they
  // are captured here too — no change to the finalize return shape.
  try {
    let baseDoc: unknown = null;
    try {
      baseDoc = await withTimeout(d.fetchPageContent(fields.baseCid, username), 10_000);
    } catch {
      baseDoc = null;
    }
    const summary = summarizePageChange(baseDoc, content);
    await appendSignedHistoryVersion(d.store, username, {
      kind: "signed",
      nonce: fields.nonce,
      cid: fields.cid,
      baseCid: fields.baseCid,
      signerAccountId: ownerAccount,
      receivedAtMs: nowMs,
      issuedAt: fields.issuedAt,
      message: input.message,
      signature,
      summary,
    });
  } catch {
    // History is the receipt book, not the contract: a missed row must
    // never fail the page update it records.
  }
  return { ok: true, record, replayed: false };
}
