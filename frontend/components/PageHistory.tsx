"use client";
import { useCallback, useRef, useState } from "react";
import type { HistoryVersionView } from "@/lib/server/page-history";

/**
 * Page history — the version list under a blockpage (lower in-flow
 * section, after DeliveryReceipts).
 *
 * Collapsed by default and fetches only on expand, so a normal page
 * load costs nothing. The list is newest-first, 20 per page, with a
 * "Load more" button. Dates are labelled by source: a signed version
 * shows its SIGNED date (the owner's own "Issued At" in the message),
 * never the server received-at; an on-chain version shows the
 * consensus date. The detail panel shows both times for signed
 * versions, so the two are never confused.
 *
 * Old versions open at /<username>?v=<nonce|tx> — the same route the
 * history route serves one version for.
 */

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function shortTxId(txId: string | null): string | null {
  if (!txId) return null;
  return txId.length > 24 ? `${txId.slice(0, 24)}…` : txId;
}

function versionKey(v: HistoryVersionView): string {
  return v.kind === "signed" ? `signed-${v.nonce}` : `chain-${v.txId ?? v.txHash ?? v.consensusAtMs}`;
}

function versionParam(v: HistoryVersionView): string {
  return v.kind === "signed" ? String(v.nonce) : (v.txId ?? "");
}

const rowStyle: React.CSSProperties = {
  borderTop: "1px solid var(--vs-border, #e5e7eb)",
  padding: "12px 0",
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const metaStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "baseline",
  fontSize: 14,
};

const kindStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.02em",
  textTransform: "uppercase",
};

const detailStyle: React.CSSProperties = {
  fontSize: 13,
  lineHeight: 1.6,
  background: "var(--vs-surface, #f9fafb)",
  border: "1px solid var(--vs-border, #e5e7eb)",
  borderRadius: 8,
  padding: "10px 12px",
  display: "flex",
  flexDirection: "column",
  gap: 4,
  overflowWrap: "anywhere",
};

export function PageHistoryList({
  versions,
  total,
  signedPastMissing,
  chainAvailable,
  username,
}: {
  versions: HistoryVersionView[];
  total: number;
  signedPastMissing: boolean;
  chainAvailable: boolean;
  username: string;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (versions.length === 0) return null;
  return (
    <div>
      {versions.map((v, i) => {
        const key = versionKey(v);
        const open = openKey === key;
        const signedAtMs = v.kind === "signed" ? Date.parse(v.issuedAt) : NaN;
        const dateLabel =
          v.kind === "signed"
            ? `Signed ${Number.isNaN(signedAtMs) ? "—" : formatDate(signedAtMs)}`
            : formatDate(v.consensusAtMs);
        const identity =
          v.kind === "signed"
            ? `#${v.nonce}`
            : (shortTxId(v.txId) ?? v.txHash?.slice(0, 18) ?? "on-chain");
        return (
          <article key={key} style={rowStyle}>
            <div style={metaStyle}>
              <span style={kindStyle}>{v.kind === "signed" ? "Signed update" : "On-chain"}</span>
              <span>{dateLabel}</span>
              {i === 0 && (
                <span style={{ fontSize: 12, fontWeight: 700 }}>Current</span>
              )}
              {v.kind === "on-chain" && v.isOriginal && (
                <span style={{ fontSize: 12 }}>Original page</span>
              )}
              <span className="vs-mono" style={{ fontSize: 12, opacity: 0.8 }}>
                {identity}
              </span>
            </div>
            <div style={{ fontSize: 14 }}>{v.summary}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 13 }}>
              {versionParam(v) && (
                <a href={`/${username}?v=${encodeURIComponent(versionParam(v))}`}>
                  View this version
                </a>
              )}
              {v.receipt?.hashscanUrl && (
                <a href={v.receipt.hashscanUrl} target="_blank" rel="noreferrer">
                  HashScan ↗
                </a>
              )}
              {v.receipt?.mirrorUrl && (
                <a href={v.receipt.mirrorUrl} target="_blank" rel="noreferrer">
                  Mirror node ↗
                </a>
              )}
              <button
                type="button"
                className="vs-btn vs-btn-ghost th-btn-sm"
                onClick={() => setOpenKey(open ? null : key)}
                aria-expanded={open}
              >
                {open ? "Hide details" : "Details"}
              </button>
            </div>
            {open && (
              <div style={detailStyle}>
                {v.kind === "signed" ? (
                  <>
                    <span>
                      Signed: {Number.isNaN(signedAtMs) ? v.issuedAt : formatDateTime(signedAtMs)}{" "}
                      (the owner&apos;s own signed time)
                    </span>
                    <span>
                      Received: {formatDateTime(v.receivedAtMs)} (our server — not chain time)
                    </span>
                    <span>
                      Signed by: <span className="vs-mono">{v.signerAccountId}</span>
                    </span>
                    <span>
                      Message: <span className="vs-mono">{v.message}</span>
                    </span>
                    <span>
                      Signature: <span className="vs-mono">{v.signature.slice(0, 24)}…</span>
                    </span>
                    <span>
                      CID: <span className="vs-mono">{v.cid}</span>
                    </span>
                    <span>
                      Edited from: <span className="vs-mono">{v.baseCid}</span>
                    </span>
                  </>
                ) : (
                  <>
                    <span>
                      On-chain time: {formatDateTime(v.consensusAtMs)} (consensus timestamp)
                    </span>
                    {v.txId && (
                      <span>
                        Transaction: <span className="vs-mono">{v.txId}</span>
                      </span>
                    )}
                    <span>
                      Signed by: <span className="vs-mono">{v.signerAccountId}</span>
                    </span>
                    <span>
                      CID: <span className="vs-mono">{v.cid}</span>
                    </span>
                    {v.prevCid && (
                      <span>
                        Previous CID: <span className="vs-mono">{v.prevCid}</span>
                      </span>
                    )}
                  </>
                )}
              </div>
            )}
          </article>
        );
      })}
      {!chainAvailable && (
        <p style={{ fontSize: 13, opacity: 0.85, marginTop: 8 }}>
          The on-chain chain couldn&apos;t be loaded right now — showing signed
          versions only. The list will fill in on a later visit.
        </p>
      )}
      {signedPastMissing && (
        <p style={{ fontSize: 13, opacity: 0.85, marginTop: 8 }}>
          Signed history starts when this feature shipped — earlier signed
          updates aren&apos;t listed. The on-chain versions above cover the
          page&apos;s whole life.
        </p>
      )}
      {total > versions.length && (
        <p style={{ fontSize: 13, opacity: 0.85, marginTop: 8 }}>
          Showing {versions.length} of {total} versions.
        </p>
      )}
    </div>
  );
}

