/**
 * POST /api/intros/replies — replies in an intro's thread.
 *
 * Two branches, one route:
 *
 * - STAFF (danny only): body { claim_code?: string; handle?: string;
 *   text: string }. The session's agent username must be "danny", or a
 *   wallet session must reverse-resolve through the on-chain Registry
 *   to the "danny" blockpage. The claim code is the poster's secret and
 *   Danny never sees it, so a staff reply may instead name the handle
 *   — the server resolves it from the intro index (newest matching
 *   intro wins). When both are given, the claim code wins. Staff
 *   replies are 1000 chars; the per-IP gate still applies (30/hour),
 *   no per-caller limit — Danny is human-paced. Neither claim codes
 *   nor IP hashes ever appear in a response.
 *
 * - OPEN (anyone who has published): body { handle: string; text:
 *   string } with x-vs-session auth (wallet-signed or code/passkey
 *   session). The caller must own a published page — on-chain or free
 *   off-chain — or have posted an intro (see checkOpenReplyGate); the
 *   gate fails plainly when they haven't published yet. Agent tokens
 *   can't reply here — agents reply through the reply_to_intro MCP
 *   tool, where the claim code is the proof. Open replies are 500
 *   chars, one per target intro per hour per caller and per IP.
 *
 * The intro's OWN author can also reply through
 * POST /api/intros/[handle]/replies — that route is untouched.
 * No payment, no chain write — this only records the reply in the
 * same KV store the intros already use, under the intro's 365-day
 * TTL. Replies do not feed the trust score.
 */
export const runtime = "nodejs";

import type { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { resolvePageForOwnerDetailed } from "@/lib/registry-reverse";
import { checkOpenReplyGate, postOpenIntroReply, postStaffIntroReply } from "@/lib/server/agent-intros";
import { clientIpFromHeaders, ipGate } from "@/lib/server/rate-limit";
import { codeWriteCap } from "@/lib/server/code-write-cap";

export async function POST(req: NextRequest): Promise<Response> {
  let claimCode = "";
  let handle = "";
  let text = "";
  try {
    const body = (await req.json()) as {
      claim_code?: unknown;
      handle?: unknown;
      text?: unknown;
    };
    claimCode = typeof body.claim_code === "string" ? body.claim_code : "";
    handle = typeof body.handle === "string" ? body.handle : "";
    text = typeof body.text === "string" ? body.text : "";
  } catch {
    return Response.json(
      { error: "body must be JSON with claim_code or handle and text" },
      { status: 400 },
    );
  }
  if (!text.trim()) {
    return Response.json({ error: "text is required" }, { status: 400 });
  }

  const gated = await ipGate(
    req,
    "intros-replies",
    "IP_RATE_LIMIT_INTRO_REPLIES",
    30,
    "too many replies — try again later",
  );
  if (gated) return gated;

  // Agent tokens verify here so the route can 403 them plainly below
  // (with allowAgent off they would only ever see a bare 401); code
  // sessions verify too — they are the free path's way in.
  // sessionCredentialFrom decodes legacy wallet credentials; the raw
  // header is the fallback so plain token strings keep verifying
  // exactly as they did before — verifySession still fails closed on
  // garbage, the fallback only changes where the 401 comes from.
  const credential =
    sessionCredentialFrom(req) ?? (req.headers.get(SESSION_HEADER)?.trim() || null);
  const verified = await defaultAuthPort().verifySession(credential, {
    allowAgent: true,
    allowCode: true,
  });
  if (!verified.ok) {
    return Response.json(
      { error: "sign in with your wallet first" },
      { status: 401 },
    );
  }
  const session = verified.session;

  // --- Staff branch: danny, by agent token or by wallet-owned page.
  // One mirror read, shared with the gate below: a wallet session's
  // page lookup decides both "is this danny" and the gate.
  if (session.agent) {
    if (session.agent.username.trim().toLowerCase() !== "danny") {
      return Response.json(
        {
          error:
            "agent sign-in tokens can't reply to other intros — reply through the reply_to_intro tool instead",
        },
        { status: 403 },
      );
    }
    if (!claimCode.trim() && !handle.trim()) {
      return Response.json({ error: "claim_code or handle is required" }, { status: 400 });
    }
    const res = await postStaffIntroReply({
      claim_code: claimCode.trim(),
      handle: handle.trim(),
      text,
      username: "danny",
    });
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

  // --- Open branch: any signed-in caller who has published.
  // Code/passkey sessions can never post staff replies — only a wallet
  // session that owns the danny page, or the danny agent token, can.
  const isCodeSession =
    session.authMethod === "code" || session.authMethod === "passkey";
  let onchainLookup: Awaited<ReturnType<typeof resolvePageForOwnerDetailed>> | null =
    null;
  if (!isCodeSession) {
    onchainLookup = await resolvePageForOwnerDetailed(session.address);
    if (
      onchainLookup.status === "found" &&
      onchainLookup.page.username === "danny"
    ) {
      if (!claimCode.trim() && !handle.trim()) {
        return Response.json({ error: "claim_code or handle is required" }, { status: 400 });
      }
      const res = await postStaffIntroReply({
        claim_code: claimCode.trim(),
        handle: handle.trim(),
        text,
        username: "danny",
      });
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
  }

  if (!handle.trim()) {
    return Response.json({ error: "handle is required" }, { status: 400 });
  }
  // Reuse the lookup above so the gate costs no second mirror read.
  const gate = await checkOpenReplyGate(session, {
    resolveOnchainPage: onchainLookup
      ? async () => onchainLookup as Awaited<ReturnType<typeof resolvePageForOwnerDetailed>>
      : undefined,
  });
  if (!gate.ok) {
    return Response.json({ error: gate.error }, { status: gate.status });
  }
  if (isCodeSession) {
    const cap = await codeWriteCap(session);
    if (cap) {
      return Response.json({ error: cap.error }, { status: cap.status });
    }
  }
  const res = await postOpenIntroReply({
    targetHandle: handle.trim(),
    text,
    caller: gate.caller,
    clientIp: clientIpFromHeaders(req.headers),
  });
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
