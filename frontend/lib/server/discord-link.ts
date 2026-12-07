/**
 * discord-link — Discord OAuth2 (authorization-code flow, `identify`
 * scope only) linking a Discord identity to a Voicescape account.
 *
 * The Discord OAuth client ID/secret do NOT exist yet: they are read
 * from DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET and every entry point
 * fails closed (503 JSON `{ ok:false, error:"discord not configured" }`)
 * while they are absent. Never invent credentials, never log tokens,
 * never send tokens to the client.
 *
 * Flow:
 *   1. GET /api/auth/discord/login — mint a single-use state nonce,
 *      redirect to discord.com/oauth2/authorize. When the requester is
 *      already signed in, their handle rides in the state record so the
 *      callback can link directly.
 *   2. GET /api/auth/discord/callback — verify + consume the state,
 *      exchange the code for an access token, fetch /users/@me. The
 *      access token is used once and NEVER stored. The refresh token is
 *      stored AES-256-GCM-encrypted (or not at all when SESSION_SECRET
 *      is unset — the link still works, refresh is just unavailable).
 *      Signed-in requester → link record, `?discord=connected`.
 *      Anonymous requester → pending link + HttpOnly cookie,
 *      `?discord=pending`; POST /api/auth/discord/attach claims it
 *      after sign-in.
 *
 * Session detection reuses the existing helpers — verifySession from
 * the townhall auth port (code/passkey sessions carry the handle;
 * wallet sessions prove ownership via checkWalletOwnsPage / the bound
 * owner address, exactly like passkey-route-auth). No new session
 * scheme, no touch to sign-in, wallet, or payout code.
 *
 * KV keys (via getKvStore(), same store as account-passkeys):
 *   acct:discord:<handle>         link record (JSON)
 *   discord:state:<nonce>          OAuth state, 10-min TTL, single-use
 *   discord:pending:<token>        pending link, 30-min TTL
 *   acct:discord-dismiss:<handle>  "1" (popup dismissed)
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { getKvStore, type KvStore } from "./store";
import { defaultAuthPort } from "./townhall/auth";
import { sessionCredentialFrom } from "./townhall/route-auth";
import { checkWalletOwnsPage } from "./code-route-auth";
import { getUserSigninCodeRecord, normalizeUsername } from "./user-signin-codes";
import { USER_SIGNIN_CODE_IDLE_TTL_MS } from "./user-signin-codes";

/** OAuth state lives 10 minutes and is single-use (deleted on first read). */
export const DISCORD_STATE_TTL_MS = 10 * 60 * 1000;
/** A pending (anonymous) link lives 30 minutes — same as its cookie. */
export const DISCORD_PENDING_TTL_MS = 30 * 60 * 1000;
/** Cookie name holding the pending-link token. */
export const DISCORD_PENDING_COOKIE = "vs_discord_pending";
/** The popup-dismiss flag lives a year. */
export const DISCORD_DISMISS_TTL_MS = 365 * 24 * 3_600_000;
/** A link record lives as long as the account record it hangs off. */
export const DISCORD_LINK_TTL_MS = USER_SIGNIN_CODE_IDLE_TTL_MS;

const KEY_LINK = "acct:discord:";
const KEY_STATE = "discord:state:";
const KEY_PENDING = "discord:pending:";
const KEY_DISMISS = "acct:discord-dismiss:";

const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token";
const DISCORD_ME_URL = "https://discord.com/api/users/@me";

/* ------------------------------------------------------------------ */
/* Config / origin                                                     */
/* ------------------------------------------------------------------ */

