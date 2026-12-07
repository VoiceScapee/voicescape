/**
 * account-passkeys — WebAuthn passkeys: the permanent daily login
 * (Variant B, Dec 7 2026).
 *
 * The passkey is the daily credential: one tap (face/fingerprint),
 * nothing to type, origin-bound, phishing-resistant (W3C WebAuthn
 * Level 3, Recommendation Aug 25, 2026; NIST SP 800-63B-4 calls synced
 * passkeys phishing-resistant). The account code enrolls the passkey
 * (bootstrap) and stays as the recovery path alongside recovery codes.
 *
 * No-keys, stated exactly: the private key never leaves the user's
 * authenticator. The server stores ONLY the public key + credential ID
 * + signature counter. A public key is not a key the server can use —
 * it cannot sign a Hedera transaction, a page update, or anything else.
 * Passkeys are @simplewebauthn/server (v14) on the server and
 * @simplewebauthn/browser on the client — the de-facto open-source
 * WebAuthn libraries, one new dependency pair, zero chain, zero custody.
 *
 * Ceremony shape (username-first, matching the handle-first login):
 * register options → browser startRegistration → register verify;
 * authenticate options → browser startAuthentication → authenticate
 * verify. Challenges live in KV for 5 minutes, single-use (deleted on
 * verify, success or failure). Attestation type is "none" (consumer
 * app, no attestation requirement — §4.1). RP ID is the registerable
 * domain (voicescape.app in production; localhost in dev).
 */
import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import { getKvStore, type KvStore } from "./store";
import { USER_SIGNIN_CODE_IDLE_TTL_MS } from "./user-signin-codes";

/** KV key holding a handle's registered passkey credentials (JSON array). */
const KEY_PASSKEYS = "acct:passkeys:";
/** KV key holding a handle's in-flight ceremony challenge. */
const KEY_CHALLENGE = "acct:passkey-challenge:";
/** KV key holding a handle's passkey-session generation. */
const KEY_PASSKEY_SESSION_VERSION = "acct:passkey-sessver:";
/** Challenges live 5 minutes, single-use. */
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Passkey sessions live 90 days sliding (§15 — a passkey is a
 * phishing-resistant credential, not a bearer secret, so no absolute cap). */
export const PASSKEY_SESSION_TTL_MS = 90 * 24 * 3_600_000;
/** Registration/authentication ceremony timeout offered to the browser. */
const CEREMONY_TIMEOUT_MS = 60_000;

export interface PasskeyCredentialRecord {
  /** base64url credential ID. Safe to log. */
  credentialId: string;
  /** COSE public key, base64url. Public by design — never a private key. */
  publicKey: string;
  /** Signature counter at last successful authentication. */
  counter: number;
  transports?: string[];
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
  /** Human label ("This device" by default). */
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface PasskeyRpConfig {
  rpName: string;
  rpID: string;
  origin: string;
}

/** Resolve the relying-party config from the environment (tests override). */
export function relyingPartyConfig(overrides: Partial<PasskeyRpConfig> = {}): PasskeyRpConfig {
  const rawOrigin = (process.env.APP_ORIGIN ?? process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  let rpID = "localhost";
  let origin = "http://localhost:3000";
  if (rawOrigin) {
    try {
      const url = new URL(rawOrigin);
      rpID = url.hostname;
      origin = url.origin;
    } catch {
      rpID = rawOrigin;
      origin = rawOrigin;
    }
  }
  return {
    rpName: overrides.rpName ?? "Voicescape",
    rpID: overrides.rpID ?? rpID,
    origin: overrides.origin ?? origin,
  };
}

function passkeysKey(username: string): string {
  return `${KEY_PASSKEYS}${username.toLowerCase()}`;
}

function challengeKey(username: string, type: "registration" | "authentication"): string {
  return `${KEY_CHALLENGE}${username.toLowerCase()}:${type}`;
}

function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(s, "base64url"));
}

