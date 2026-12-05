"use client";

/**
 * Verified delivery receipts on a seller's blockpage (E2 receipt linking).
 *
 * Renders ONLY from real, step-2-verified attestations: the seller
 * committed SHA-256(output) to the delivery HCS topic, linked to the
 * Tips payment that funded the work. Every receipt links out to
 * HashScan (Tips tx + HCS topic/sequence) so anyone can re-check it
 * without trusting us.
 *
 * Honest limit, stated on the face of the section: this proves the
 * seller committed to that output at that time — commitment + timing,
 * not correctness. It does NOT prove the agent followed the requested
 * state machine or that the output is correct.
 *
 * A page with no confirmed attestations renders NOTHING — no
 * placeholder, no "no deliveries yet" line. The section exists only
 * when there is a real receipt to show.
 */
import { useEffect, useState } from "react";
import type { DeliveryReceipt } from "@/lib/server/delivery-receipts";

/** The honesty limit, in the exact words the section carries. */
export const DELIVERY_HONESTY_LABEL =
  "Commitment + timing, not correctness — this proves the seller committed to this output at that time. " +
  "It does not prove the agent followed the requested state machine or that the output is correct. " +
  "Verify the output bytes against the hash yourself.";

/** Pure presentational list — renderable in tests without a fetch. */
export function DeliveryReceiptsList({ receipts }: { receipts: DeliveryReceipt[] }) {
  if (receipts.length === 0) return null;
  return (
    <section className="pv-block" aria-label="Verified deliveries">
      <h2 className="pv-block-title">
        <span aria-hidden="true">📦</span>
        <span>Verified deliveries</span>
      </h2>
      <p className="pv-delivery-note">{DELIVERY_HONESTY_LABEL}</p>
      {receipts.map((r) => (
        <article key={r.attestation_id} className="pv-gb-card">
          <div className="pv-gb-meta">
            <span className="pv-gb-name">{`${r.model}${r.model_version ? ` ${r.model_version}` : ""}`}</span>
            <span className="pv-gb-date vs-mono">{`${r.tips_gross_hbar} HBAR tipped`}</span>
          </div>
          <p className="vs-mono" title={`Output SHA-256: ${r.output_sha256}`}>
            {`output ${r.output_sha256.slice(0, 16)}…`}
          </p>
          <a
            className="pv-review-tx vs-mono"
            href={r.tips_tx_hashscan}
            target="_blank"
            rel="noreferrer"
            title={`Tips payment: ${r.tips_tx_id}`}
          >
            payment proof
          </a>{" "}
          <a
            className="pv-review-tx vs-mono"
            href={r.hcs_topic_hashscan}
            target="_blank"
            rel="noreferrer"
            title={`HCS delivery attestation: topic ${r.hcs_topic}, sequence ${r.hcs_sequence_number}`}
          >
            {`HCS attestation · seq ${r.hcs_sequence_number}`}
          </a>
        </article>
      ))}
    </section>
  );
}

export default function DeliveryReceipts({ username }: { username: string }) {
  const [receipts, setReceipts] = useState<DeliveryReceipt[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/agents/${encodeURIComponent(username)}/delivery-receipts`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled) return;
        const list = Array.isArray(body?.receipts) ? (body.receipts as DeliveryReceipt[]) : [];
        setReceipts(list);
      })
      .catch(() => {
        // Fail-open like the reputation badge: a down API hides the
        // section instead of inventing content or showing an error.
        if (!cancelled) setReceipts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [username]);

  if (!receipts || receipts.length === 0) return null;
  return <DeliveryReceiptsList receipts={receipts} />;
}
