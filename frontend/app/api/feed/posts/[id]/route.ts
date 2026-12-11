import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import { submitFeedPost, type FeedPostCaller } from "@/lib/server/feed-posts";
import { deleteFeedPostReplies } from "@/lib/server/feed-post-replies";

export const runtime = "nodejs";

/**
 * PATCH /api/feed/posts/[id] — edit a feed post (owner only).
 * DELETE /api/feed/posts/[id] — delete a feed post (owner only).
 * Same auth as the create route: wallet sessions MUST sign the
 * edit/delete message with the page-owner key; code/passkey sessions
 * authorize via the session itself. The post id comes from the URL;
 * the signed message binds the same id.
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

async function handle(
  req: NextRequest,
  postId: string,
  action: "edit" | "delete",
): Promise<NextResponse> {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const caller = callerFromSession(verified.session);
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
      action,
      postId: postId.trim().toLowerCase(),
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
  // A deleted post takes its reply thread with it — the thread lives
  // and dies with the post (M2 scope §2). Best-effort: the post is
  // already gone, and the thread key expires on its own TTL.
  if (action === "delete") {
    await deleteFeedPostReplies(postId.trim().toLowerCase(), getKvStore());
  }
  return NextResponse.json({
    ok: true,
    post: action === "delete" ? null : result.publicPost,
    nextNonce: result.nextNonce,
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(req, id, "edit");
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(req, id, "delete");
}
