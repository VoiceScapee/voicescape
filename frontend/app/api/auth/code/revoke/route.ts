/**
 * POST /api/auth/code/revoke — permanently delete the page's sign-in
 * code. Every token minted from it fails closed immediately. The page
 * keeps its on-chain registration and its wallet sign-in; only the code
 * path dies. Full wallet session + on-chain ownership only.
 * Idempotent: revoking a page with no code returns revoked:false.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import { revokeUserSigninCode } from "@/lib/server/user-signin-codes";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const owner = await verifyCodeOwner(req, (body as Record<string, unknown>)?.username);
  if (!owner.ok) {
    return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
  }
  let revoked: boolean;
  try {
    revoked = await revokeUserSigninCode(owner.username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "code store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: true, username: owner.username, revoked });
}