async function readCredentials(
  username: string,
  store: KvStore,
): Promise<PasskeyCredentialRecord[]> {
  let raw: string | null;
  try {
    raw = await store.get(passkeysKey(username));
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is PasskeyCredentialRecord =>
        !!c &&
        typeof (c as PasskeyCredentialRecord).credentialId === "string" &&
        typeof (c as PasskeyCredentialRecord).publicKey === "string",
    );
  } catch {
    return [];
  }
}

async function writeCredentials(
  username: string,
  creds: PasskeyCredentialRecord[],
  store: KvStore,
): Promise<void> {
  await store.set(passkeysKey(username), JSON.stringify(creds), USER_SIGNIN_CODE_IDLE_TTL_MS);
}

/** Store (or replace) one credential for a handle. Used by registration verify. */
export async function putPasskeyCredential(
  usernameInput: string,
  credential: PasskeyCredentialRecord,
  store: KvStore = getKvStore(),
): Promise<void> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    throw new Error("account-passkeys: bad username");
  }
  const existing = await readCredentials(username, store);
  const next = [
    ...existing.filter((c) => c.credentialId !== credential.credentialId),
    credential,
  ];
  await writeCredentials(username, next, store);
}

/** All registered passkey credentials for a handle (public metadata only). */
export async function listPasskeyCredentials(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<PasskeyCredentialRecord[]> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return [];
  return readCredentials(username, store);
}

/** How many passkeys a handle has registered. */
export async function passkeyCount(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  return (await listPasskeyCredentials(usernameInput, store)).length;
}

/** One credential by ID, or null. */
export async function getPasskeyCredential(
  usernameInput: string,
  credentialId: string,
  store: KvStore = getKvStore(),
): Promise<PasskeyCredentialRecord | null> {
  const creds = await listPasskeyCredentials(usernameInput, store);
  return creds.find((c) => c.credentialId === credentialId) ?? null;
}

/**
 * Remove one credential. Returns false when the handle had no such
 * credential. Removing the last passkey leaves the code as the daily
 * credential — the account is never left credential-less by this call
 * alone (the code + recovery codes remain).
 */
export async function removePasskeyCredential(
  usernameInput: string,
  credentialId: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return false;
  const creds = await readCredentials(username, store);
  const next = creds.filter((c) => c.credentialId !== credentialId);
  if (next.length === creds.length) return false;
  await writeCredentials(username, next, store);
  return true;
}

/* ------------------------------------------------------------------ */
/* Passkey-session revocation generation                               */
/* ------------------------------------------------------------------ */

/** KV key holding a handle's passkey-session generation. */
export function passkeySessionVersionKey(username: string): string {
  return `${KEY_PASSKEY_SESSION_VERSION}${username.toLowerCase()}`;
}

/** Read the handle's passkey-session generation (missing = 0, -1 = store down). */
export async function getPasskeySessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  let raw: string | null;
  try {
    raw = await store.get(passkeySessionVersionKey(username));
  } catch {
    return -1;
  }
  if (raw == null) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
}

/** Sign out of the passkey session: bump its generation. Returns the new generation. */
export async function bumpPasskeySessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  return store.incr(passkeySessionVersionKey(username), USER_SIGNIN_CODE_IDLE_TTL_MS);
}

/* ------------------------------------------------------------------ */
/* Registration ceremony                                               */
/* ------------------------------------------------------------------ */

export type RegistrationOptionsResult =
  | { ok: true; options: PublicKeyCredentialCreationOptionsJSON }
  | { ok: false; error: string };

/**
 * Start passkey enrollment: returns the creation options for the
 * browser's startRegistration(). The challenge is stored for 5 minutes
 * (single-use — the verify step deletes it). The caller must already
 * hold a code or wallet session for the handle (enrollment adds a
 * credential; it never replaces the root).
 */
