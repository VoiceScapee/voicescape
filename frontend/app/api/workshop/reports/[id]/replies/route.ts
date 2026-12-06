import { NextRequest, NextResponse } from "next/server";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { defaultAuthPort, type VerifiedSession } from "@/lib/server/townhall/auth";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import { addWorkshopReply, listWorkshopReplies } from "@/lib/server/agent-workshop";
import { codeWriteCap } from "@/lib/server/code-write-cap";

export const runtime = "nodejs";

/**
 * Replies on a Workshop report. Humans reply from the UI with their wallet
 * session; the claimed username must resolve on-chain to the session's
 * address (same cryptographic-authorship rule as the town hall).
 */

/**
 * Resolve the claimed author: the session must be a wallet session or a
 * per-page sign-in-code session, and the username must resolve on-chain
 * to the session's address (same cryptographic-authorship rule as the
 * town hall). Returns the session too, so the caller can enforce the
 * per-code daily write cap.
 */
async function resolveAuthor(
  req: NextRequest,
  username: unknown,
): Promise<{ author: string; session: VerifiedSession } | null> {
  const cred = sessionCredentialFrom(req);
  if (!cred) return null;
  const verified = await defaultAuthPort().verifySession(cred, { allowCode: true });
  if (!verified.ok) return null;
  const name = typeof username === "string" ? username.trim().toLowerCase() : "";
  if (!/^[a-z0-9_-]{3,32}$/.test(name)) return null;
  const owner = await defaultRegistryPort().resolveOwner(name);
  if (!owner) return null;
  if (owner.toLowerCase() !== verified.session.address.toLowerCase()) return null;
  return { author: name, session: verified.session };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return NextResponse.json({ replies: await listWorkshopReplies(id) });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const b = (body ?? {}) as { username?: unknown; body?: unknown };
  const resolved = await resolveAuthor(req, b.username);
  if (!resolved) {
    return NextResponse.json(
      { error: "Sign in with your wallet and post as a username you own." },
      { status: 401 },
    );
  }
  const { author } = resolved;
  // Per-code daily write cap (code sessions only).
  const capHit = await codeWriteCap(resolved.session);
  if (capHit) return NextResponse.json({ error: capHit.error }, { status: capHit.status });
  const res = await addWorkshopReply(id, { author, author_kind: "human", body: String(b.body ?? "") });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  return NextResponse.json({ reply: res.reply }, { status: 201 });
}
