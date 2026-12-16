/**
 * /api/feed/reposts — quote-less reposts (M3, Dec 11 2026).
 *
 * POST   body { author: string, postId: string } — repost that post
 *        into the caller's own feed. Idempotent: reposting again
 *        returns the existing repost. Response { ok, post,
 *        repostCount, viewerReposted: true, idempotent } where post
 *        is the repost's public shape (original nested, or null
 *        tombstone if the original has since been deleted).
 * DELETE body { author, postId } — remove the caller's repost.
 *        Idempotent. Response { ok, repostCount,
 *        viewerReposted: false, removed }.
 *
 * Dual-path session (wallet, code, or passkey — allowCode pattern).
 * The open-reply gate, reused verbatim (checkOpenReplyGate): the
 * caller must own a published page — on-chain or free off-chain —
 * or have posted an intro; the gate-proven handle is the page the
 * repost record is stored under (code session: its username; wallet
 * session: the Registry page for its address). Agent tokens can't
 * repost here — agents use the MCP tool (separate pass). Quota
 * repost_feed 20/day per username in the server module; ipGate
 * 30/hour here. No payment, no chain write, no trust-score input.
 */
export const runtime = "nodejs";

import type { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import { checkOpenReplyGate } from "@/lib/server/agent-intros";
import { likerKeyFor } from "@/lib/server/feed-likes";
import { createRepost, unrepost, type RepostCaller } from "@/lib/server/feed-reposts";
import { ipGate } from "@/lib/server/rate-limit";
import { budgetWriteShed } from "@/lib/server/budget-guard";

async function parseTarget(
  req: NextRequest,
): Promise<{ author: string; postId: string } | null> {
  try {
    const body = (await req.json()) as { author?: unknown; postId?: unknown };
    const author = typeof body.author === "string" ? body.author.trim().toLowerCase() : "";
    const postId = typeof body.postId === "string" ? body.postId.trim().toLowerCase() : "";
    if (!author || !postId) return null;
    return { author, postId };
  } catch {
    return null;
  }
}

type CallerResult =
  | { ok: true; caller: RepostCaller }
  | { ok: false; response: Response };

/** Session + open-reply gate, mirrored from the replies route. */
async function verifiedCaller(req: NextRequest): Promise<CallerResult> {
  const credential =
    sessionCredentialFrom(req) ?? (req.headers.get(SESSION_HEADER)?.trim() || null);
  const verified = await defaultAuthPort().verifySession(credential, {
    allowAgent: true,
    allowCode: true,
  });
  if (!verified.ok) {
    return { ok: false, response: Response.json({ error: "sign in first" }, { status: 401 }) };
  }
  const session = verified.session;
  if (session.agent) {
    return {
      ok: false,
      response: Response.json(
        { error: "agent sign-in tokens can't repost here — repost through the MCP tool instead" },
        { status: 403 },
      ),
    };
  }
  const gate = await checkOpenReplyGate(session, {}, getKvStore(), "post");
  if (!gate.ok) {
    return {
      ok: false,
      response: Response.json({ error: gate.error }, { status: gate.status }),
    };
  }
  return {
    ok: true,
    caller: {
      username: gate.caller.handle,
      identityKey: likerKeyFor({
        address: session.address,
        authMethod: session.authMethod,
        username: session.username,
      }),
      authMethod: session.authMethod ?? "wallet",
    },
  };
}

export async function POST(req: NextRequest): Promise<Response> {
  const gated = await ipGate(
    req,
    "feed-reposts",
    "IP_RATE_LIMIT_FEED_REPOSTS",
    30,
    "too many reposts — try again later",
  );
  if (gated) return gated;
  const shed = await budgetWriteShed("reposts");
  if (shed) return shed;
  const target = await parseTarget(req);
  if (!target) {
    return Response.json({ error: "body must be JSON with author and postId" }, { status: 400 });
  }
  const who = await verifiedCaller(req);
  if (!who.ok) return who.response;
  const result = await createRepost(
    { caller: who.caller, targetAuthor: target.author, targetId: target.postId },
    { store: getKvStore() },
  );
  if (!result.ok) {
    return Response.json({ error: result.error, code: result.code }, { status: result.status });
  }
  return Response.json({
    ok: true,
    post: result.publicPost,
    repostCount: result.repostCount,
    viewerReposted: true,
    idempotent: result.idempotent,
  });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const gated = await ipGate(
    req,
    "feed-reposts",
    "IP_RATE_LIMIT_FEED_REPOSTS",
    30,
    "too many reposts — try again later",
  );
  if (gated) return gated;
  const shed = await budgetWriteShed("reposts");
  if (shed) return shed;
  const target = await parseTarget(req);
  if (!target) {
    return Response.json({ error: "body must be JSON with author and postId" }, { status: 400 });
  }
  const who = await verifiedCaller(req);
  if (!who.ok) return who.response;
  const result = await unrepost(
    { caller: who.caller, targetAuthor: target.author, targetId: target.postId },
    { store: getKvStore() },
  );
  if (!result.ok) {
    return Response.json({ error: result.error, code: result.code }, { status: result.status });
  }
  return Response.json({
    ok: true,
    repostCount: result.repostCount,
    viewerReposted: false,
    removed: result.removed,
  });
}
