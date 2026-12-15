/**
 * Signed off-chain page updates — browser helpers.
 *
 * The owner signs a short update message with their OWN wallet key
 * (off-chain, free — a message signature, not a chain transaction) and
 * the server verifies it before serving the new content. The dapp never
 * sees a private key.
 *
 * Honest limitation, stated where it matters: `hedera_signMessage` is
 * unreliable in HashPack's dapp browser — the prompt sometimes never
 * appears and the request hangs. Signing here races against a 30-second
 * timeout and throws a typed error, so the builder can fall back to the
 * on-chain updatePage path instead of hanging. Sign-in uses the same
 * free message path (lib/session.tsx) — the old 1-tinybar VSLOGIN
 * self-transfer login was cut Dec 6 2026 because it charged a fee on
 * every sign-in.
 *
 * This module is client-only (uses the wallet connector + fetch). The
 * message format itself lives in lib/signed-page-update-message.ts and
 * is shared with the server.
 */

import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import {
  buildPageUpdateMessage,
  PAGE_UPDATE_WINDOW_MS,
  type PageUpdateMessageFields,
} from "./signed-page-update-message";

export { PAGE_UPDATE_WINDOW_MS };

/** Wallet never answered the sign prompt (HashPack dapp-browser hang). */
export class SignedUpdateSignTimeoutError extends Error {
  constructor() {
    super("the wallet did not answer the signature request in time");
    this.name = "SignedUpdateSignTimeoutError";
  }
}

/** The connected wallet cannot sign messages at all. */
export class SignedUpdateSignUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignedUpdateSignUnavailableError";
  }
}

/** How long to wait for the wallet's sign prompt before giving up. */
export const SIGN_MESSAGE_TIMEOUT_MS = 30_000;

/**
 * How long the wallet sign-in's FIRST wait lasts (Dec 7 2026 race fix):
 * 120s matches the real round trip on a phone (relay → deep-link opens
 * the wallet app → the human finds the approval → approves → switch back
 * → relay delivers). When this wait runs out the request itself is NOT
 * cancelled — a late approval still signs the user in (the pending-sign
 * record in lib/session.tsx); the wait just becomes a "Check again" state.
 * Signed page updates keep the shorter 30s bound above: their prompt is
 * the same primitive but a different flow, and this fix is scoped to
 * sign-in only.
 */
export const WALLET_SIGNIN_TIMEOUT_MS = 120_000;

/* ------------------------------------------------------------------ */
/* SignatureMap decoding (WalletConnect signMessage result)            */
/* ------------------------------------------------------------------ */

/**
 * Minimal protobuf decoder for the WalletConnect `signatureMap` the
 * DAppConnector returns from signMessage: a base64 blob whose entries
 * are SignaturePair messages (field 1), each carrying the signature
 * bytes in field 3 (ed25519) or field 7 (ECDSA_secp256k1).
 *
 * Hedera message signatures are 64 bytes either way; anything else is
 * not a usable page-update signature.
 */