export default function PageHistory({ username }: { username: string }) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<HistoryVersionView[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [signedPastMissing, setSignedPastMissing] = useState(false);
  const [chainAvailable, setChainAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchedRef = useRef(false);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const url =
          `/api/pages/${encodeURIComponent(username)}/history` +
          (cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
        const res = await fetch(url);
        if (!res.ok) throw new Error(`history request failed (${res.status})`);
        const data = await res.json();
        setVersions((prev) => (cursor ? [...prev, ...data.versions] : data.versions));
        setTotal(typeof data.total === "number" ? data.total : 0);
        setNextCursor(data.nextCursor ?? null);
        setSignedPastMissing(Boolean(data.signedPastMissing));
        setChainAvailable(data.chainAvailable !== false);
        setLoaded(true);
      } catch {
        setError("Couldn't load the version history right now.");
      } finally {
        setLoading(false);
      }
    },
    [username],
  );

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !fetchedRef.current) {
      fetchedRef.current = true;
      void load(null);
    }
  };

  return (
    <section aria-label="Page history" style={{ marginTop: 32 }}>
      <button
        type="button"
        className="vs-btn vs-btn-ghost"
        onClick={toggle}
        aria-expanded={open}
        style={{ fontWeight: 700 }}
      >
        {open ? "▾" : "▸"} Page history
        {loaded && total > 0 ? ` (${total} version${total === 1 ? "" : "s"})` : ""}
      </button>
      {open && (
        <div style={{ marginTop: 8 }}>
          {loading && versions.length === 0 && <p style={{ fontSize: 14 }}>Loading versions…</p>}
          {error && (
            <p className="th-error" role="alert" style={{ fontSize: 14 }}>
              {error}{" "}
              <button
                type="button"
                className="vs-btn vs-btn-ghost th-btn-sm"
                onClick={() => {
                  fetchedRef.current = false;
                  setError(null);
                  void load(null);
                }}
              >
                Retry
              </button>
            </p>
          )}
          {loaded && total <= 1 && !error && (
            <p style={{ fontSize: 14 }}>
              Only the original version so far — this page hasn&apos;t been
              updated since it was created.
            </p>
          )}
          {loaded && total > 1 && (
            <PageHistoryList
              versions={versions}
              total={total}
              signedPastMissing={signedPastMissing}
              chainAvailable={chainAvailable}
              username={username}
            />
          )}
          {loaded && nextCursor && (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="vs-btn vs-btn-ghost"
                onClick={() => void load(nextCursor)}
                disabled={loading}
              >
                {loading ? "Loading…" : "Load more versions"}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
