import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import {
  getNextFeedPostNonce,
  listFeedPostRecords,
  submitFeedPost,
  toPublicFeedPost,
  type FeedPostCaller,
} from "@/lib/server/feed-posts";
import { getLikeCounts, likerKeyFor } from "@/lib/server/feed-likes";
import { getReplyCounts } from "@/lib/server/feed-post-replies";
import { enrichPublicPosts } from "@/lib/server/feed-reposts";
import { USERNAME_RE } from "@/lib/follows";

export const runtime = "nodejs";

/**
 * GET /api/feed/posts?username=<page> — public posts for a page, newest
 * first. No session needed to read. When a session is present, each
 * post also carries its like count + whether the caller liked it.
 * Response: { posts: PublicFeedPost[], nextNonce }.
 *
 * POST /api/feed/posts — create a feed post. Signed-in only
 * (wallet, code, or passkey — dual-path). Wallet sessions MUST sign
 * the post message with the page-owner key (message + signature in
 * the body); code/passkey sessions authorize via the session itself.
 * The post is a free signed off-chain message — no transaction, no
 * fee — and the response carries only the public shape: the message
 * and signature are never served back.
 */

function callerFromSession(session: {
  address: string;
  authMethod?: "wallet" | "code" | "passkey";
  username?: string;
}): FeedPostCaller {
  return {
    address: session.address,
    authMethod: session.authMethod ?? "wallet",
    username: session.username,
  };
}

export async function GET(req: NextRequest) {
  const username = (req.nextUrl.searchParams.get("username") ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    return NextResponse.json({ error: "bad username" }, { status: 400 });
  }
  // Optional session: attaches like counts + liked-by-me. A bad or
  // missing session reads as anonymous — reads are public.
  let likerKey: string | null = null;
  try {
    const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
      allowCode: true,
    });
    if (verified.ok) likerKey = likerKeyFor(callerFromSession(verified.session));
  } catch {
    likerKey = null;
  }
  try {
    const store = getKvStore();
    const records = await listFeedPostRecords(username, { store });
    const targets = records.map((r) => `feed-post:${r.id}`);
    const counts = await getLikeCounts(targets, likerKey, { store });
    // Reply counts for the returned page — one KV get per post,
    // fail-soft to zero (the same shape as the like counts above).
    const replyCounts = await getReplyCounts(
      records.map((r) => r.id),
      { store },
    ).catch(() => new Map<string, number>());
    const posts = records.map((r) => {
      const c = counts.get(`feed-post:${r.id}`);
      return toPublicFeedPost(
        r,
        { count: c?.count ?? 0, likedByMe: c?.likedByMe ?? false },
        { count: replyCounts.get(r.id) ?? 0 },
      );
    });
    // M3 enrichment: repost count/viewer state, nested original (or
    // tombstone), mention links. Fail-soft.
    const enriched = await enrichPublicPosts(posts, likerKey, { store }).catch(() => posts);
    const nextNonce = await getNextFeedPostNonce(username, { store });
    return NextResponse.json({ posts: enriched, nextNonce });
  } catch (err) {
    console.error("[feed/posts] list failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load posts right now" }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  const caller = callerFromSession(session);
  let body: {
    username?: unknown;
    text?: unknown;
    imageCid?: unknown;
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
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const isWallet = (caller.authMethod ?? "wallet") === "wallet";
  const result = await submitFeedPost(
    {
      username,
      action: "create",
      text: typeof body.text === "string" ? body.text : "",
      imageCid:
        body.imageCid === null || typeof body.imageCid === "string" ? body.imageCid : null,
      nonce: typeof body.nonce === "number" ? body.nonce : NaN,
      issuedAt: typeof body.issuedAt === "string" ? body.issuedAt : "",
      expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
      uri: typeof body.uri === "string" ? body.uri : "",
      auth: isWallet
        ? {
            kind: "wallet",
            message: typeof body.message === "string" ? body.message : "",
            signature: typeof body.signature === "string" ? body.signature : "",
          }
        : { kind: "session", session: caller },
    },
    {},
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ ok: true, post: result.publicPost, nextNonce: result.nextNonce });
}