export function decodeSignatureMap(base64: string): Uint8Array {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const pairs: Uint8Array[] = [];
  let offset = 0;
  const readVarint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (offset >= bytes.length) throw new Error("truncated signature map");
      const b = bytes[offset++];
      value |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return value;
      shift += 7;
      if (shift > 28) throw new Error("signature map varint too long");
    }
  };
  const readBytes = (): Uint8Array => {
    const len = readVarint();
    if (len < 0 || offset + len > bytes.length) throw new Error("truncated signature map");
    const slice = bytes.slice(offset, offset + len);
    offset += len;
    return slice;
  };
  while (offset < bytes.length) {
    const tag = readVarint();
    const field = tag >> 3;
    const wire = tag & 0x07;
    if (field === 1 && wire === 2) {
      const pairBytes = readBytes();
      // Parse one SignaturePair.
      let po = 0;
      const preadVarint = (): number => {
        let value = 0;
        let shift = 0;
        for (;;) {
          if (po >= pairBytes.length) throw new Error("truncated signature pair");
          const b = pairBytes[po++];
          value |= (b & 0x7f) << shift;
          if ((b & 0x80) === 0) return value;
          shift += 7;
          if (shift > 28) throw new Error("signature pair varint too long");
        }
      };
      const preadBytes = (): Uint8Array => {
        const len = preadVarint();
        if (len < 0 || po + len > pairBytes.length) throw new Error("truncated signature pair");
        const slice = pairBytes.slice(po, po + len);
        po += len;
        return slice;
      };
      let sig: Uint8Array | null = null;
      while (po < pairBytes.length) {
        const ptag = preadVarint();
        const pfield = ptag >> 3;
        const pwire = ptag & 0x07;
        if ((pfield === 3 || pfield === 7) && pwire === 2) {
          sig = preadBytes();
        } else if (pwire === 0) {
          preadVarint();
        } else if (pwire === 2) {
          preadBytes();
        } else if (pwire === 5) {
          po += 4;
        } else if (pwire === 1) {
          po += 8;
        } else {
          throw new Error("unsupported wire type in signature pair");
        }
      }
      if (sig) pairs.push(sig);
    } else if (wire === 0) {
      readVarint();
    } else if (wire === 2) {
      readBytes();
    } else if (wire === 5) {
      offset += 4;
    } else if (wire === 1) {
      offset += 8;
    } else {
      throw new Error("unsupported wire type in signature map");
    }
  }
  const first = pairs.find((p) => p.length === 64);
  if (!first) throw new Error("no 64-byte signature in signature map");
  return first;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ------------------------------------------------------------------ */
/* Signing                                                               */
/* ------------------------------------------------------------------ */

export interface SignPageUpdateArgs {
  connector: DAppConnector;
  /** Owner account id, e.g. "0.0.12345". */
  signerAccountId: string;
  fields: PageUpdateMessageFields;
  timeoutMs?: number;
}

/**
 * Build the update message and ask the wallet to sign it. Returns the
 * exact message text + the hex signature. Throws
 * SignedUpdateSignUnavailableError when the wallet has no signMessage
 * support, SignedUpdateSignTimeoutError when the prompt never answers
 * (HashPack dapp browser), and the wallet's own error when the user
 * rejects.
 */
export async function signPageUpdateMessage(args: SignPageUpdateArgs): Promise<{
  message: string;
  signatureHex: string;
}> {
  const { connector, signerAccountId } = args;
  const message = buildPageUpdateMessage(args.fields);
  const timeoutMs = args.timeoutMs ?? SIGN_MESSAGE_TIMEOUT_MS;
  if (typeof connector.signMessage !== "function") {
    throw new SignedUpdateSignUnavailableError("this wallet cannot sign messages");
  }
  const signer = `hedera:mainnet:${signerAccountId}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      connector.signMessage({ signerAccountId: signer, message }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SignedUpdateSignTimeoutError()), timeoutMs);
      }),
    ]);
    // SignMessageResult is a JsonRpcResult: the map lives under
    // `.result.signatureMap`. Read the flat shape too — some connectors
    // return it unwrapped at runtime despite the type.
    const raw = result as unknown as {
      result?: { signatureMap?: unknown };
      signatureMap?: unknown;
    } | null;
    const map = raw?.result?.signatureMap ?? raw?.signatureMap;
    if (typeof map !== "string" || !map) {
      throw new SignedUpdateSignUnavailableError("the wallet returned no signature");
    }
    return { message, signatureHex: bytesToHex(decodeSignatureMap(map)) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Ask the connected wallet to sign an arbitrary human-readable message
 * (free, off-chain — no transaction, no fee). Same timeout/typed-error
 * discipline as signPageUpdateMessage; used by the seller refund
 * promise flow, where the exact message is built by
 * lib/refund-promise.ts and verified server-side at 402 time.
 */
export async function signWalletMessage(args: {
  connector: DAppConnector;
  signerAccountId: string;
  message: string;
  timeoutMs?: number;
}): Promise<string> {
  const { connector, signerAccountId, message } = args;
  const timeoutMs = args.timeoutMs ?? SIGN_MESSAGE_TIMEOUT_MS;
  if (typeof connector.signMessage !== "function") {
    throw new SignedUpdateSignUnavailableError("this wallet cannot sign messages");
  }
  const signer = `hedera:mainnet:${signerAccountId}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      connector.signMessage({ signerAccountId: signer, message }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SignedUpdateSignTimeoutError()), timeoutMs);
      }),
    ]);
    const raw = result as unknown as {
      result?: { signatureMap?: unknown };
      signatureMap?: unknown;
    } | null;
    const map = raw?.result?.signatureMap ?? raw?.signatureMap;
    if (typeof map !== "string" || !map) {
      throw new SignedUpdateSignUnavailableError("the wallet returned no signature");
    }
    return bytesToHex(decodeSignatureMap(map));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* API calls                                                             */