/** The app origin, same pattern as relyingPartyConfig in account-passkeys. */
export function discordAppOrigin(): string {
  const rawOrigin = (process.env.APP_ORIGIN ?? process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (!rawOrigin) return "http://localhost:3000";
  try {
    return new URL(rawOrigin).origin;
  } catch {
    return rawOrigin;
  }
}

/** The exact redirect URI Brandon must register in the Discord Developer Portal. */
export function discordCallbackUrl(): string {
  return `${discordAppOrigin()}/api/auth/discord/callback`;
}

export interface DiscordClientConfig {
  clientId: string;
  clientSecret: string;
}

/** Client credentials from env, or null when either is missing (fail closed). */
export function discordClientConfig(): DiscordClientConfig | null {
  const clientId = (process.env.DISCORD_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.DISCORD_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/** True when the Discord OAuth client is configured. */
export function discordConfigured(): boolean {
  return discordClientConfig() !== null;
}

/** The Discord authorization URL for a state nonce. */
export function discordAuthorizeUrl(state: string, config: DiscordClientConfig): string {
  const url = new URL(DISCORD_AUTHORIZE_URL);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", discordCallbackUrl());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "identify");
  url.searchParams.set("state", state);
  return url.toString();
}

/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

/** What /users/@me returns for the `identify` scope (subset we use). */
export interface DiscordMe {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

export interface DiscordLinkRecord {
  discordId: string;
  username: string;
  globalName: string | null;
  avatarHash: string | null;
  avatarUrl: string;
  linkedAt: number;
  /** AES-256-GCM ciphertext (base64), or null when SESSION_SECRET is unset. */
  refreshTokenEnc: string | null;
}

/** The public-safe profile: everything a status/badge response may carry. */
export interface DiscordPublicProfile {
  id: string;
  username: string;
  globalName: string | null;
  avatarUrl: string;
}

/** Public profile of a link record — no token fields, by construction. */
export function publicProfileOf(link: DiscordLinkRecord): DiscordPublicProfile {
  return {
    id: link.discordId,
    username: link.username,
    globalName: link.globalName,
    avatarUrl: link.avatarUrl,
  };
}

/** Badge-safe profile (blockpage badge shows only consented-to-share fields). */
export function badgeProfileOf(link: DiscordLinkRecord): { username: string; avatarUrl: string } {
  return { username: link.username, avatarUrl: link.avatarUrl };
}

export function avatarUrlFor(discordId: string, avatarHash: string | null): string {
  if (avatarHash) return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.png`;
  // No custom avatar: Discord's default avatar set (index 0 — /users/@me
  // no longer returns a discriminator to derive the index from).
  return "https://cdn.discordapp.com/embed/avatars/0.png";
}

export interface DiscordStateRecord {
  nonce: string;
  createdAt: number;
  /** Handle of the requester when login started signed-in, else null. */
  handle: string | null;
}

function linkKey(handle: string): string {
  return `${KEY_LINK}${handle.toLowerCase()}`;
}

function stateKey(nonce: string): string {
  return `${KEY_STATE}${nonce}`;
}

function pendingKey(token: string): string {
  return `${KEY_PENDING}${token}`;
}

function dismissKey(handle: string): string {
  return `${KEY_DISMISS}${handle.toLowerCase()}`;
}

function parseLink(raw: string | null): DiscordLinkRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DiscordLinkRecord>;
    if (
      typeof parsed.discordId !== "string" ||
      typeof parsed.username !== "string" ||
      typeof parsed.avatarUrl !== "string" ||
      typeof parsed.linkedAt !== "number"
    ) {
      return null;
    }
    return {
      discordId: parsed.discordId,
      username: parsed.username,
      globalName: typeof parsed.globalName === "string" ? parsed.globalName : null,
      avatarHash: typeof parsed.avatarHash === "string" ? parsed.avatarHash : null,
      avatarUrl: parsed.avatarUrl,
      linkedAt: parsed.linkedAt,
      refreshTokenEnc:
        typeof parsed.refreshTokenEnc === "string" ? parsed.refreshTokenEnc : null,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Refresh-token encryption (AES-256-GCM, keyed off SESSION_SECRET)    */
/* ------------------------------------------------------------------ */

/**
 * The refresh-token encryption key: SHA-256(SESSION_SECRET + ":discord-refresh").
 * Null when SESSION_SECRET is unset — callers then store refreshTokenEnc: null
 * and continue (link works; refresh unavailable). Never derive from a
 * fallback secret: an unset SESSION_SECRET must not silently encrypt under
 * a guessable key.
 */
export function discordRefreshKey(): Buffer | null {
  const secret = (process.env.SESSION_SECRET ?? "").trim();
  if (!secret) return null;
  return createHash("sha256").update(`${secret}:discord-refresh`, "utf8").digest();
}

/** Encrypt a refresh token. Returns null when there is no key (SESSION_SECRET unset). */
export function encryptDiscordRefreshToken(refreshToken: string): string | null {
  const key = discordRefreshKey();
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(refreshToken, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

/** Decrypt a refresh token previously produced by encryptDiscordRefreshToken. */
export function decryptDiscordRefreshToken(enc: string): string | null {
  const key = discordRefreshKey();
  if (!key) return null;
  try {
    const buf = Buffer.from(enc, "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Build a link record from a /users/@me response. The access token is never stored. */
export function buildLinkRecord(me: DiscordMe, refreshToken: string | null): DiscordLinkRecord {
  return {
    discordId: me.id,
    username: me.username,
    globalName: me.global_name ?? null,
    avatarHash: me.avatar ?? null,
    avatarUrl: avatarUrlFor(me.id, me.avatar ?? null),
    linkedAt: Date.now(),
    refreshTokenEnc: refreshToken ? encryptDiscordRefreshToken(refreshToken) : null,
  };
}

/* ------------------------------------------------------------------ */
/* OAuth state (single-use nonce)                                      */
/* ------------------------------------------------------------------ */

/** Mint a state nonce for the login redirect and store it (10-min TTL). */
export async function createDiscordState(
  handle: string | null,
  store: KvStore = getKvStore(),
): Promise<DiscordStateRecord> {
  const nonce = randomBytes(32).toString("base64url");
  const record: DiscordStateRecord = { nonce, createdAt: Date.now(), handle };
  await store.set(stateKey(nonce), JSON.stringify(record), DISCORD_STATE_TTL_MS);
  return record;
}

/**
 * Consume a state nonce: read + delete on first presentation (single-use).
 * Returns null when missing, expired, or already used.
 */
export async function consumeDiscordState(
  nonce: string,
  store: KvStore = getKvStore(),
): Promise<DiscordStateRecord | null> {
  if (!nonce) return null;
  let raw: string | null;
  try {
    raw = await store.get(stateKey(nonce));
  } catch {
    return null;
  }
  // Single-use: the state dies on first presentation, success or not.
  await store.del(stateKey(nonce)).catch(() => {});
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DiscordStateRecord>;
    if (typeof parsed.nonce !== "string" || typeof parsed.createdAt !== "number") return null;
    if (Date.now() - parsed.createdAt > DISCORD_STATE_TTL_MS) return null;
    return {
      nonce: parsed.nonce,
      createdAt: parsed.createdAt,
      handle: typeof parsed.handle === "string" ? parsed.handle : null,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Pending links (anonymous callback → attach after sign-in)           */
/* ------------------------------------------------------------------ */

/** Store a pending link; returns the random token the cookie carries. */
export async function createPendingLink(
  link: DiscordLinkRecord,
  store: KvStore = getKvStore(),
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await store.set(pendingKey(token), JSON.stringify(link), DISCORD_PENDING_TTL_MS);
  return token;
}

/** Consume a pending link (single-use): null when missing/expired/used. */
export async function consumePendingLink(
  token: string,
  store: KvStore = getKvStore(),
): Promise<DiscordLinkRecord | null> {
  if (!token) return null;
  let raw: string | null;
  try {
    raw = await store.get(pendingKey(token));
  } catch {
    return null;
  }
  await store.del(pendingKey(token)).catch(() => {});
  return parseLink(raw);
}

/* ------------------------------------------------------------------ */
/* Link + dismiss store                                                */
/* ------------------------------------------------------------------ */

export async function putDiscordLink(
  handleInput: string,
  link: DiscordLinkRecord,
  store: KvStore = getKvStore(),
): Promise<void> {
  const handle = normalizeUsername(handleInput);
  if (!handle) throw new Error("discord-link: bad handle");
  await store.set(linkKey(handle), JSON.stringify(link), DISCORD_LINK_TTL_MS);
}

export async function getDiscordLink(
  handleInput: string,
  store: KvStore = getKvStore(),
): Promise<DiscordLinkRecord | null> {
  const handle = normalizeUsername(handleInput);
  if (!handle) return null;
  let raw: string | null;
  try {
    raw = await store.get(linkKey(handle));
  } catch {
    return null;
  }
  return parseLink(raw);
}

export async function deleteDiscordLink(
  handleInput: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  const handle = normalizeUsername(handleInput);
  if (!handle) return;
  await store.del(linkKey(handle)).catch(() => {});
}

export async function getDiscordDismissed(
  handleInput: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const handle = normalizeUsername(handleInput);
  if (!handle) return false;
  try {
    return (await store.get(dismissKey(handle))) === "1";
  } catch {
    return false;
  }
}

export async function setDiscordDismissed(
  handleInput: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  const handle = normalizeUsername(handleInput);
  if (!handle) throw new Error("discord-link: bad handle");
  await store.set(dismissKey(handle), "1", DISCORD_DISMISS_TTL_MS);
}

/** Test helper: clear all Discord state for a handle. */
export async function clearDiscordLink(
  handleInput: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  const handle = normalizeUsername(handleInput);
  if (!handle) return;
  await store.del(linkKey(handle)).catch(() => {});
  await store.del(dismissKey(handle)).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Code exchange (token endpoint + /users/@me)                         */
/* ------------------------------------------------------------------ */

export type DiscordExchangeResult =
  | { ok: true; link: DiscordLinkRecord; me: DiscordMe }
  | { ok: false; error: "discord" | "not configured" };

export interface DiscordExchangeOpts {
  config?: DiscordClientConfig | null;
  redirectUri?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchFn?: typeof fetch;
  store?: KvStore;
}

/**
 * Exchange an authorization code for a link record. The access token is
 * used once to fetch /users/@me and never stored; only the (encrypted)
 * refresh token survives, inside the link record. Any Discord failure
 * returns `{ ok:false, error:"discord" }` — callers log only the error
 * class, never tokens or bodies.
 */
export async function exchangeDiscordCode(
  code: string,
  opts: DiscordExchangeOpts = {},
): Promise<DiscordExchangeResult> {
  const config = opts.config !== undefined ? opts.config : discordClientConfig();
  if (!config) return { ok: false, error: "not configured" };
  const redirectUri = opts.redirectUri ?? discordCallbackUrl();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  let tokenRes: Response;
  try {
    tokenRes = await fetchFn(DISCORD_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
  } catch {
    return { ok: false, error: "discord" };
  }
  if (!tokenRes.ok) return { ok: false, error: "discord" };
  let tokenJson: { access_token?: unknown; refresh_token?: unknown };
  try {
    tokenJson = (await tokenRes.json()) as { access_token?: unknown; refresh_token?: unknown };
  } catch {
    return { ok: false, error: "discord" };
  }
  if (typeof tokenJson.access_token !== "string" || !tokenJson.access_token) {
    return { ok: false, error: "discord" };
  }
  const accessToken = tokenJson.access_token;
  const refreshToken =
    typeof tokenJson.refresh_token === "string" ? tokenJson.refresh_token : null;
  let meRes: Response;
  try {
    meRes = await fetchFn(DISCORD_ME_URL, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return { ok: false, error: "discord" };
  }
  if (!meRes.ok) return { ok: false, error: "discord" };
  let meJson: { id?: unknown; username?: unknown; global_name?: unknown; avatar?: unknown };
  try {
    meJson = (await meRes.json()) as {
      id?: unknown;
      username?: unknown;
      global_name?: unknown;
      avatar?: unknown;
    };
  } catch {
    return { ok: false, error: "discord" };
  }
  if (typeof meJson.id !== "string" || typeof meJson.username !== "string") {
    return { ok: false, error: "discord" };
  }
  const me: DiscordMe = {
    id: meJson.id,
    username: meJson.username,
    global_name: typeof meJson.global_name === "string" ? meJson.global_name : null,
    avatar: typeof meJson.avatar === "string" ? meJson.avatar : null,
  };
  return { ok: true, link: buildLinkRecord(me, refreshToken), me };
}

/* ------------------------------------------------------------------ */
/* Signed-in handle resolution (composes the existing helpers)         */
/* ------------------------------------------------------------------ */

export type SignedInHandle =
  | { ok: true; username: string }
  | { ok: false; status: number; error: string };

/**
 * "Signed-in handle or null" for a route handler, composing the
 * existing session helpers — no new session scheme.
 *
 * - Code/passkey sessions carry the handle in the session.
 * - Wallet sessions take the handle from `usernameInput` (query param
 *   for GET routes, body field for POST routes) and prove ownership
 *   on-chain for registered pages, or against the bound owner address
 *   for handle-only accounts — the same rule as resolvePasskeyUsername.
 * - Agent tokens are rejected; a missing/invalid session is a 401.
 */
export async function resolveSignedInHandle(
  req: NextRequest,
  usernameInput?: unknown,
): Promise<SignedInHandle> {
  let verified;
  try {
    verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
      allowCode: true,
    });
  } catch {
    return { ok: false, status: 503, error: "sign-in unavailable — try again in a moment" };
  }
  if (!verified.ok) {
    return { ok: false, status: 401, error: verified.error };
  }
  const session = verified.session;
  if (session.agent) {
    return { ok: false, status: 403, error: "agent tokens cannot manage a Discord link" };
  }
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (!session.username) {
      return { ok: false, status: 401, error: "invalid session" };
    }
    return { ok: true, username: session.username };
  }
  // Wallet session: the handle comes from the caller; ownership is proven
  // on-chain for pages, or against the bound owner address for
  // handle-only accounts.
  const username = normalizeUsername(usernameInput);
  if (!username) {
    return { ok: false, status: 400, error: "invalid username" };
  }
  let record;
  try {
    record = await getUserSigninCodeRecord(username);
  } catch {
    return { ok: false, status: 503, error: "account store unavailable — try again in a moment" };
  }
  if (!record || record.revokedAt !== null) {
    return { ok: false, status: 404, error: "no account for this handle" };
  }
  if (record.kind === "page") {
    const owns = await checkWalletOwnsPage(username, session.address);
    if (!owns.ok) {
      return { ok: false, status: owns.status, error: owns.error };
    }
    return { ok: true, username };
  }
  if (!record.ownerAddress || record.ownerAddress !== session.address.toLowerCase()) {
    return {
      ok: false,
      status: 403,
      error: "this wallet is not bound to the account — attach it from a code session first",
    };
  }
  return { ok: true, username };
}
