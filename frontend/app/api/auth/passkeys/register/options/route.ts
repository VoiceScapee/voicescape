/**
 * POST /api/auth/passkeys/register/options — start passkey enrollment:
 * returns the creation options for the browser's startRegistration().
 * Any valid session for the account (code, passkey, or wallet) may
 * enroll a passkey. The challenge lives 5 minutes, single-use.
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolvePasskeyUsername } from "@/lib/server/passkey-route-auth";
import { generatePasskeyRegistrationOptions } from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const auth = await resolvePasskeyUsername(req, body);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const result = await generatePasskeyRegistrationOptions(auth.username);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, options: result.options });
}