/* ------------------------------------------------------------------ */

export interface SignedUpdateSummary {
  found: boolean;
  username?: string;
  cid?: string;
  baseCid?: string;
  nonce?: number;
  updatedAtMs?: number;
  nextNonce: number;
  source?: "signed";
  /** Owner account id (0.0.x) whose key verified the signature. */
  signerAccountId?: string;
  /** Lowercase hex signature, no 0x prefix. */
  signature?: string;
  /** Exact message text that was signed. */
  message?: string;
  expiresAtMs?: number;
}

export async function fetchSignedPageUpdate(username: string): Promise<SignedUpdateSummary> {
  const res = await fetch(
    `/api/pages/${encodeURIComponent(username.toLowerCase())}/signed-update`,
    { headers: { accept: "application/json" } },
  );
  const body = (await res.json().catch(() => null)) as SignedUpdateSummary | null;
  if (!res.ok || !body) {
    return { found: false, nextNonce: 1 };
  }
  return { ...body, found: true };
}

export interface SubmitSignedPageUpdateBody {
  username: string;
  cid: string;
  baseCid: string;
  nonce: number;
  issuedAt: string;
  expiresAt: string;
  uri: string;
  message: string;
  signature: string;
}

export interface SubmitSignedPageUpdateResponse {
  ok: boolean;
  replayed?: boolean;
  cid?: string;
  nonce?: number;
  nextNonce?: number;
  error?: string;
  code?: string;
}

export async function submitSignedPageUpdate(
  body: SubmitSignedPageUpdateBody,
): Promise<SubmitSignedPageUpdateResponse> {
  const res = await fetch(
    `/api/pages/${encodeURIComponent(body.username.toLowerCase())}/signed-update`,
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    },
  );
  const data = (await res.json().catch(() => null)) as
    | (SubmitSignedPageUpdateResponse & { error?: string; code?: string })
    | null;
  if (!res.ok) {
    return {
      ok: false,
      error: data?.error ?? `page update failed (${res.status})`,
      code: data?.code,
    };
  }
  return { ok: true, ...(data ?? {}) };
}

/**
 * The CID readers should serve, plus the signed update it came from
 * (for the visitor-facing mark): the signed CID when a stored signed
 * update exists AND its base CID still equals the on-chain CID,
 * otherwise the on-chain CID with no record. Any fetch failure falls
 * OPEN to the on-chain CID — a signed update is an optimisation,
 * never a load blocker.
 */
export async function getEffectivePage(
  username: string,
  onChainCid: string,
): Promise<{ cid: string; signedUpdate: SignedUpdateSummary | null }> {
  try {
    const summary = await fetchSignedPageUpdate(username);
    if (summary.found && summary.cid && summary.baseCid === onChainCid) {
      return { cid: summary.cid, signedUpdate: summary };
    }
  } catch {
    // Fall through to the on-chain CID.
  }
  return { cid: onChainCid, signedUpdate: null };
}

/**
 * The CID readers should serve: the signed CID when a stored signed
 * update exists AND its base CID still equals the on-chain CID,
 * otherwise the on-chain CID. Any fetch failure falls OPEN to the
 * on-chain CID — a signed update is an optimisation, never a load
 * blocker.
 */
export async function getEffectivePageCid(
  username: string,
  onChainCid: string,
): Promise<string> {
  const { cid } = await getEffectivePage(username, onChainCid);
  return cid;
}
