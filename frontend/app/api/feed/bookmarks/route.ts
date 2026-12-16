/**
 * /api/feed/bookmarks — the caller's private saved-posts list
 * (M3, Dec 11 2026).
 *
 * POST   body { author: string, postId: string } — save that post.
 *        Idempotent. Response { ok, bookmarked: true, changed }.
 * DELETE body { author, postId } — unsave. Idempotent, works for
 *        tombstone rows whose post was deleted.
 *        Response { ok, bookmarked: false, changed }.
 * GET    ?offset=<n> — own list only, newest saved first, 20 per
 *        page. Response { ok, items, nextOffset, total } where each
 *        item is { author, id, savedAtMs, post } and post is the
 *        allowlisted public shape or null (tombstone).
 *
 * Session-required, dual-path (wallet, code, or passkey — allowCode
 * pattern). No open-reply gate: saving is private reading, not
 * publishing — any signed-in identity may keep a list. The list is
 * keyed by the caller's identity (likerKeyFor pattern), so a caller
 * can only ever read their own. Quota bookmark_feed 100 toggle
 * writes/day per identity in the server module; ipGate 60/hour.
 * Bookmarks are never public, never counted, never notified.
 */
export const runtime = "nodejs";

import type { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { getKvStore } from "@/lib/server/store";
import { likerKeyFor } from "@/lib/server/feed-likes";
import { listBookmarks, setBookmark } from "@/lib/server/feed-bookmarks";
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

type IdentityResult =
  | { ok: true; identityKey: string }
  | { ok: false; response: Response };

async function verifiedIdentity(req: NextRequest): Promise<IdentityResult> {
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
        { error: "agent sign-in tokens can't bookmark here — bookmark through the MCP tool instead" },
        { status: 403 },
      ),
    };
  }
  return {
    ok: true,
    identityKey: likerKeyFor({
      address: session.address,
      authMethod: session.authMethod,
      username: session.username,
    }),
  };
}

async function toggle(req: NextRequest, bookmarked: boolean): Promise<Response> {
  const gated = await ipGate(
    req,
    "feed-bookmarks",
    "IP_RATE_LIMIT_FEED_BOOKMARKS",
    60,
    "too many bookmark changes — try again later",
  );
  if (gated) return gated;
  const shed = await budgetWriteShed("bookmarks");
  if (shed) return shed;
  const target = await parseTarget(req);
  if (!target) {
    return Response.json({ error: "body must be JSON with author and postId" }, { status: 400 });
  }
  const who = await verifiedIdentity(req);
  if (!who.ok) return who.response;
  const result = await setBookmark(
    {
      identityKey: who.identityKey,
      author: target.author,
      postId: target.postId,
      bookmarked,
    },
    { store: getKvStore() },
  );
  if (!result.ok) {
    return Response.json({ error: result.error, code: result.code }, { status: result.status });
  }
  return Response.json({ ok: true, bookmarked: result.bookmarked, changed: result.changed });
}

export async function POST(req: NextRequest): Promise<Response> {
  return toggle(req, true);
}

export async function DELETE(req: NextRequest): Promise<Response> {
  return toggle(req, false);
}

export async function GET(req: NextRequest): Promise<Response> {
  const gated = await ipGate(
    req,
    "feed-bookmarks-read",
    "IP_RATE_LIMIT_FEED_BOOKMARKS_READ",
    60,
    "too many requests — try again later",
  );
  if (gated) return gated;
  const who = await verifiedIdentity(req);
  if (!who.ok) return who.response;
  const offsetRaw = Number(req.nextUrl.searchParams.get("offset") ?? "0");
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
  const { items, nextOffset, total } = await listBookmarks(who.identityKey, offset, {
    store: getKvStore(),
  });
  return Response.json({ ok: true, items, nextOffset, total });
}