export async function generatePasskeyRegistrationOptions(
  usernameInput: string,
  opts: { rp?: Partial<PasskeyRpConfig>; store?: KvStore } = {},
): Promise<RegistrationOptionsResult> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { ok: false, error: "invalid username" };
  }
  const store = opts.store ?? getKvStore();
  const rp = relyingPartyConfig(opts.rp);
  const existing = await readCredentials(username, store);
  let options: PublicKeyCredentialCreationOptionsJSON;
  try {
    options = await generateRegistrationOptions({
      rpName: rp.rpName,
      rpID: rp.rpID,
      userName: username,
      userDisplayName: username,
      userID: new TextEncoder().encode(username),
      attestationType: "none",
      excludeCredentials: existing.map((c) => ({
        id: c.credentialId,
        transports: c.transports as never,
      })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      timeout: CEREMONY_TIMEOUT_MS,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "could not start passkey enrollment" };
  }
  try {
    await store.set(
      challengeKey(username, "registration"),
      JSON.stringify({ challenge: options.challenge, createdAt: Date.now() }),
      PASSKEY_CHALLENGE_TTL_MS,
    );
  } catch {
    return { ok: false, error: "passkey store unavailable — try again in a moment" };
  }
  return { ok: true, options };
}

export type RegistrationVerifyResult =
  | { ok: true; credentialId: string; label: string; passkeyCount: number }
  | { ok: false; error: string };

/**
 * Finish passkey enrollment: verify the attestation response against
 * the stored challenge, then store the public key + credential ID.
 * The challenge is deleted whether verification succeeds or fails
 * (single-use). Attestation "none" — the server does not demand an
 * attestation statement (consumer app, §4.1).
 */
export async function verifyPasskeyRegistration(
  usernameInput: string,
  response: RegistrationResponseJSON,
  opts: { rp?: Partial<PasskeyRpConfig>; label?: string; store?: KvStore } = {},
): Promise<RegistrationVerifyResult> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { ok: false, error: "invalid username" };
  }
  const store = opts.store ?? getKvStore();
  const rp = relyingPartyConfig(opts.rp);
  let stored: { challenge?: unknown } | null = null;
  try {
    const raw = await store.get(challengeKey(username, "registration"));
    stored = raw ? (JSON.parse(raw) as { challenge?: unknown }) : null;
  } catch {
    stored = null;
  }
  // Single-use: the challenge dies on first presentation, success or not.
  await store.del(challengeKey(username, "registration")).catch(() => {});
  if (!stored || typeof stored.challenge !== "string") {
    return { ok: false, error: "passkey enrollment expired — start again" };
  }
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "passkey enrollment could not be verified" };
  }
  if (!verified.verified || !verified.registrationInfo) {
    return { ok: false, error: "passkey enrollment could not be verified" };
  }
  const info = verified.registrationInfo;
  const credential: PasskeyCredentialRecord = {
    credentialId: info.credential.id,
    publicKey: b64urlEncode(info.credential.publicKey),
    counter: info.credential.counter,
    transports: info.credential.transports,
    deviceType: info.credentialDeviceType,
    backedUp: info.credentialBackedUp,
    label: (opts.label ?? "").trim().slice(0, 40) || "This device",
    createdAt: Date.now(),
    lastUsedAt: null,
  };
  try {
    await putPasskeyCredential(username, credential, store);
  } catch {
    return { ok: false, error: "passkey store unavailable — try again in a moment" };
  }
  const next = await readCredentials(username, store);
  return { ok: true, credentialId: credential.credentialId, label: credential.label, passkeyCount: next.length };
}

/* ------------------------------------------------------------------ */
/* Authentication ceremony                                             */
/* ------------------------------------------------------------------ */

export type AuthenticationOptionsResult =
  | { ok: true; options: PublicKeyCredentialRequestOptionsJSON }
  | { ok: false; error: string };

