import type { SignedUpdateSummary } from "@/lib/signed-page-updates";

/**
 * Visitor-facing mark for a blockpage served from a signed off-chain
 * update (Decision 2): the page carries a visible, checkable mark so
 * an off-chain edit is verifiable and not just the dapp's word.
 *
 * Honest copy, on purpose: it proves the page owner signed this
 * content — not that the content is good. The expanded panel shows
 * what was signed (content CID, nonce, signer account, the exact
 * message and signature) so a visitor can verify the signature
 * themselves against the owner's public key on the mirror node,
 * instead of trusting the badge. No link to raw JSON: the facts a
 * visitor needs are right here, in words.
 *
 * A native <details> keeps the check one click away without new
 * state; the pill matches the HCS-10 chip next to it. The mark only
 * renders when the served page actually came from the signed CID —
 * a fallback to the on-chain version clears it (see
 * lib/server/blockpage-load.ts).
 */
export default function SignedUpdateMark({
  summary,
}: {
  summary: SignedUpdateSummary;
}) {
  const updated =
    typeof summary.updatedAtMs === "number"
      ? new Date(summary.updatedAtMs).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;
  return (
    <details
      style={{
        display: "inline-block",
        maxWidth: "min(560px, 92vw)",
        textAlign: "left",
      }}
    >
      <summary
        title="This version was signed by the page owner — it proves the owner approved this content, not that the content is good"
        style={{
          display: "inline-block",
          fontSize: 11,
          fontWeight: 700,
          padding: "2px 8px",
          borderRadius: 999,
          background: "rgba(16, 185, 129, 0.15)",
          // One verified green (Dec 7 vibe pass) — see HireAgentsClient.
          color: "var(--vs-verified)",
          border: "1px solid rgba(16, 185, 129, 0.35)",
          whiteSpace: "nowrap",
          cursor: "pointer",
          listStyle: "none",
        }}
      >
        ✓ SIGNED UPDATE
      </summary>
      <div
        style={{
          marginTop: 8,
          padding: "10px 12px",
          borderRadius: 10,
          border: "1px solid rgba(16, 185, 129, 0.35)",
          background: "rgba(16, 185, 129, 0.06)",
          fontSize: 12,
          lineHeight: 1.5,
        }}
      >
        <p style={{ margin: "0 0 8px" }}>
          This version was signed by the page owner — it proves the owner
          approved this content, not that the content is good.
        </p>
        <dl
          style={{
            margin: "0 0 8px",
            display: "grid",
            gridTemplateColumns: "auto 1fr",
            gap: "2px 10px",
          }}
        >
          <dt style={{ fontWeight: 700 }}>Signed by</dt>
          <dd
            style={{
              margin: 0,
              fontFamily: "monospace",
              wordBreak: "break-all",
            }}
          >
            {summary.signerAccountId ?? "page owner"}
          </dd>
          <dt style={{ fontWeight: 700 }}>Content</dt>
          <dd
            style={{
              margin: 0,
              fontFamily: "monospace",
              wordBreak: "break-all",
            }}
          >
            {summary.cid ?? "—"}
          </dd>
          <dt style={{ fontWeight: 700 }}>Update</dt>
          <dd style={{ margin: 0 }}>
            #{summary.nonce ?? "—"}
            {updated ? ` · ${updated}` : ""}
          </dd>
        </dl>
        {summary.message ? (
          <>
            <p style={{ margin: "0 0 4px", fontWeight: 700 }}>What was signed</p>
            <pre
              style={{
                margin: "0 0 8px",
                padding: "8px",
                borderRadius: 8,
                background: "rgba(0, 0, 0, 0.06)",
                fontSize: 11,
                lineHeight: 1.45,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {summary.message}
            </pre>
          </>
        ) : null}
        {summary.signature ? (
          <>
            <p style={{ margin: "0 0 4px", fontWeight: 700 }}>Signature</p>
            <p
              style={{
                margin: "0 0 8px",
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: 1.45,
                wordBreak: "break-all",
              }}
            >
              {summary.signature}
            </p>
          </>
        ) : null}
        <p style={{ margin: 0, opacity: 0.85 }}>
          Check it yourself: verify the message and signature above against
          the owner&apos;s public key on the Hedera mirror node.
        </p>
      </div>
    </details>
  );
}
