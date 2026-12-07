/**
 * POST /api/auth/passkeys/remove — remove one registered passkey.
 * Removing the last passkey leaves the code as the daily credential —
 * the account is never left credential-less by this call (the code +
 * recovery codes remain). Tokens minted from the removed credential
 * stop verifying immediately.
 *
 * Body: { credentialId, username? } (username only for wallet sessions).
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolvePasskeyUsername } from "@/lib/server/passkey-route-auth";
import { removePasskeyCredential } from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const auth = await resolvePasskeyUsername(req, body);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const credentialId = (body as Record<string, unknown>)?.credentialId;
  if (typeof credentialId !== "string" || !credentialId) {
    return NextResponse.json({ ok: false, error: "a credential id is required" }, { status: 400 });
  }
  const removed = await removePasskeyCredential(auth.username, credentialId);
  if (!removed) {
    return NextResponse.json({ ok: false, error: "no such passkey for this handle" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, username: auth.username, credentialId });
}
