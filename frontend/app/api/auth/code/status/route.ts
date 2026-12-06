/**
 * GET /api/auth/code/status?username=... — metadata only: does the page
 * have a live code, and which version. NEVER the code itself (it is
 * hash-only on the server and unrecoverable after issuance). Full wallet
 * session + on-chain ownership only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import { getUserSigninCodeRecord } from "@/lib/server/user-signin-codes";

export async function GET(req: NextRequest) {
  const username = req.nextUrl.searchParams.get("username");
  const owner = await verifyCodeOwner(req, username);
  if (!owner.ok) {
    return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
  }
  let record;
  try {
    record = await getUserSigninCodeRecord(owner.username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "code store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (!record) {
    return NextResponse.json({ ok: true, username: owner.username, hasCode: false });
  }
  return NextResponse.json({
    ok: true,
    username: owner.username,
    hasCode: true,
    codeId: record.codeId,
    version: record.version,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
  });
}
