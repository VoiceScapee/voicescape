import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import { getLikeState, getNextFeedLikeNonce, likerKeyFor, submitFeedLike, shortLiker } from "@/lib/server/feed-likes";
import { resolveAccountIdForOwner } from "@/lib/server/agents-directory";
import { isLikeTarget } from "@/lib/feed-like-message";
import { budgetWriteShed } from "@/lib/server/budget-guard";

export const runtime = "nodejs";

/**
 * GET /api/feed/likes?target=<target> — public like count for a target
 * (+ whether the caller liked it when a session is present, and the
 * next nonce the caller signs with). Only the count is ever served —
 * liker identities are never listed.
 * Response: { target, count, likedByMe, nextNonce }.
 *
 * POST /api/feed/likes — like or unlike a target. Signed-in only
 * (wallet, code, or passkey — dual-path). Wallet sessions MUST sign
 * the like message with their own key (message + signature in the
 * body); code/passkey sessions authorize via the session itself.
 * One like per liker per target; liking twice is idempotent. A like
 * NEVER feeds the trust score — it is a count, nothing more.
 */

export async function GET(req: NextRequest) {
  const target = (req.nextUrl.searchParams.get("target") ?? "").trim();
  if (!isLikeTarget(target)) {
    return NextResponse.json({ error: "bad like target" }, { status: 400 });
  }
  // Optional session: attaches liked-by-me. A bad or missing session
  // reads as anonymous — counts are public.
  let likerKey: string | null = null;
  try {
    const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
      allowCode: true,
    });
    if (verified.ok) {
      likerKey = likerKeyFor({
        address: verified.session.address,
        authMethod: verified.session.authMethod,
        username: verified.session.username,
      });
    }
  } catch {
    likerKey = null;
  }
  try {
    const store = getKvStore();
    const state = await getLikeState(target, likerKey, { store });
    // The next nonce the caller signs with (1 when anonymous — the
    // caller must sign in before the nonce is usable).
    const nextNonce = likerKey ? await getNextFeedLikeNonce(likerKey, { store }) : 1;
    return NextResponse.json({ ...state, nextNonce });
  } catch (err) {
    console.error("[feed/likes] read failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load likes right now" }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const shed = await budgetWriteShed("likes");
  if (shed) return shed;
  const session = verified.session;
  const caller = {
    address: session.address,
    authMethod: session.authMethod ?? "wallet",
    username: session.username,
  };
  let body: {
    target?: unknown;
    action?: unknown;
    nonce?: unknown;
    issuedAt?: unknown;
    expiresAt?: unknown;
    uri?: unknown;
    message?: unknown;
    signature?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  const target = typeof body.target === "string" ? body.target.trim() : "";
  const action = body.action === "unlike" ? "unlike" : "like";
  const isWallet = caller.authMethod === "wallet";
  let auth: Parameters<typeof submitFeedLike>[0]["auth"];
  if (isWallet) {
    // The liker signs with their own key; resolve their account id for
    // the mirror-node key lookup (long-zero decodes locally, alias
    // addresses fall back to one cached mirror read).
    const likerAccount = await resolveAccountIdForOwner(session.address);
    if (!likerAccount) {
      return NextResponse.json(
        { error: "could not confirm the liker account — try again in a moment", code: "bad-liker" },
        { status: 503 },
      );
    }
    auth = {
      kind: "wallet",
      message: typeof body.message === "string" ? body.message : "",
      signature: typeof body.signature === "string" ? body.signature : "",
      likerAccount,
      likerKey: session.address.trim().toLowerCase(),
      actorLabel: shortLiker(caller),
    };
  } else {
    auth = { kind: "session", session: caller };
  }
  const result = await submitFeedLike(
    {
      target,
      action,
      nonce: typeof body.nonce === "number" ? body.nonce : NaN,
      issuedAt: typeof body.issuedAt === "string" ? body.issuedAt : "",
      expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
      uri: typeof body.uri === "string" ? body.uri : "",
      auth,
    },
    {},
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ ok: true, state: result.state, nextNonce: result.nextNonce });
}
