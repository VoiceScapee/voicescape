/**
 * POST /api/claims/offchain/upgrade — retire a free off-chain page after
 * the same name registers on-chain (dual-path upgrade, Dec 9 2026).
 *
 * The client flow is: pin the stored free page JSON via /api/pin (wallet
 * session) → registerPage on-chain with the same name (builder publish,
 * one gas tx) → POST here. This route proves the upgrade happened and
 * deletes the KV record, so the on-chain page serves from then on. Same
 * name, same page, wallet now owner.
 *
 * Two callers, mirroring attach-wallet:
 *  - A full wallet session that owns the page on-chain
 *    (checkWalletOwnsPage). No code/passkey session needed — the builder
 *    calls this right after a wallet publish.
 *  - A code/passkey session for the handle, plus a live Registry record
 *    for the name (the free owner proving "it's on-chain now"). The
 *    builder's publish may have run under the wallet token while the
 *    free session is the effective one — either credential works.
 *
 * A failed proof deletes nothing (the free page survives); a missing
 * free page 404s (nothing to upgrade). No chain writes here — the
 * registration already happened on-chain before this call. No custody,
 * no escrow.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { checkWalletOwnsPage } from "@/lib/server/code-route-auth";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import {
  deleteOffchainPage,
  getOffchainPage,
} from "@/lib/server/offchain-pages";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "claims-offchain-upgrade",
    "IP_RATE_LIMIT_CLAIMS_OFFCHAIN_UPGRADE",
    20,
    "too many upgrade requests from this network — try again later",
  );
  if (gated) return gated;

  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json({ ok: false, error: "agent tokens cannot upgrade a page" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const username =
    typeof (body as Record<string, unknown>)?.username === "string"
      ? ((body as Record<string, unknown>).username as string).trim().toLowerCase()
      : "";
  if (!username) {
    return NextResponse.json({ ok: false, error: "a username is required" }, { status: 400 });
  }

  // Proof the upgrade happened, one of two ways. Both end with a live
  // Registry record for the name — the free page is retired only once
  // the on-chain page exists to serve instead. The on-chain CID is not
  // returned here: the caller just pinned it and already knows it.
  let ownerAddress: string;
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (session.username !== username) {
      return NextResponse.json(
        { ok: false, error: "you can only upgrade your own handle" },
        { status: 400 },
      );
    }
    let reg: Awaited<ReturnType<ReturnType<typeof defaultRegistryPort>["resolvePage"]>>;
    try {
      reg = await defaultRegistryPort().resolvePage(username);
    } catch {
      return NextResponse.json(
        { ok: false, error: "registry unavailable — try again in a moment" },
        { status: 503 },
      );
    }
    if (!reg) {
      return NextResponse.json(
        {
          ok: false,
          error: `/${username} is not on-chain yet — claim it with a wallet first, then upgrade`,
        },
        { status: 409 },
      );
    }
    ownerAddress = reg.owner;
  } else {
    const owns = await checkWalletOwnsPage(username, session.address);
    if (!owns.ok) {
      return NextResponse.json({ ok: false, error: owns.error }, { status: owns.status });
    }
    ownerAddress = owns.ownerAddress;
  }

  let existing: Awaited<ReturnType<typeof getOffchainPage>>;
  try {
    existing = await getOffchainPage(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "page store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: `no free page for /${username} — nothing to upgrade` },
      { status: 404 },
    );
  }
  const deleted = await deleteOffchainPage(username);
  if (!deleted) {
    return NextResponse.json(
      { ok: false, error: "page store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({
    ok: true,
    upgraded: true,
    username,
    ownerAddress,
    note: `/${username} is on-chain now — the free copy is retired and the wallet page serves.`,
  });
}
