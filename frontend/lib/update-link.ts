/**
 * update-link — client helpers for the proposal approval link (/p/<id>).
 *
 * The agent drops the /p/<id> link in its OWN chat. Pairing
 * (DAppConnector) is the only auth — no 7-day session needed. The flow:
 * fetch the proposal summary → review → tap Approve → finalize (server
 * pins the proposed page + returns the signed off-chain path with the
 * paired wallet as signer; the paired wallet MUST own the page) →
 * approveSignedPageUpdate (one free message signature) → done.
 */
import type { PendingAction } from "@/lib/server/pending-actions";
import type { SignedFinalize } from "./signed-proposal-approve";

export interface UpdateSummary {
  proposal_id: string;
  username: string;
  change_summary: string;
  display_name: string;
  purpose: string;
  owner_account_id: string;
  cost_estimate: string;
  created_at: string;
  expires_at: string;
}

export type FinalizedUpdate = SignedFinalize &
  PendingAction & {
    /** Normalized "0.0.x" owner — the wallet that must sign. */
    owner_account_id: string;
    note?: string;
  };

export class UpdateLinkError extends Error {}

/** Read the public summary for a proposal id. Throws UpdateLinkError when invalid/expired. */
export async function fetchUpdateSummary(id: string): Promise<UpdateSummary> {
  let res: Response;
  try {
    res = await fetch(`/api/page-updates/${encodeURIComponent(id)}`, { cache: "no-store" });
  } catch {
    throw new UpdateLinkError("Couldn't reach Voicescape — check your connection and retry.");
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new UpdateLinkError(
      typeof body?.error === "string" && body.error
        ? body.error
        : "This approval link is invalid or expired — ask your agent for a fresh proposal.",
    );
  }
  return body as unknown as UpdateSummary;
}

/**
 * Finalize a proposal for the paired wallet: pins the proposed page and
 * returns the signed off-chain path with `accountId` as signer.
 * The server rejects any account that doesn't own the page. Throws
 * UpdateLinkError with the server's honest message.
 */
export async function finalizeUpdateProposal(
  id: string,
  accountId: string,
): Promise<FinalizedUpdate> {
  let res: Response;
  try {
    res = await fetch(`/api/page-updates/${encodeURIComponent(id)}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: accountId }),
    });
  } catch {
    throw new UpdateLinkError("Couldn't reach Voicescape — check your connection and retry.");
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new UpdateLinkError(
      typeof body?.error === "string" && body.error
        ? body.error
        : "Couldn't prepare the update — try again in a moment.",
    );
  }
  const b = body as unknown as {
    mode?: string;
    username: string;
    owner_account_id: string;
    signerAccountId: string;
    cid: string;
    baseCid: string;
    label: string;
    title: string;
    summary: string;
    costEstimate: string;
    note?: string;
  };
  if (b.mode !== "signed") {
    throw new UpdateLinkError(
      "Couldn't prepare the update — the server returned an unexpected format. Try again in a moment.",
    );
  }
  return {
    id,
    kind: "agent-page-update",
    createdAt: Date.now(),
    ownerAccountId: b.owner_account_id,
    label: b.label,
    title: b.title,
    summary: b.summary,
    costEstimate: b.costEstimate,
    mode: "signed",
    username: b.username,
    owner_account_id: b.owner_account_id,
    signerAccountId: b.signerAccountId,
    cid: b.cid,
    baseCid: b.baseCid,
    note: b.note,
  };
}
