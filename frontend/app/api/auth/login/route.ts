import { NextRequest, NextResponse } from "next/server";
import {
  consumeNonceClaim,
  defaultAuthPort,
  getSessionVersion,
  issueSessionToken,
  loginChallengeFingerprint,
  readIdempotentLogin,
  storeIdempotentLogin,
} from "@/lib/server/townhall/auth";
import { ipGate } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

/**
 * POST /api/auth/login — exchange a fresh wallet signature for a
 * session token.
 *
 * Body: { credential: { message, signature } } (message-signature login)
 * or { credential: { loginTxId, secret } } (Hedera transaction login —
 * the wallet signed a 1-tinybar self-transfer carrying the login
 * challenge in its memo; verified against the mirror node).
 *
 * Runs the full cryptographic verification once: EVM sessions via
 * ecrecover, Hedera sessions via the mirror-node account key, plus
 * EIP-4361 origin binding and nonce claim. On success returns a
 * long-lived HMAC-signed session token — valid until the user signs out
 * (the wallet's revocation generation is stamped into the token), not by
 * time. Subsequent requests carry the token in the `x-vs-session` header
 * and are verified via HMAC + the generation check. This is what surfaces
 * connect-only wallets with a clear error instead of a session that 401s
 * on every write.
 */
export async function POST(req: NextRequest) {
  // Signature verification does ecrecover / mirror-node work per request —
  // bound per IP against resource-exhaustion abuse.
  const gated = await ipGate(
    req,
    "auth",
    "IP_RATE_LIMIT_AUTH",
    60,
    "too many sign-in attempts from this network — try again later",
  );
  if (gated) return gated;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const credential =
    (body as { credential?: unknown } | null)?.credential !== undefined
      ? (body as { credential: unknown }).credential
      : body;
  const c = credential as { message?: unknown; signature?: unknown; loginTxId?: unknown; secret?: unknown };
  const isMessageCred = typeof c.message === "string" && typeof c.signature === "string";
  const isTxCred = typeof c.loginTxId === "string" && typeof c.secret === "string";
  if (!credential || typeof credential !== "object" || (!isMessageCred && !isTxCred)) {
    return NextResponse.json(
      { ok: false, error: "expected { credential: { message, signature } } or { credential: { loginTxId, secret } }" },
      { status: 400 },
    );
  }
  // Idempotent retry (H8): a lost response means the client re-POSTs the
  // same credential. Within 60s of the first mint, return the SAME token
  // instead of minting — after sign-out that token is invalid by the
  // generation bump, which is the correct outcome. This check runs before
  // verification because the challenge is single-use: a re-presentation
  // that reaches verifySession is rejected as nonce reuse.
  const fingerprint = loginChallengeFingerprint(credential);
  if (fingerprint) {
    const replay = await readIdempotentLogin(fingerprint);
    if (replay) {
      return NextResponse.json({ ok: true, token: replay.token, session: replay.session });
    }
  }
  let result;
  try {
    result = await defaultAuthPort().verifySession(credential);
  } catch (e) {
    // Fail-closed config (SESSION_SECRET / APP_ORIGIN missing in prod).
    const message = e instanceof Error ? e.message : "sign-in unavailable";
    console.error(`[auth] login failed closed: ${message}`);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 401 });
  }
  let token: string;
  try {
    // Stamp the token with the wallet's current revocation generation:
    // a token minted after a sign-out must verify, and an older one must
    // not. If the store is unreachable we cannot mint a verifiable token
    // — fail loudly instead of issuing a dead one.
    const version = await getSessionVersion(result.session.address);
    if (version < 0) throw new Error("session store unavailable");
    token = issueSessionToken(result.session, Date.now(), version);
  } catch (e) {
    const message = e instanceof Error ? e.message : "could not issue session";
    console.error(`[auth] token issuance failed: ${message}`);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
  // The login minted: record it for idempotent retries, then consume the
  // challenge so it can never mint again. Both are best-effort — the token
  // is already issued and valid; if either write fails, the nonce claim
  // itself still blocks a replay (and the user re-signs for a retry).
  const issuedSession = {
    address: result.session.address,
    chainId: result.session.chainId,
    expiresAtMs: result.session.expiresAtMs,
  };
  if (fingerprint) {
    await storeIdempotentLogin(fingerprint, { token, session: issuedSession }).catch((e) => {
      console.error(`[auth] idempotency record failed: ${e instanceof Error ? e.message : String(e)}`);
    });
  }
  await consumeNonceClaim(result.session.nonce).catch((e) => {
    console.error(`[auth] nonce consume failed: ${e instanceof Error ? e.message : String(e)}`);
  });
  return NextResponse.json({
    ok: true,
    token,
    session: {
      address: result.session.address,
      chainId: result.session.chainId,
      expiresAtMs: result.session.expiresAtMs,
    },
  });
}
