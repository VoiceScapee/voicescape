import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  getSignedPageUpdate,
  submitSignedPageUpdate,
} from "@/lib/server/signed-page-updates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

/**
 * Signed off-chain page updates.
 *
 * GET  /api/pages/:username/signed-update — the latest accepted signed
 *      update for a page (404 with nextNonce when there is none).
 * POST /api/pages/:username/signed-update — verify + store a signed
 *      update. No session, no login token: the signature IS the
 *      authorization — it must verify against the page owner's
 *      registered wallet key (see lib/server/signed-page-updates.ts).
 *      IP-gated like the keyless-agent finalize route.
 *
 * A signed update costs nobody gas and carries no on-chain receipt:
 * the on-chain Registry record stays the source of truth for identity
 * and the fallback content pointer, and a later on-chain updatePage
 * retires any signed update built on the old pointer.
 */

async function pathUsername(context: { params: Promise<{ username: string }> }): Promise<string | null> {
  const { username: raw } = await context.params;
  const username = (raw ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return null;
  return username;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ username: string }> },
): Promise<NextResponse> {
  const username = await pathUsername(context);
  if (!username) {
    return NextResponse.json({ error: "unknown page" }, { status: 404 });
  }
  const record = await getSignedPageUpdate(username);
  if (!record) {
    return NextResponse.json({ found: false, nextNonce: 1 }, { status: 404 });
  }
  return NextResponse.json({
    found: true,
    username: record.username,
    cid: record.cid,
    baseCid: record.baseCid,
    nonce: record.nonce,
    updatedAtMs: record.updatedAtMs,
    nextNonce: record.nonce + 1,
    source: "signed" as const,
    // Verification fields — public data, and the point of the mark: a
    // visitor can take the message + signature + the owner's public key
    // (mirror node) and confirm the owner signed this content
    // themselves, without trusting the dapp's word for it.
    signerAccountId: record.signerAccountId,
    signature: record.signature,
    message: record.message,
    expiresAtMs: record.expiresAtMs,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ username: string }> },
): Promise<NextResponse> {
  const username = await pathUsername(context);
  if (!username) {
    return NextResponse.json({ error: "unknown page" }, { status: 404 });
  }
  const gated = await ipGate(
    req,
    "signed-page-update-submit",
    "SIGNED_PAGE_UPDATE_SUBMIT_IP_LIMIT",
    20,
    "too many page updates from this address — try again later",
  );
  if (gated) return gated;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "request body must be JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "request body must be a JSON object" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  if (typeof b.username === "string" && b.username.trim().toLowerCase() !== username) {
    return NextResponse.json(
      { error: "username in the body does not match the page" },
      { status: 400 },
    );
  }
  const input = {
    username,
    cid: typeof b.cid === "string" ? b.cid : "",
    baseCid: typeof b.baseCid === "string" ? b.baseCid : "",
    nonce: typeof b.nonce === "number" ? b.nonce : 0,
    issuedAt: typeof b.issuedAt === "string" ? b.issuedAt : "",
    expiresAt: typeof b.expiresAt === "string" ? b.expiresAt : "",
    uri: typeof b.uri === "string" ? b.uri : "",
    message: typeof b.message === "string" ? b.message : "",
    signature: typeof b.signature === "string" ? b.signature : "",
  };
  const result = await submitSignedPageUpdate(input);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }
  return NextResponse.json(
    {
      ok: true,
      replayed: result.replayed,
      username: result.record.username,
      cid: result.record.cid,
      baseCid: result.record.baseCid,
      nonce: result.record.nonce,
      updatedAtMs: result.record.updatedAtMs,
      nextNonce: result.record.nonce + 1,
      source: "signed" as const,
    },
    { status: result.replayed ? 200 : 201 },
  );
}
