/**
 * Squid attribution — env-only integrator ID + short-lived HMAC token.
 *
 * Best standard (Agent Lab, Dec 14 2026): never ship a stable public
 * integrator ID in MCP steps, calldata, or logs — anyone can copy it
 * (attribution hijack, spam pollution, no revocation, flow correlation).
 * Instead the ID lives only in server env (SQUID_INTEGRATOR_ID), and each
 * self-fund session gets a short-lived HMAC attribution token. The agent
 * presents the token to Voicescape's Squid proxy, which verifies it and
 * injects the real ID server-side when calling Squid.
 *
 * The HMAC secret (SQUID_ATTRIBUTION_HMAC_SECRET, env only) signs
 * attribution tokens ONLY. It is not a wallet key, cannot sign
 * transactions, and cannot move funds. Rotate by changing the env value;
 * outstanding tokens die within their TTL.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SQUID_ATTRIBUTION_TTL_MS = 10 * 60 * 1000;
const SCOPE = "squid:self-fund";

function integratorId(): string | null {
  const v = process.env.SQUID_INTEGRATOR_ID?.trim();
  return v ? v : null;
}
function hmacSecret(): string | null {
  const v = process.env.SQUID_ATTRIBUTION_HMAC_SECRET?.trim();
  return v && v.length >= 32 ? v : null;
}
export function squidAttributionConfigured(): boolean {
  return integratorId() !== null && hmacSecret() !== null;
}

interface Payload { sub: string; scope: string; iat: number; exp: number; nonce: string }

function subject(source: string, destination: string): string {
  return createHash("sha256").update(`${source.toLowerCase()}->${destination.toLowerCase()}`).digest("hex").slice(0, 32);
}
function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

/** Issue a per-session token, or null when env is not configured. */
export function issueSquidAttributionToken(
  source: string, destination: string, now = Date.now(),
): { token: string; expiresAt: string } | null {
  const secret = hmacSecret();
  if (!secret || !integratorId()) return null;
  const payload: Payload = {
    sub: subject(source, destination), scope: SCOPE,
    iat: now, exp: now + SQUID_ATTRIBUTION_TTL_MS,
    nonce: randomBytes(12).toString("base64url"),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { token: `v1.${body}.${sign(body, secret)}`, expiresAt: new Date(payload.exp).toISOString() };
}

/** Verify token; returns payload or null. Never returns the integrator ID. */
export function verifySquidAttributionToken(token: string, now = Date.now()): Payload | null {
  const secret = hmacSecret();
  if (!secret || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const expected = sign(parts[1], secret);
  const a = Buffer.from(parts[2]); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload: Payload;
  try { payload = JSON.parse(Buffer.from(parts[1], "base64url").toString()); } catch { return null; }
  if (payload.scope !== SCOPE || !payload.sub || !payload.nonce) return null;
  if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) return null;
  if (payload.exp <= now || payload.iat > now + 60_000) return null;
  if (payload.exp - payload.iat > SQUID_ATTRIBUTION_TTL_MS) return null;
  return payload;
}

/**
 * Server-side only: resolve a valid token to the env integrator ID for
 * the Squid call. Callers must never return/log this value to clients.
 */
export function resolveSquidIntegratorId(token: string, now = Date.now()): string | null {
  if (!verifySquidAttributionToken(token, now)) return null;
  return integratorId();
}
