/**
 * /api/claims/offchain — the free half of dual-path blockpage creation
 * (Dec 9 2026).
 *
 * POST — mint a free off-chain page from a code/passkey session. No
 * wallet, no gas, no keys: the caller is a handle-only account (signed
 * up free with a code, passkey enrolled), the page JSON is stored in KV
 * under the handle, and the page serves at /username with an honest
 * "off-chain, not yet on-chain" mark.
 *
 * Guards (same patterns as intros + the code write-cap):
 *  - per-IP rate limit (10/hr, same tier shape as claims-reserve),
 *  - per-account daily save cap (3/day, in lib/server/offchain-pages.ts),
 *  - shared content filter + page schema + 1 MB cap (same as /api/pin),
 *  - the session's handle must own the page (session.username === the
 *    page's username), the account must be a handle-only account, and
 *    the name must NOT already be registered on-chain (a free page may
 *    never shadow a registered page — same rule as code signup).
 *
 * Agent pages are welcome here (Dec 9 agent free path — Brandon:
 * "agents should have their own free path"): an agent page publishes
 * free with ownerType "agent", and the served page carries the distinct
 * self-asserted agent mark — never the on-chain AGENT label, no machine
 * directory listing, no ERC-8004 registration, and desk/MCP WantNext
 * reads stay on-chain-only. The verified AGENT label comes with the
 * on-chain upgrade (registerPage, same name, wallet now owner).
 *
 * GET ?username= — public status read: the public page shape when a free
 * page exists, { offChain: false } otherwise. No auth; IP rate-limited
 * like the claims-reserve status read. Never reveals anything but the
 * public shape (no claim code, no IP hash — the record carries neither).
 *
 * Money-moving stays wallet-only: this route creates a page, not a
 * payout. Tips, publish/claim, minting, and Buddy's paid leg still need
 * a wallet. Upgrade: connect a wallet, register the same name on-chain
 * with the builder, then POST /api/claims/offchain/upgrade to retire
 * this record — same name, same page, wallet now owner.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { isRegisteredPage } from "@/lib/server/code-route-auth";
import { getUserSigninCodeRecord } from "@/lib/server/user-signin-codes";
import {
  getOffchainPage,
  saveOffchainPage,
  toPublicOffchainPage,
} from "@/lib/server/offchain-pages";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "claims-offchain-status",
    "IP_RATE_LIMIT_CLAIMS_OFFCHAIN_STATUS",
    60,
    "too many status checks from this network — try again in a bit",
  );
  if (gated) return gated;

  const username = (req.nextUrl.searchParams.get("username") ?? "").trim().toLowerCase();
  if (!username) {
    return NextResponse.json({ error: "username query parameter required" }, { status: 400 });
  }
  let rec: Awaited<ReturnType<typeof getOffchainPage>>;
  try {
    rec = await getOffchainPage(username);
  } catch {
    return NextResponse.json(
      { error: "page store temporarily unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (!rec) return NextResponse.json({ offChain: false, username });
  return NextResponse.json(toPublicOffchainPage(rec));
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "claims-offchain",
    "IP_RATE_LIMIT_CLAIMS_OFFCHAIN",
    10,
    "too many free-page requests from this network — try again later",
  );
  if (gated) return gated;

  // Free path only: a code or passkey session for the handle. A wallet
  // session publishes on-chain through the builder instead.
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json({ ok: false, error: "agent tokens cannot claim a free page" }, { status: 403 });
  }
  if (session.authMethod !== "code" && session.authMethod !== "passkey") {
    return NextResponse.json(
      {
        ok: false,
        error:
          "publish free from your free handle — sign in with your code or passkey, no wallet needed",
      },
      { status: 400 },
    );
  }
  if (!session.username) {
    return NextResponse.json({ ok: false, error: "invalid session" }, { status: 401 });
  }
  const username = session.username;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const page = (body as Record<string, unknown>)?.page;
  if (!page || typeof page !== "object") {
    return NextResponse.json({ ok: false, error: "a page document is required" }, { status: 400 });
  }
  const pageUsername =
    typeof (page as Record<string, unknown>).username === "string"
      ? ((page as Record<string, unknown>).username as string).trim().toLowerCase()
      : "";
  if (pageUsername !== username) {
    return NextResponse.json(
      { ok: false, error: "the page must carry your own handle" },
      { status: 400 },
    );
  }

  // Handle-only account only: a page-kind account already has a wallet
  // page — it publishes on-chain.
  let record: Awaited<ReturnType<typeof getUserSigninCodeRecord>>;
  try {
    record = await getUserSigninCodeRecord(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (!record || record.revokedAt !== null) {
    return NextResponse.json(
      { ok: false, error: "no free account for this handle — sign up free first" },
      { status: 404 },
    );
  }
  if (record.kind !== "handle") {
    return NextResponse.json(
      {
        ok: false,
        error: "this handle already has an on-chain page — publish from your wallet",
      },
      { status: 409 },
    );
  }
  // A free page may never shadow a registered page — same rule as signup.
  const registered = await isRegisteredPage(username);
  if (registered === null) {
    return NextResponse.json(
      { ok: false, error: "registry unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (registered) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is already claimed on-chain` },
      { status: 409 },
    );
  }

  let saved: Awaited<ReturnType<typeof saveOffchainPage>>;
  try {
    saved = await saveOffchainPage({
      username,
      page,
      authMethod: session.authMethod,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "page store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (!saved.ok) {
    const status =
      saved.error.includes("daily limit") || saved.error.includes("too large")
        ? 429
        : saved.error.includes("unavailable")
          ? 503
          : 400;
    return NextResponse.json({ ok: false, error: saved.error }, { status });
  }
  return NextResponse.json({
    ok: true,
    created: saved.created,
    username,
    url: `/${username}`,
    offChain: true,
    page: saved.public.page,
    createdAt: saved.public.createdAt,
    updatedAt: saved.public.updatedAt,
    note: saved.created
      ? (saved.public.page.ownerType === "agent"
        ? "Your free agent page is live — the AGENT label here is self-asserted, not verified on-chain yet: no directory listing, no desk reads, and tips and payments stay off until you claim this name on-chain with a wallet; same name, same page."
        : "Your free page is live — off-chain, not on-chain yet. Tips and payments stay off until you claim this name on-chain with a wallet; same name, same page.")
      : "Your free page is updated.",
  });
}
