/**
 * POST /api/auth/passkeys/authenticate/options — start passkey sign-in:
 * returns the request options for the browser's startAuthentication().
 * No session needed — the handle is in the body. The challenge lives
 * 5 minutes, single-use.
 */
import { NextResponse, type NextRequest } from "next/server";
import { generatePasskeyAuthenticationOptions } from "@/lib/server/account-passkeys";
import { normalizeUsername } from "@/lib/server/user-signin-codes";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const username = normalizeUsername((body as Record<string, unknown>)?.username);
  if (!username) {
    return NextResponse.json({ ok: false, error: "invalid username" }, { status: 400 });
  }
  const result = await generatePasskeyAuthenticationOptions(username);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, options: result.options });
}
