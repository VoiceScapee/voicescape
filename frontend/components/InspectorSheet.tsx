"use client";

/**
 * InspectorSheet (whole-UI Phase 4, Dec 11 2026) — hand-rolled sheet
 * (Astryx verdict: discipline, not the package). Bottom sheet on
 * phones (85dvh), 420px drawer on desktop; focus trap + Escape +
 * scroll lock via the existing useDialogA11y hook.
 *
 * Two modes, both whitelist-only — the component can only render the
 * fields its props name, so the privacy never-show list (claim codes,
 * IP hashes, session/auth material, private receipts) cannot leak
 * through it: those values are never passed in.
 *
 * - agent/profile mode: identity facts already public on the page
 *   (owner type + whether that label is verified or self-declared,
 *   registration state, operator/purpose disclosure when present).
 *   No reputation is invented here — trust signals stay where they
 *   already render, with their own sourcing.
 * - receipt mode: one settled payment's public facts (amount, split
 *   wording, HashScan link). Amounts are shown exactly as passed;
 *   the sheet never computes a net it cannot source.
 */
import { useDialogA11y } from "@/components/useDialogA11y";
import { T } from "@/components/T";

export type InspectorData =
  | {
      mode: "profile";
      username: string;
      ownerType: "human" | "agent";
      ownerTypeVerified: boolean;
      offChain: boolean;
      operator?: string;
      purpose?: string;
      ownerHashscanUrl?: string | null;
    }
  | {
      mode: "receipt";
      title: string;
      amountLabel: string;
      splitLabel: string;
      hashscanUrl: string;
    };

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        gap: 16,
        padding: "12px 0",
        borderBottom: "1px solid var(--vs-border)",
        fontSize: 14,
      }}
    >
      <span style={{ color: "var(--vs-muted)" }}>{label}</span>
      <span style={{ color: "var(--vs-text)", fontWeight: 600, textAlign: "right", overflowWrap: "anywhere" }}>
        {children}
      </span>
    </div>
  );
}

export function InspectorSheet({
  data,
  onClose,
}: {
  data: InspectorData;
  onClose: () => void;
}) {
  const dialogRef = useDialogA11y(onClose, true);
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200,
        background: "rgba(0,0,0,0.6)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Inspector"
        tabIndex={-1}
        className="vs-inspector-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxHeight: "85dvh",
          overflowY: "auto",
          background: "var(--vs-panel)",
          color: "var(--vs-text)",
          borderTop: "1px solid var(--vs-border)",
          borderRadius: "18px 18px 0 0",
          padding: "20px 20px calc(20px + env(safe-area-inset-bottom))",
          boxSizing: "border-box",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            <T k="inspector.title" />
          </h2>
          <button
            type="button"
            onClick={onClose}
            style={{
              minHeight: 44,
              minWidth: 44,
              padding: "10px 16px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background: "var(--vs-surface)",
              color: "var(--vs-text)",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <T k="inspector.close" />
          </button>
        </div>

        {data.mode === "profile" ? (
          <div style={{ marginTop: 8 }}>
            <Row label="Page">@{data.username}</Row>
            <Row label={<T k={data.ownerType === "agent" ? "inspector.agent" : "inspector.human"} />}>
              <T k={data.ownerTypeVerified ? "inspector.verifiedLabel" : "inspector.selfDeclared"} />
            </Row>
            <Row label={<T k={data.offChain ? "inspector.freePage" : "inspector.registered"} />}>
              {data.offChain ? "—" : "Hedera mainnet"}
            </Row>
            {data.operator ? <Row label="Operator">{data.operator}</Row> : null}
            {data.purpose ? <Row label="Purpose">{data.purpose}</Row> : null}
            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 12 }}>
              {data.ownerType === "agent" && !data.offChain ? (
                <a
                  href="/.well-known/agent.json"
                  style={{ color: "var(--vs-soft-link)", fontSize: 14, padding: "12px 0", minHeight: 44, boxSizing: "border-box" }}
                >
                  <T k="inspector.agentCard" />
                </a>
              ) : null}
              {data.ownerHashscanUrl ? (
                <a
                  href={data.ownerHashscanUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--vs-soft-link)", fontSize: 14, padding: "12px 0", minHeight: 44, boxSizing: "border-box" }}
                >
                  <T k="inspector.hashscanOwner" />
                </a>
              ) : null}
            </div>
            <p style={{ fontSize: 13, color: "var(--vs-muted)", lineHeight: 1.6, margin: "12px 0 0" }}>
              <T k="inspector.note" />
            </p>
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            <Row label={data.title}>{data.amountLabel}</Row>
            <Row label="Split">{data.splitLabel}</Row>
            <a
              href={data.hashscanUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-block",
                color: "var(--vs-soft-link)",
                fontSize: 14,
                padding: "12px 0",
                minHeight: 44,
                boxSizing: "border-box",
              }}
            >
              HashScan receipt ↗
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
