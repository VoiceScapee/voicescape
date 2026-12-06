/**
 * POST /api/auth/code/rotate — replace the page's sign-in code with a
 * fresh one. Same shape as /issue (issue rotates when a code already
 * exists); a dedicated route so the UI can say "Rotate" plainly.
 * Full wallet session + on-chain ownership only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import { mintUserSigninCode } from "@/lib/server/user-signin-codes";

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
  let minted;
  try {
    minted = await mintUserSigninCode(owner.username, owner.ownerAddress);
  } catch {
    return NextResponse.json(
      { ok: false, error: "code store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({
    ok: true,
    code: minted.code,
    username: owner.username,
    codeId: minted.record.codeId,
    version: minted.record.version,
    rotated: minted.rotated,
  });
}
