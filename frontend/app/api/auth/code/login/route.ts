/**
 * POST /api/auth/code/login — exchange a per-page sign-in code for a
 * session token. The token carries authMethod:"code" + the page username
 * + the code version; the auth port rejects it everywhere except the
 * explicitly allowlisted KV-backed routes.
 *
 * Rate limits: the shared auth IP gate (60/hr) AND the per-presented-code
 * lockout (5 failed attempts → 15-min lockout on that code value).
 *
 * A seed-phrase-shaped input (12/24 words) is rejected with an explicit
 * error — never silently, never hashed or logged.
 */
import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getActiveChain } from "@/lib/chains";
import { SESSION_TTL_MS } from "@/lib/session-message";
import { issueSessionToken } from "@/lib/server/townhall/auth";
import { ipGate } from "@/lib/server/rate-limit";
import {
  getCodeSessionVersion,
  looksLikeSeedPhrase,
  normalizeUserSigninCode,
  normalizeUsername,
  verifyUserSigninCode,
} from "@/lib/server/user-signin-codes";

export async function POST(req: NextRequest) {
  // Same 60/hr per-IP auth gate as wallet login (shared "auth" bucket).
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
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const username = normalizeUsername((body as Record<string, unknown>)?.username);
  if (!username) {
    return NextResponse.json({ ok: false, error: "invalid username" }, { status: 400 });
  }
  const rawCode = (body as Record<string, unknown>)?.code;
  if (typeof rawCode !== "string" || rawCode.trim().length === 0) {
    return NextResponse.json({ ok: false, error: "a sign-in code is required" }, { status: 400 });
  }
  // Phishing defense: a recovery phrase is never a sign-in code. Say so
  // plainly — never silently reject, never hash or log the input.
  if (looksLikeSeedPhrase(rawCode)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "That looks like a wallet recovery phrase (12 or 24 words). Never enter your recovery phrase here — your Voicescape sign-in code is 16 letters and numbers in 4 groups.",
      },
      { status: 400 },
    );
  }
  const code = normalizeUserSigninCode(rawCode);
  if (!code) {
    return NextResponse.json(
      { ok: false, error: "invalid code format — 16 letters and numbers in 4 groups" },
      { status: 400 },
    );
  }
  const verified = await verifyUserSigninCode(username, code);
  if (!verified.ok) {
    if (verified.locked) {
      return NextResponse.json(
        {
          ok: false,
          error: "too many failed attempts for this code — try again in 15 minutes",
        },
        { status: 429 },
      );
    }
    // Generic on purpose: do not leak whether the username or the code was wrong.
    return NextResponse.json({ ok: false, error: "invalid username or code" }, { status: 401 });
  }
  const { record } = verified;
  const version = await getCodeSessionVersion(username);
  if (version < 0) {
    return NextResponse.json(
      { ok: false, error: "session store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  const nowMs = Date.now();
  const session = {
    address: record.ownerAddress,
    chainId: getActiveChain().chainId,
    nonce: randomBytes(16).toString("hex"),
    expiresAtMs: nowMs + SESSION_TTL_MS,
  };
  const token = issueSessionToken(session, nowMs, version, {
    authMethod: "code",
    username,
    codeVer: record.version,
  });
  return NextResponse.json({
    ok: true,
    token,
    session: {
      address: session.address,
      username,
      authMethod: "code",
      expiresAtMs: session.expiresAtMs,
    },
  });
}
