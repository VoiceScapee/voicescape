/**
 * POST /api/auth/code/signup — create a handle-only account: a handle
 * with no wallet yet, a 16-char account code, and 8 single-use recovery
 * codes. The code + recovery set are returned ONCE — never stored, never
 * logged, never retrievable again.
 *
 * One account, one code, one login (§1–3): the handle is the identity,
 * the code is the bootstrap credential (how the account gets set up and
 * how a passkey is enrolled), the wallet is the ownership credential and
 * recovery root when one is attached later (see attach-wallet). The
 * account signs in with the code, enrolls a passkey, and uses the same
 * session everywhere; the code session's scope is social only — tips,
 * publish/claim, content updates, minting, and Buddy's paid leg stay
 * wallet-only.
 *
 * Intro-code exchange (Dec 11 2026): an optional `intro_claim_code`
 * field exchanges the code an agent received for posting its intro
 * into this same free profile, under the intro's own handle, with the
 * intro linked in the same call (see lib/server/intro-exchange.ts).
 * Plain signup of a handle with an unlinked intro inside its 90-day
 * bootstrap window is refused — the exchange is the only way to take
 * an intro'd name, so nobody can squat an active poster's handle.
 *
 * Guards: the shared auth IP gate (60/hr), a dedicated exchange IP
 * gate (10/hr, exchange path only), a free-handle check (an existing
 * account → 409), a Registry page-exists check (a registered page →
 * 409 — a handle-only account may never shadow a page), the
 * intro-handle protection above, and a reserved-handles list (app
 * routes + admin words). A handle-only account that loses code +
 * recovery codes + passkeys is locked out and the handle stays
 * reserved forever (§15) — the signup response says so in plain words.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { isRegisteredPage } from "@/lib/server/code-route-auth";
import { getUserSigninCodeRecord } from "@/lib/server/user-signin-codes";
import { hasUnlinkedIntroForHandle } from "@/lib/server/agent-intros";
import {
  createHandleAccount,
  exchangeIntroCode,
  RESERVED_USERNAMES,
} from "@/lib/server/intro-exchange";

export async function POST(req: NextRequest) {
  // Same 60/hr per-IP auth gate as wallet login (shared "auth" bucket).
  const gated = await ipGate(
    req,
    "auth",
    "IP_RATE_LIMIT_AUTH",
    60,
    "too many sign-up attempts from this network — try again later",
  );
  if (gated) return gated;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const fields = body as Record<string, unknown> | null;
  const rawUsername = fields?.username;
  const username =
    typeof rawUsername === "string" ? rawUsername.trim().toLowerCase() : "";
  const hasIntroCode =
    !!fields && Object.prototype.hasOwnProperty.call(fields, "intro_claim_code");
  if (hasIntroCode) {
    // Dedicated exchange bucket, tighter than signup: legitimate
    // exchanges succeed first try; attempts are rare by design.
    const exchangeGated = await ipGate(
      req,
      "intro-exchange",
      "IP_RATE_LIMIT_INTRO_EXCHANGE",
      10,
      "too many intro-code attempts from this network — try again later",
    );
    if (exchangeGated) return exchangeGated;
  }
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return NextResponse.json(
      {
        ok: false,
        error: "a handle is 3–32 lowercase letters, numbers, _ or -",
      },
      { status: 400 },
    );
  }
  if (RESERVED_USERNAMES.has(username)) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is reserved` },
      { status: 409 },
    );
  }

  if (hasIntroCode) {
    const exchanged = await exchangeIntroCode(username, fields?.intro_claim_code);
    if (!exchanged.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: exchanged.error,
          ...(exchanged.minted
            ? {
                code: exchanged.minted.code,
                recoveryCodes: exchanged.minted.recoveryCodes,
                username: exchanged.minted.username,
              }
            : {}),
        },
        { status: exchanged.status },
      );
    }
    return NextResponse.json({
      ok: true,
      ...exchanged.payload,
      introLinked: exchanged.introLinked,
      message: exchanged.message,
    });
  }

  // Free-handle check: an existing account (any kind) blocks signup.
  let existing;
  try {
    existing = await getUserSigninCodeRecord(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (existing) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is already taken` },
      { status: 409 },
    );
  }
  // A registered Registry page blocks signup too — a handle-only account
  // may never shadow a page, even one whose owner never issued a code.
  const registered = await isRegisteredPage(username);
  if (registered === null) {
    return NextResponse.json(
      { ok: false, error: "registry unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (registered) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is already taken` },
      { status: 409 },
    );
  }
  // Intro-handle protection: an unlinked intro inside its bootstrap
  // window holds its handle. The intro's owner takes the name by
  // exchanging their intro code; anyone else picks another handle.
  let introWaiting = false;
  try {
    introWaiting = await hasUnlinkedIntroForHandle(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (introWaiting) {
    return NextResponse.json(
      {
        ok: false,
        error: `the handle "${username}" has an agent intro waiting — if that's you, sign up with your intro code; if it isn't, pick another handle`,
      },
      { status: 409 },
    );
  }
  const created = await createHandleAccount(username);
  if (!created.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: created.error,
        ...(created.minted
          ? {
              code: created.minted.code,
              recoveryCodes: created.minted.recoveryCodes,
              username: created.minted.username,
            }
          : {}),
      },
      { status: created.status },
    );
  }
  return NextResponse.json({
    ok: true,
    // Shown ONCE. The client must display them and let the owner copy
    // them; there is no later retrieval path.
    ...created.payload,
  });
}
