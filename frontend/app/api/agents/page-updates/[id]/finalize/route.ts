/**
 * POST /api/agents/page-updates/[id]/finalize — one-tap approve for a
 * keyless-agent page update proposal.
 *
 * Session-authenticated (x-vs-session); strictly per-owner. The human's tap
 * IS the authorization: this route pins the proposed page and returns the
 * signed off-chain path — the owner signs a MESSAGE with their wallet
 * (free, no gas, no transaction) and the client submits it to
 * /api/pages/:username/signed-update, where the server verifies it
 * against the owner's registered key. No updatePage transaction is
 * built here: proposals only ever target an existing page, and the
 * on-chain tx path stays for first registration (claim packages) only.
 *
 * Safety, enforced here (not just promised):
 * - The proposal must exist in THIS owner's inbox, be an
 *   agent-page-update, and be younger than 24h.
 * - On-chain ownership is re-verified at approve time (kills the
 *   prepare/approve race): lookupBlockpage(username).owner_account must
 *   equal the session owner.
 * - A no-change proposal (new CID == on-chain CID) is rejected —
 *   nothing to sign, nothing to publish.
 * - Never stores keys, never signs. Rate-limited per IP.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { agentOwnerFromRequest } from "@/lib/server/agent-session";
import {
  getPendingActionById,
  buildProposalManifest,
  proposalDigest,
} from "@/lib/server/pending-actions";
import { prepareSignedPageUpdateFinalize } from "@/lib/server/finalize-signed-update";
import { ipGate } from "@/lib/server/rate-limit";

const PROPOSAL_MAX_AGE_MS = 24 * 3_600_000;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const gated = await ipGate(
    req,
    "page-update-finalize",
    "PAGE_UPDATE_FINALIZE_IP_LIMIT",
    20,
    "too many approval attempts — try again in a bit",
  );
  if (gated) return gated;

  const owner = await agentOwnerFromRequest(req);
  if (!owner) return NextResponse.json({ error: "sign in required" }, { status: 401 });

  const { id } = await params;
  const action = await getPendingActionById(owner, (id ?? "").trim());
  if (!action || action.kind !== "agent-page-update" || !action.pageUpdate) {
    return NextResponse.json({ error: "proposal not found or expired" }, { status: 404 });
  }
  if (Date.now() - action.createdAt >= PROPOSAL_MAX_AGE_MS) {
    return NextResponse.json({ error: "proposal expired — ask your agent to propose it again" }, { status: 410 });
  }

  // Pin the proposed page, re-verify ownership, and return the signed
  // off-chain path (mode: "signed", baseCid + cid for the message).
  // Pinning is server-side (Pinata JWT) — no VSLOGIN session is needed
  // for the pin itself; the session above is the inbox auth, and the
  // wallet message signature is verified again at submit time.
  const prepared = await prepareSignedPageUpdateFinalize(owner, action);
  if (!prepared.ok) {
    return NextResponse.json({ error: prepared.error }, { status: prepared.status });
  }

  return NextResponse.json({
    ...prepared.payload,
    // The approval record links the proposal digest + manifest, so the
    // human's signed tap is checkable evidence a stranger can re-verify:
    // recompute keccak256(canonical(static + immutableRefs)) and compare.
    // Proposals stashed before digests existed get them computed here.
    // The signed message + signature (stored with the accepted update)
    // are the same kind of evidence for the content itself.
    proposalDigest:
      action.pageUpdate.digest ||
      proposalDigest(action.pageUpdate.spec, action.pageUpdate.manifest),
    proposalManifest: action.pageUpdate.manifest || buildProposalManifest(action.pageUpdate.spec),
  });
}
