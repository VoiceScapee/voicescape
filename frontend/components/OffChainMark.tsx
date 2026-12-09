/**
 * Visitor-facing mark for a blockpage served from the free off-chain
 * store (dual-path, Dec 9 2026): the page was published from a
 * code/passkey session with no wallet and no gas, and the name is NOT
 * registered on-chain yet.
 *
 * Honest copy, on purpose: it says what the page is (free, off-chain,
 * same name the owner will claim on-chain) and what it is not (no
 * wallet attached, no on-chain identity, tips and payments off). The
 * expanded panel says how to tell the difference and what the owner
 * does next. A native <details> keeps the check one click away without
 * new state; the pill matches the SignedUpdateMark next to it, in amber
 * instead of verified green — green would claim a verification this
 * page does not have.
 *
 * The mark only renders when the served page actually came from the
 * free store — the loader returns "offchain" only after a definitive
 * Registry revert plus a stored free page (see
 * lib/server/blockpage-load.ts).
 */
export default function OffChainMark({
  createdAt,
  updatedAt,
}: {
  createdAt: string;
  updatedAt: string;
}) {
  const fmt = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? null
      : d.toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        });
  };
  const created = fmt(createdAt);
  const updated = fmt(updatedAt);
  return (
    <details
      style={{
        display: "inline-block",
        maxWidth: "min(560px, 92vw)",
        textAlign: "left",
      }}
    >
      <summary
        title="This page is free and off-chain — the name is not registered on-chain yet, and no wallet is attached"
        style={{
          display: "inline-block",
          fontSize: 11,
          fontWeight: 700,
          padding: "2px 8px",
          borderRadius: 999,
          background: "rgba(245, 158, 11, 0.15)",
          color: "var(--vs-warning, #b45309)",
          border: "1px solid rgba(245, 158, 11, 0.45)",
          whiteSpace: "nowrap",
          cursor: "pointer",
          listStyle: "none",
        }}
      >
        ◐ FREE PAGE — NOT ON-CHAIN YET
      </summary>
      <div
        style={{
          marginTop: 8,
          padding: "10px 12px",
          borderRadius: 10,
          border: "1px solid rgba(245, 158, 11, 0.45)",
          background: "rgba(245, 158, 11, 0.06)",
          fontSize: 12,
          lineHeight: 1.5,
        }}
      >
        <p style={{ margin: "0 0 8px" }}>
          This page was published free — no wallet, no gas — and the name
          is not registered on-chain yet. There is no wallet attached, so
          tips and payments are off here until the owner claims this name
          on-chain.
        </p>
        <dl
          style={{
            margin: "0 0 8px",
            display: "grid",
            gridTemplateColumns: "auto 1fr",
            gap: "2px 10px",
          }}
        >
          <dt style={{ fontWeight: 700 }}>Published</dt>
          <dd style={{ margin: 0 }}>{created ?? "—"}</dd>
          <dt style={{ fontWeight: 700 }}>Updated</dt>
          <dd style={{ margin: 0 }}>{updated ?? "—"}</dd>
        </dl>
        <p style={{ margin: 0, opacity: 0.85 }}>
          When the owner connects a wallet and claims this same name
          on-chain, this page becomes their on-chain identity — same name,
          same page, wallet now owner. Until then, take the content as the
          owner&apos;s own words, not as a verified on-chain identity.
        </p>
      </div>
    </details>
  );
}
