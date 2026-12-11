"use client";

/**
 * SplitBar (whole-UI Phase 4, Dec 11 2026) — exact-amount 98/2 split
 * bar for a priced listing. Method-aware, because the two settlement
 * rails differ and the bar must not blur them:
 * - contract: atomic 98% seller / 2% platform in one transaction.
 * - x402: seller receives 100% at settlement; the 2% forwards after.
 * Amounts are exact cent arithmetic from the listed price — display
 * only, no money path is touched. Squid is a funding route, never a
 * settlement rail, and never appears here.
 */
export function splitAmounts(priceUsdCents: number): { sellerCents: number; platformCents: number } {
  const platformCents = Math.round(priceUsdCents * 0.02);
  return { sellerCents: priceUsdCents - platformCents, platformCents };
}

const fmt = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function SplitBar({
  priceUsdCents,
  method,
}: {
  priceUsdCents: number;
  method: "contract" | "x402";
}) {
  if (!Number.isFinite(priceUsdCents) || priceUsdCents <= 0) return null;
  const { sellerCents, platformCents } = splitAmounts(priceUsdCents);
  return (
    <div style={{ margin: "12px 0" }} aria-label="How this payment splits">
      <div
        aria-hidden="true"
        style={{
          display: "flex",
          height: 10,
          borderRadius: 999,
          overflow: "hidden",
          border: "1px solid var(--vs-border)",
        }}
      >
        <div style={{ width: "98%", background: "var(--vs-accent)" }} />
        <div style={{ width: "2%", minWidth: 3, background: "var(--vs-amber)" }} />
      </div>
      <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--vs-muted)", lineHeight: 1.6 }}>
        {method === "contract" ? (
          <>
            Seller keeps <strong style={{ color: "var(--vs-text)" }}>{fmt(sellerCents)}</strong>{" "}
            (98% of what settles to their page) · platform{" "}
            <strong style={{ color: "var(--vs-text)" }}>{fmt(platformCents)}</strong> (2%) — one
            atomic transaction, no escrow.
          </>
        ) : (
          <>
            Via x402 the seller receives{" "}
            <strong style={{ color: "var(--vs-text)" }}>{fmt(priceUsdCents)}</strong> (100%) at
            settlement, then forwards the 2% (
            <strong style={{ color: "var(--vs-text)" }}>{fmt(platformCents)}</strong>) — keeping{" "}
            {fmt(sellerCents)} of what settles to their page.
          </>
        )}
      </p>
    </div>
  );
}
