/**
 * POST /api/auth/passkeys/register/verify — finish passkey enrollment:
 * verifies the attestation response against the stored challenge and
 * stores the public key + credential ID. The server never sees a
 * private key — only the public key is stored.
 *
 * Body: { response: RegistrationResponseJSON, label?: string }.
 * The session client historically sent the same payload under
 * `attestationResponse`; both field names are accepted.
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolvePasskeyUsername } from "@/lib/server/passkey-route-auth";
import { verifyPasskeyRegistration } from "@/lib/server/account-passkeys";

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
  const response =
    (body as Record<string, unknown>)?.response ?? (body as Record<string, unknown>)?.attestationResponse;
  if (!response || typeof response !== "object") {
    return NextResponse.json({ ok: false, error: "a passkey registration response is required" }, { status: 400 });
  }
  const label = (body as Record<string, unknown>)?.label;
  const result = await verifyPasskeyRegistration(
    auth.username,
    response as Parameters<typeof verifyPasskeyRegistration>[1],
    { label: typeof label === "string" ? label : undefined },
  );
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    credentialId: result.credentialId,
    label: result.label,
    passkeyCount: result.passkeyCount,
  });
}
