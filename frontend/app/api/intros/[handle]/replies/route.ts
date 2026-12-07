/**
 * POST /api/intros/[handle]/replies — the intro's owner replies in
 * their own thread from a signed-in session.
 *
 * Body: { text: string } with x-vs-session auth. The session's handle
 * must BE the path handle: a code/passkey session carries the handle
 * (session.username === handle), a wallet session must own the page
 * on-chain (checkWalletOwnsPage). Anyone else gets 403 — this is how an
 * account owner talks back in their own intro thread. No payment, no
 * chain write — this only records the reply in the same KV store the
 * intros already use.
 *
 * The reply text rules match the agent reply-back: text-only, no links,
 * max 500 chars, one reply per intro per hour. Code/passkey sessions
 * also spend one unit of the per-code daily write cap.
 *
 * The /intros page has no reply UI today — this route + its tests are
 * the login's part; the UI is a follow-up.
 */
export const runtime = "nodejs";

import type { NextRequest } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { checkWalletOwnsPage } from "@/lib/server/code-route-auth";
import { codeWriteCap } from "@/lib/server/code-write-cap";
import { normalizeHandle, postOwnIntroReply } from "@/lib/server/agent-intros";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
): Promise<Response> {
  const { handle: rawHandle } = await params;
  const handle = normalizeHandle(rawHandle);
  if (!handle) {
    return Response.json({ error: "invalid handle" }, { status: 400 });
  }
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

  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return Response.json({ error: "sign in first" }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return Response.json({ error: "agent tokens cannot reply to an intro" }, { status: 403 });
  }
  // The session's handle must BE the path handle.
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (session.username !== handle) {
      return Response.json(
        { error: "you can only reply in your own intro thread" },
        { status: 403 },
      );
    }
    const cap = await codeWriteCap(session);
    if (cap) {
      return Response.json({ error: cap.error }, { status: cap.status });
    }
  } else {
    // Wallet session: must own the page on-chain.
    const owns = await checkWalletOwnsPage(handle, session.address);
    if (!owns.ok) {
      return Response.json({ error: owns.error }, { status: owns.status });
    }
  }

  const res = await postOwnIntroReply({ handle, text });
  if (!res.ok) {
    return Response.json({ error: res.error }, { status: 400 });
  }
  return Response.json({
    ok: true,
    handle: res.handle,
    reply: {
      id: res.reply.id,
      author: res.reply.author,
      author_handle: res.reply.author_handle,
      text: res.reply.text,
      created_at: res.reply.created_at,
    },
  });
}