/** Start passkey sign-in: returns the request options for the browser. */
export async function generatePasskeyAuthenticationOptions(
  usernameInput: string,
  opts: { rp?: Partial<PasskeyRpConfig>; store?: KvStore } = {},
): Promise<AuthenticationOptionsResult> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { ok: false, error: "invalid username" };
  }
  const store = opts.store ?? getKvStore();
  const rp = relyingPartyConfig(opts.rp);
  const existing = await readCredentials(username, store);
  if (existing.length === 0) {
    return { ok: false, error: "no passkey is registered for this handle — sign in with your code first" };
  }
  let options: PublicKeyCredentialRequestOptionsJSON;
  try {
    options = await generateAuthenticationOptions({
      rpID: rp.rpID,
      allowCredentials: existing.map((c) => ({
        id: c.credentialId,
        transports: c.transports as never,
      })),
      userVerification: "preferred",
      timeout: CEREMONY_TIMEOUT_MS,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "could not start passkey sign-in" };
  }
  try {
    await store.set(
      challengeKey(username, "authentication"),
      JSON.stringify({ challenge: options.challenge, createdAt: Date.now() }),
      PASSKEY_CHALLENGE_TTL_MS,
    );
  } catch {
    return { ok: false, error: "passkey store unavailable — try again in a moment" };
  }
  return { ok: true, options };
}

export type AuthenticationVerifyResult =
  | { ok: true; credentialId: string }
  | { ok: false; error: string };

/**
 * Finish passkey sign-in: verify the assertion against the stored
 * challenge and the credential's public key, then advance the signature
 * counter (replay protection) and touch lastUsedAt. The challenge is
 * deleted whether verification succeeds or fails.
 */
export async function verifyPasskeyAuthentication(
  usernameInput: string,
  response: AuthenticationResponseJSON,
  opts: { rp?: Partial<PasskeyRpConfig>; store?: KvStore } = {},
): Promise<AuthenticationVerifyResult> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { ok: false, error: "invalid username" };
  }
  const store = opts.store ?? getKvStore();
  const rp = relyingPartyConfig(opts.rp);
  let stored: { challenge?: unknown } | null = null;
  try {
    const raw = await store.get(challengeKey(username, "authentication"));
    stored = raw ? (JSON.parse(raw) as { challenge?: unknown }) : null;
  } catch {
    stored = null;
  }
  await store.del(challengeKey(username, "authentication")).catch(() => {});
  if (!stored || typeof stored.challenge !== "string") {
    return { ok: false, error: "passkey sign-in expired — start again" };
  }
  const credentialId = typeof response?.id === "string" ? response.id : "";
  const storedCred = credentialId
    ? await getPasskeyCredential(username, credentialId, store)
    : null;
  if (!storedCred) {
    return { ok: false, error: "unknown passkey — sign in with your code first" };
  }
  const credential: WebAuthnCredential = {
    id: storedCred.credentialId,
    publicKey: b64urlDecode(storedCred.publicKey),
    counter: storedCred.counter,
    transports: storedCred.transports as never,
  };
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential,
      requireUserVerification: true,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "passkey sign-in could not be verified" };
  }
  if (!verified.verified || !verified.authenticationInfo) {
    return { ok: false, error: "passkey sign-in could not be verified" };
  }
  // Advance the counter (replay protection) and touch last use.
  const creds = await readCredentials(username, store);
  const next = creds.map((c) =>
    c.credentialId === storedCred.credentialId
      ? { ...c, counter: verified.authenticationInfo.newCounter, lastUsedAt: Date.now() }
      : c,
  );
  try {
    await writeCredentials(username, next, store);
  } catch {
    /* counter update is best-effort here — the assertion already verified */
  }
  return { ok: true, credentialId: storedCred.credentialId };
}

/** Test helper: clear all passkey state for a handle. */
export async function clearPasskeys(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return;
  await store.del(passkeysKey(username)).catch(() => {});
  await store.del(challengeKey(username, "registration")).catch(() => {});
  await store.del(challengeKey(username, "authentication")).catch(() => {});
  await store.del(passkeySessionVersionKey(username)).catch(() => {});
}
