/**
 * GET /api/auth/code/account — the account's own dashboard facts: kind,
 * wallet binding, passkey count, recovery codes remaining, and the last
 * 10 audit entries. Read-only; nothing here is a credential.
 *
 * The handle comes from the session for code/passkey sessions, or from
 * the ?username= query for wallet sessions (ownership proven on-chain,
 * same as the code-management routes). Agent tokens are rejected.
 */
import { NextResponse, type NextRequest } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import {
  getAccountMeta,
  getUserSigninCodeRecord,
  readUserSigninCodeAudit,
} from "@/lib/server/user-signin-codes";
import { listPasskeyCredentials } from "@/lib/server/account-passkeys";
import { countRemainingRecoveryCodes } from "@/lib/server/account-recovery-codes";

export async function GET(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json({ ok: false, error: "agent tokens cannot read an account" }, { status: 403 });
  }
  let username: string;
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (!session.username) {
      return NextResponse.json({ ok: false, error: "invalid session" }, { status: 401 });
    }
    username = session.username;
  } else {
    const owner = await verifyCodeOwner(req, req.nextUrl.searchParams.get("username"));
    if (!owner.ok) {
      return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
    }
    username = owner.username;
  }
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    return NextResponse.json({ ok: false, error: "no account for this handle" }, { status: 404 });
  }
  const [meta, passkeys, recoveryRemaining, audit] = await Promise.all([
    getAccountMeta(username),
    listPasskeyCredentials(username),
    countRemainingRecoveryCodes(username),
    readUserSigninCodeAudit(record.codeId),
  ]);
  return NextResponse.json({
    ok: true,
    username,
    kind: record.kind,
    ownerAddress: record.ownerAddress,
    codeVersion: record.version,
    createdAt: meta?.createdAt ?? record.createdAt,
    walletBoundAt: meta?.walletBoundAt ?? null,
    lastRecoveryUse: meta?.lastRecoveryUse ?? null,
    introLinked: meta?.introLinked ?? false,
    passkeyCount: passkeys.length,
    passkeys: passkeys.map((c) => ({
      credentialId: c.credentialId,
      label: c.label,
      deviceType: c.deviceType,
      backedUp: c.backedUp,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    })),
    recoveryCodesRemaining: recoveryRemaining,
    audit: audit.slice(-10),
  });
}
