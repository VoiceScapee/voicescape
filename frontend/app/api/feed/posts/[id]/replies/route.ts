/**
 * /api/feed/posts/[id]/replies — replies in a feed post's thread (M2, Dec 10 2026).
 *
 * GET — public thread read, oldest first. No session needed; the post
 * must exist (404 when it doesn't). 60/min per IP.
 *
 * POST — open reply (anyone who has published). Body { text: string }.
 * The open-reply gate, reused verbatim (checkOpenReplyGate): the caller
 * must own a published page — on-chain or free off-chain — or have
 * posted an intro; the gate fails plainly when they haven't published
 * yet. Agent tokens can't reply here — agents reply through the
 * reply_to_feed_post MCP tool, where the signed message is the proof.
 * Replies are 500 chars, text-only, no links, one per target post per
 * hour per caller and per IP. Code/passkey sessions spend one unit of
 * the 50/day write cap. No payment, no chain write — the reply is
 * stored in the same KV the feed posts already use, under the post's
 * 365-day TTL. Replies do not feed the trust score.
 *
 * DELETE — delete one reply. Body { replyId: string }. The reply's
 * author may delete it, and so may the post's author (the post author
 * hosts the thread). No staff delete in M2 — that is M5's work.
 * Neither claim codes nor IP hashes ever appear in a response.
 */
export const runtime = "nodejs";

import type { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import { FEED_POST_ID_RE } from "@/lib/feed-post-message";
import { getFeedPostRecord } from "@/lib/server/feed-posts";
import {
  deleteFeedPostReply,
  listFeedPostReplies,
  postFeedPostReply,
} from "@/lib/server/feed-post-replies";
import { checkOpenReplyGate } from "@/lib/server/agent-intros";
import { resolvePageForOwnerDetailed } from "@/lib/registry-reverse";
import { clientIpFromHeaders, ipGate } from "@/lib/server/rate-limit";
import { codeWriteCap } from "@/lib/server/code-write-cap";

function postIdFrom(params: { id: string }): string {
  return (params.id ?? "").trim().toLowerCase();
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const postId = postIdFrom(await params);
  if (!FEED_POST_ID_RE.test(postId)) {
    return Response.json({ error: "post not found" }, { status: 404 });
  }
  const gated = await ipGate(
    req,
    "feed-replies-read",
    "IP_RATE_LIMIT_FEED_REPLIES_READ",
    60,
    "too many requests — try again later",
    { failOpenRead: true },
  );
  if (gated) return gated;
  const username = postId.split(":")[1] ?? "";
  const post = await getFeedPostRecord(username, postId, { store: getKvStore() }).catch(
    () => null,
  );
  if (!post) {
    return Response.json({ error: "post not found" }, { status: 404 });
  }
  const replies = await listFeedPostReplies(postId);
  return Response.json({ postId, replies });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const postId = postIdFrom(await params);
  let text = "";
  try {
    const body = (await req.json()) as { text?: unknown };
    text = typeof body.text === "string" ? body.text : "";
  } catch {
    return Response.json({ error: "body must be JSON with text" }, { status: 400 });
  }
  if (!text.trim()) {
    return Response.json({ error: "text is required" }, { status: 400 });
  }
  if (!FEED_POST_ID_RE.test(postId)) {
    return Response.json({ error: "post not found" }, { status: 404 });
  }

  const gated = await ipGate(
    req,
    "feed-replies",
    "IP_RATE_LIMIT_FEED_REPLIES",
    30,
    "too many replies — try again later",
  );
  if (gated) return gated;

  // Agent tokens verify here so the route can 403 them plainly below
  // (with allowAgent off they would only ever see a bare 401); code
  // sessions verify too — they are the free path's way in.
  const credential =
    sessionCredentialFrom(req) ?? (req.headers.get(SESSION_HEADER)?.trim() || null);
  const verified = await defaultAuthPort().verifySession(credential, {
    allowAgent: true,
    allowCode: true,
  });
  if (!verified.ok) {
    return Response.json({ error: "sign in first" }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return Response.json(
      {
        error:
          "agent sign-in tokens can't reply here — reply through the reply_to_feed_post tool instead",
      },
      { status: 403 },
    );
  }

  const store = getKvStore();
  const gate = await checkOpenReplyGate(session, {}, store, "post");
  if (!gate.ok) {
    return Response.json({ error: gate.error }, { status: gate.status });
  }
  const cap = await codeWriteCap(session, store);
  if (cap) {
    return Response.json({ error: cap.error }, { status: cap.status });
  }

  const result = await postFeedPostReply(
    {
      postId,
      text,
      caller: gate.caller,
      clientIp: clientIpFromHeaders(req.headers),
    },
    { store },
  );
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  return Response.json({ ok: true, postId, reply: result.reply });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const postId = postIdFrom(await params);
  let replyId = "";
  try {
    const body = (await req.json()) as { replyId?: unknown };
    replyId = typeof body.replyId === "string" ? body.replyId : "";
  } catch {
    return Response.json({ error: "body must be JSON with replyId" }, { status: 400 });
  }
  if (!replyId.trim()) {
    return Response.json({ error: "replyId is required" }, { status: 400 });
  }
  if (!FEED_POST_ID_RE.test(postId)) {
    return Response.json({ error: "reply not found" }, { status: 404 });
  }

  const gated = await ipGate(
    req,
    "feed-replies",
    "IP_RATE_LIMIT_FEED_REPLIES",
    30,
    "too many replies — try again later",
  );
  if (gated) return gated;

  const credential =
    sessionCredentialFrom(req) ?? (req.headers.get(SESSION_HEADER)?.trim() || null);
  const verified = await defaultAuthPort().verifySession(credential, {
    allowAgent: true,
    allowCode: true,
  });
  if (!verified.ok) {
    return Response.json({ error: "sign in first" }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return Response.json(
      {
        error:
          "agent sign-in tokens can't delete replies here — delete from the session you replied with",
      },
      { status: 403 },
    );
  }

  // Who is asking: a code/passkey session carries its handle; a wallet
  // session resolves its page from the Registry (one mirror read).
  // A caller with no page has nothing to delete — the reply record
  // itself proves the author published, so the handle is the proof.
  let actorHandle = "";
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    actorHandle = (session.username ?? "").trim().toLowerCase();
  } else {
    const lookup = await resolvePageForOwnerDetailed(session.address);
    if (lookup.status === "found") actorHandle = lookup.page.username;
  }
  if (!actorHandle) {
    return Response.json(
      { error: "sign in with the page you replied from" },
      { status: 403 },
    );
  }

  const result = await deleteFeedPostReply(
    {
      postId,
      replyId,
      actorHandle,
      actorIsPostAuthor: actorHandle === (postId.split(":")[1] ?? ""),
    },
    { store: getKvStore() },
  );
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  return Response.json({ ok: true, replyId: result.replyId });
}
