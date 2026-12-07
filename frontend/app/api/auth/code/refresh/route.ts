/**
 * POST /api/auth/code/refresh — slide a live code/passkey session
 * forward without re-entering the credential.
 *
 * Code sessions slide 30 days from now, but never past the 90-day
 * absolute cap: new exp = min(now + 30d, iat0 + 90d), and past the cap
 * the session is dead (403 — sign in again with the code). iat0 is the
 * first-issue epoch of the code session; refresh keeps the original
 * iat0, so sliding can never outrun the cap. A legacy code token with
 * no iat0 starts a fresh 90-day window (safer default — flagged in the
 * build report).
 *
 * Passkey sessions slide 90 days from now (no absolute cap — a passkey
 * is a phishing-resistant credential, not a bearer secret).
 *
 * Wallet sessions are NOT refreshed here (their lifetime is the
 * wallet-message path's concern).
 */
import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getActiveChain } from "@/lib/chains";
import { defaultAuthPort, issueSessionToken } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import {
  CODE_SESSION_ABSOLUTE_TTL_MS,
  CODE_SESSION_TTL_MS,
  getAccountSessionVersion,
  getCodeSessionVersion,
} from "@/lib/server/user-signin-codes";
import { getPasskeySessionVersion, PASSKEY_SESSION_TTL_MS } from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json({ ok: false, error: "agent tokens cannot refresh a session" }, { status: 403 });
  }
  const nowMs = Date.now();
  if (session.authMethod === "code") {
    if (!session.username || !session.codeVer) {
      return NextResponse.json({ ok: false, error: "invalid code session" }, { status: 401 });
    }
    // The absolute cap runs from the first-issue epoch. A token carrying
    // iat0 keeps it; a legacy token without one starts a fresh window.
    const iat0 = typeof session.iat0 === "number" ? session.iat0 : nowMs;
    if (nowMs > iat0 + CODE_SESSION_ABSOLUTE_TTL_MS) {
      return NextResponse.json(
        { ok: false, error: "session expired — sign in again with your code" },
        { status: 403 },
      );
    }
    const version = await getCodeSessionVersion(session.username);
    const acctVer = await getAccountSessionVersion(session.username);
    if (version < 0 || acctVer < 0) {
      return NextResponse.json(
        { ok: false, error: "session store unavailable — try again in a moment" },
        { status: 503 },
      );
    }
    const expiresAtMs = Math.min(nowMs + CODE_SESSION_TTL_MS, iat0 + CODE_SESSION_ABSOLUTE_TTL_MS);
    const token = issueSessionToken(
      {
        address: session.address,
        chainId: getActiveChain().chainId,
        nonce: randomBytes(16).toString("hex"),
        expiresAtMs,
      },
      nowMs,
      version,
      {
        authMethod: "code",
        username: session.username,
        codeVer: session.codeVer,
        acctVer,
        iat0,
      },
    );
    return NextResponse.json({
      ok: true,
      token,
      session: {
        address: session.address,
        username: session.username,
        authMethod: "code",
        expiresAtMs,
      },
    });
  }
  if (session.authMethod === "passkey") {
    if (!session.username || !session.credentialId) {
      return NextResponse.json({ ok: false, error: "invalid passkey session" }, { status: 401 });
    }
    const version = await getPasskeySessionVersion(session.username);
    const acctVer = await getAccountSessionVersion(session.username);
    if (version < 0 || acctVer < 0) {
      return NextResponse.json(
        { ok: false, error: "session store unavailable — try again in a moment" },
        { status: 503 },
      );
    }
    const expiresAtMs = nowMs + PASSKEY_SESSION_TTL_MS;
    const token = issueSessionToken(
      {
        address: session.address,
        chainId: getActiveChain().chainId,
        nonce: randomBytes(16).toString("hex"),
        expiresAtMs,
      },
      nowMs,
      version,
      {
        authMethod: "passkey",
        username: session.username,
        credentialId: session.credentialId,
        acctVer,
      },
    );
    return NextResponse.json({
      ok: true,
      token,
      session: {
        address: session.address,
        username: session.username,
        authMethod: "passkey",
        expiresAtMs,
      },
    });
  }
  return NextResponse.json(
    { ok: false, error: "wallet sessions are not refreshed here" },
    { status: 400 },
  );
}
