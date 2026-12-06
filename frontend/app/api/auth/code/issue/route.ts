/**
 * POST /api/auth/code/issue — mint (or rotate) the per-page sign-in code
 * for `username`. Full wallet session only; the wallet must own the
 * username on-chain (see lib/server/code-route-auth.ts). The raw code is
 * returned ONCE in this response — it is never stored, never logged, and
 * never retrievable again. Issuing a second code ROTATES: the old hash is
 * deleted and every token minted from it fails closed.
 *
 * One active code per page — issuing never stacks.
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
    // Shown ONCE. The client must display it and let the owner copy it;
    // there is no later retrieval path.
    code: minted.code,
    username: owner.username,
    codeId: minted.record.codeId,
    version: minted.record.version,
    rotated: minted.rotated,
  });
}
