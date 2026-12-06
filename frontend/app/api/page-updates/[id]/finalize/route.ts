/**
 * POST /api/page-updates/[id]/finalize — pairing-first approve for a
 * keyless-agent page update proposal, for the approval link (/p/<id>).
 *
 * Body: { account_id: "0.0.x" } — the wallet the human just paired on the
 * approval page. The agent dropped the /p/<id> link in its OWN chat, so the
 * human never needs the dapp's Buddy chat or a session.
 *
 * Auth: none beyond the unguessable proposal id — the output is the
 * signed off-chain path (base CID + new CID for the update message);
 * only the proposal owner's wallet can sign it, and the wallet's own
 * confirmation screen is the authorization. The paired account MUST
 * equal the proposal's owner (the human who issued the agent's capability
 * token); anything else is rejected. On-chain ownership is re-verified at
 * tap time. No updatePage transaction is built here: proposals only ever
 * target an existing page, and the on-chain tx path stays for first
 * registration (claim packages) only. Rate-limited per IP.
 * Never touches keys; never signs.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { getPendingActionByPublicId } from "@/lib/server/pending-actions";
import { prepareSignedPageUpdateFinalize } from "@/lib/server/finalize-signed-update";
import { ipGate } from "@/lib/server/rate-limit";

const PROPOSAL_MAX_AGE_MS = 24 * 3_600_000;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const gated = await ipGate(
    req,
    "page-update-link-finalize",
    "PAGE_UPDATE_LINK_FINALIZE_IP_LIMIT",
    20,
    "too many approval attempts — try again in a bit",
  );
  if (gated) return gated;

  let accountId = "";
  try {
    const body = (await req.json()) as { account_id?: unknown };
    accountId = typeof body.account_id === "string" ? body.account_id.trim() : "";
  } catch {
    return NextResponse.json({ error: "body must be JSON with account_id" }, { status: 400 });
  }
  if (!/^\d+\.\d+\.\d+$/.test(accountId)) {
    return NextResponse.json({ error: "account_id must be a 0.0.x Hedera account" }, { status: 400 });
  }

  const { id } = await params;
  const action = await getPendingActionByPublicId(id);
  if (!action || action.kind !== "agent-page-update" || !action.pageUpdate) {
    return NextResponse.json(
      { error: "proposal not found or expired — ask your agent for a fresh proposal" },
      { status: 404 },
    );
  }
  if (Date.now() - action.createdAt >= PROPOSAL_MAX_AGE_MS) {
    return NextResponse.json(
      { error: "proposal expired — ask your agent to propose it again" },
      { status: 410 },
    );
  }

  // The paired wallet MUST be the proposal's owner (the human who issued
  // the agent's capability token). This is the authorization — a different
  // wallet cannot approve someone else's proposal, and the signed message
  // below is signable only by this account anyway.
  if (accountId !== action.ownerAccountId) {
    return NextResponse.json(
      { error: "this proposal belongs to a different wallet — connect the wallet that owns the page" },
      { status: 403 },
    );
  }

  // Pin the proposed page, re-verify ownership, and return the signed
  // off-chain path (mode: "signed", baseCid + cid for the message).
  // Pinning is server-side (Pinata JWT) — no VSLOGIN session is needed
  // for the pin itself; the pairing above is the auth, and the wallet
  // message signature is verified again at submit time.
  const prepared = await prepareSignedPageUpdateFinalize(accountId, action);
  if (!prepared.ok) {
    return NextResponse.json({ error: prepared.error }, { status: prepared.status });
  }

  return NextResponse.json(prepared.payload);
}
