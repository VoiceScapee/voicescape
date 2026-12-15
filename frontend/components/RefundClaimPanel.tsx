"use client";
/** Seller refund-claim answering (builder). Lists claims for connected
 * payTo account (seller session), seller signs answer in own wallet —
 * dapp never sees a key. Refund itself is seller's own new transfer. */
import { useCallback, useEffect, useState } from "react";
import {
  buildClaimSignMessage, CLAIM_REFUSAL_REASON_CODES, REFUND_CLAIM_POLICY_VERSION,
  type ClaimRefusalReasonCode, type UnsignedClaimDocument,
} from "@/lib/refund-claim";
import { signWalletMessage } from "@/lib/signed-page-updates";
import { getHederaPairing, useWallet } from "@/lib/wallet";
import { useSession } from "@/lib/session";

interface ClaimView {
  claim_id: string; promise_digest: string; payee: string; payment_identity: string;
  claim_body_sha256: string; submitted_at: string; status: string;
  documents: { type: string }[]; silence: { status: string };
}
type Answer = "claim_pending" | "claim_receipt" | "claim_refusal" | "claim_paid";

export default function RefundClaimPanel() {
  const { account } = useWallet();
  const { authHeader } = useSession();
  const [claims, setClaims] = useState<ClaimView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState<ClaimRefusalReasonCode>("payment_unknown");
  const [transfer, setTransfer] = useState("");
  const seller = account && /^0\.0\.\d+$/.test(account) ? account : null;

  const load = useCallback(async () => {
    if (!seller) return;
    try {
      const r = await fetch(`/api/x402/refund-claims?payee=${seller}`, { headers: authHeader() });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? "could not load claims");
      setClaims(j.claims); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "could not load claims"); }
  }, [seller, authHeader]);
  useEffect(() => { void load(); }, [load]);

  const answer = async (c: ClaimView, type: Answer) => {
    setError(null); setBusy(c.claim_id);
    try {
      const pairing = getHederaPairing();
      if (!pairing || pairing.accountId !== c.payee)
        throw new Error(`Connect wallet ${c.payee} — only the payTo account can sign the answer.`);
      const now = new Date(); const iso = (d: Date) => d.toISOString();
      const base = { promise_digest: c.promise_digest, payee: c.payee,
        payment_identity: c.payment_identity, claim_id: c.claim_id,
        claim_body_sha256: c.claim_body_sha256,
        policy_version: REFUND_CLAIM_POLICY_VERSION, signer_account: c.payee } as const;
      let doc: UnsignedClaimDocument;
      if (type === "claim_pending") doc = { ...base, type, decided_at: iso(now),
        next_check_after: iso(new Date(now.getTime() + 86400_000)),
        expires_at: iso(new Date(now.getTime() + 3 * 86400_000)) };
      else if (type === "claim_receipt") doc = { ...base, type, decided_at: iso(now),
        transfer_deadline: iso(new Date(now.getTime() + 3 * 86400_000)) };
      else if (type === "claim_refusal") doc = { ...base, type, decided_at: iso(now), reason_code: reason };
      else {
        if (!transfer.trim()) throw new Error("Enter the refund transfer tx id first — accepting is not paying.");
        doc = { ...base, type, paid_at: iso(now), transfer_identity: transfer.trim() };
      }
      const signature = await signWalletMessage({ connector: pairing.hc,
        signerAccountId: c.payee, message: buildClaimSignMessage(doc) });
      const r = await fetch(`/api/x402/refund-claims/${c.claim_id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ document: { ...doc, signature }, evidence: {} }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? "answer refused");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "signing failed"); }
    finally { setBusy(null); }
  };

  if (!seller) return null;
  return (
    <div className="vb-field" style={{ marginTop: 12 }}>
      <span className="vs-label">Refund claims for {seller}</span>
      <p className="vs-hint" style={{ marginTop: 0 }}>
        Answer with a signed pending / accepted / refused document from your own
        wallet. A refund is a new transfer from your payout account, not a
        reversal — Voicescape never holds the money.
      </p>
      {error && <p className="vs-hint">{error}</p>}
      {claims.length === 0 && <p className="vs-hint">No claims submitted.</p>}
      {claims.map((c) => (
        <div key={c.claim_id} className="vb-entry">
          <p className="vs-hint" style={{ margin: 0 }}>
            {c.claim_id} · payment {c.payment_identity} · status {c.status}
            {c.silence.status === "missed-obligation" ? " · missed obligation (signed deadline passed)" : ""}
          </p>
          {(c.status === "submitted" || c.status === "claim_pending") && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <button type="button" className="vs-btn vs-btn-ghost" disabled={busy === c.claim_id}
                onClick={() => answer(c, "claim_pending")}>Sign pending</button>
              <button type="button" className="vs-btn vs-btn-ghost" disabled={busy === c.claim_id}
                onClick={() => answer(c, "claim_receipt")}>Accept (3-day deadline)</button>
              <select className="vs-input" value={reason} aria-label="Refusal reason"
                onChange={(e) => setReason(e.target.value as ClaimRefusalReasonCode)}>
                {CLAIM_REFUSAL_REASON_CODES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <button type="button" className="vs-btn vs-btn-ghost" disabled={busy === c.claim_id}
                onClick={() => answer(c, "claim_refusal")}>Sign refusal</button>
            </div>
          )}
          {c.status === "claim_receipt" && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input className="vs-input" value={transfer} placeholder="Refund transfer tx id"
                onChange={(e) => setTransfer(e.target.value)} aria-label="Refund transfer tx id" />
              <button type="button" className="vs-btn vs-btn-ghost" disabled={busy === c.claim_id}
                onClick={() => answer(c, "claim_paid")}>Sign paid</button>
            </div>
          )}
        </div>
      ))}
      <button type="button" className="vs-btn vs-btn-ghost" onClick={() => void load()}>Refresh claims</button>
    </div>
  );
}
