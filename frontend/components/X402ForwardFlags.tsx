"use client";

/**
 * Missing x402 2% forwards on a seller's blockpage (proof layer).
 *
 * Renders ONLY when the seller has an x402 sale whose 2% treasury
 * forward was not found on the mirror node after the grace window.
 * Every flag links out to HashScan (the sale tx) and to the live
 * forward check, so anyone can re-check it without trusting us.
 *
 * Honest limit, stated on the face of the section: this is a fact about
 * what the mirror node shows, not an accusation — the forward may land
 * late, be batched with other payments, or come from another wallet. A
 * late forward clears the flag and the sale starts counting toward trust.
 *
 * A page with no missing forwards renders NOTHING — no placeholder, no
 * "all forwards settled" line. The section exists only when there is a
 * real missing forward to show.
 */
import { useEffect, useState } from "react";
import type { X402ForwardFlag } from "@/lib/server/x402-sales";

/** The honesty limit, in the exact words the section carries. */
export const X402_FORWARD_HONESTY_LABEL =
  "This is a fact about what the mirror node shows, not an accusation — the forward may land late, be batched with other payments, or come from another wallet. A sale counts toward trust only once its 2% forward is verified on-chain.";

/** Pure presentational list — renderable in tests without a fetch. */
export function X402ForwardFlagsList({ flags }: { flags: X402ForwardFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <section className="pv-block" aria-label="Missing x402 2% forwards">
      <h2 className="pv-block-title">
        <span aria-hidden="true">⚠️</span>
        <span>x402 2% forward missing</span>
      </h2>
      <p className="pv-delivery-note">{X402_FORWARD_HONESTY_LABEL}</p>
      {flags.map((f) => (
        <article key={f.saleTx} className="pv-gb-card">
          <div className="pv-gb-meta">
            <span className="pv-gb-name">{`Sale of ${f.paidAmountDisplay}`}</span>
            <span className="pv-gb-date vs-mono">{`2% forward ${f.expectedForwardDisplay} not found`}</span>
          </div>
          <a
            className="pv-review-tx vs-mono"
            href={f.saleHashscan}
            target="_blank"
            rel="noreferrer"
            title={`Sale payment: ${f.saleTx}`}
          >
            sale proof
          </a>{" "}
          <a
            className="pv-review-tx vs-mono"
            href={f.verifyUrl}
            target="_blank"
            rel="noreferrer"
            title={`Live forward check for ${f.saleTx}`}
          >
            check the forward
          </a>
        </article>
      ))}
    </section>
  );
}

export default function X402ForwardFlags({ username }: { username: string }) {
  const [flags, setFlags] = useState<X402ForwardFlag[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/pages/${encodeURIComponent(username)}/trust`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled) return;
        const list = (body as { x402ForwardFlags?: unknown } | null)?.x402ForwardFlags;
        setFlags(Array.isArray(list) ? (list as X402ForwardFlag[]) : []);
      })
      .catch(() => {
        if (!cancelled) setFlags([]);
      });
    return () => {
      cancelled = true;
    };
  }, [username]);

  if (!flags) return null;
  return <X402ForwardFlagsList flags={flags} />;
}
