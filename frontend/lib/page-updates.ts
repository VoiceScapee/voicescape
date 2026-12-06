/**
 * page-updates — client helpers for keyless-agent page-update proposals.
 *
 * The human taps Approve on a one-tap card in chat. This finalizes the
 * proposal: the server pins the proposed page and returns the signed
 * off-chain path (mode: "signed", baseCid + new cid) — then the human
 * signs a MESSAGE once in their wallet via approveSignedPageUpdate.
 * Free, no gas, no transaction. The on-chain updatePage transaction
 * is gone from this flow: proposals only ever target an existing page,
 * and the tx path stays for first registration (claim packages) only.
 *
 * The finalize route is session-authenticated (x-vs-session); callers pass
 * the session header like the proposals inbox does.
 */
import type { PendingAction } from "@/lib/server/pending-actions";
import type { SignedFinalize } from "./signed-proposal-approve";

export type FinalizedPageUpdate = SignedFinalize & PendingAction;

export class PageUpdateError extends Error {}

/**
 * Finalize an update proposal for the signed-in owner: pins the proposed
 * page and returns the signed off-chain path. Throws PageUpdateError
 * with the server's honest message.
 */
export async function finalizePageUpdate(
  id: string,
  sessionHeaders: Record<string, string>,
): Promise<FinalizedPageUpdate> {
  let res: Response;
  try {
    res = await fetch(`/api/agents/page-updates/${encodeURIComponent(id)}/finalize`, {
      method: "POST",
      headers: { ...sessionHeaders, "Content-Type": "application/json" },
    });
  } catch {
    throw new PageUpdateError("Couldn't reach Voicescape — check your connection and retry.");
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new PageUpdateError(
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
    throw new PageUpdateError(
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
