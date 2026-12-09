"use client";

/**
 * PasskeyManager — enroll, list, and remove WebAuthn passkeys on the
 * account (Variant B: passkey daily + code as bootstrap/recovery).
 *
 * - Enroll ("Add a passkey to this device"): face/fingerprint, one tap.
 *   Needs a code or wallet session — a passkey session alone cannot add
 *   another passkey (the server requires a different credential as the
 *   proof, and the session layer enforces the same rule).
 * - List: label, created, last used — from GET /api/auth/passkeys/list.
 * - Remove: with confirm. The server requires a code or wallet session
 *   for removal (a passkey session gets 403) — when the caller is on a
 *   passkey session only, this says so plainly and asks them to sign in
 *   with their code or wallet first.
 *
 * The passkey's private key never leaves the device; the server holds
 * only the public key. A passkey signs you in to Voicescape — it can
 * never move money or sign page content; those still need the wallet.
 * 375px-safe: rows wrap, inline styles + var(--vs-*) tokens.
 */

import { useCallback, useEffect, useState } from "react";
import { useSession, type PasskeyCredential } from "@/lib/session";

const CARD: React.CSSProperties = {
  border: "1px solid var(--vs-border)",
  borderRadius: 12,
  padding: "14px 16px",
  marginTop: 12,
  background: "var(--vs-panel)",
};

const BTN: React.CSSProperties = {
  borderRadius: 8,
  padding: "8px 16px",
  fontWeight: 700,
  fontSize: 13,
  cursor: "pointer",
};

const BTN_PRIMARY: React.CSSProperties = {
  ...BTN,
  background: "var(--vs-accent)",
  border: "none",
  color: "#fff",
};

const BTN_QUIET: React.CSSProperties = {
  ...BTN,
  background: "transparent",
  border: "1px solid var(--vs-border)",
  color: "var(--vs-text)",
};

const BTN_DANGER: React.CSSProperties = {
  ...BTN,
  background: "rgba(255, 90, 90, 0.12)",
  border: "1px solid rgba(255, 90, 90, 0.45)",
  color: "#ff9a9a",
};

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return "never";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function PasskeyManager({ username }: { username?: string }) {
  const {
    isAuthenticated,
    session,
    codeSession,
    codeUsername,
    passkeyUsername,
    enrollPasskey,
    listPasskeys,
    removePasskey,
  } = useSession();
  const [credentials, setCredentials] = useState<PasskeyCredential[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  // The effective session is the wallet session when one exists, else
  // passkey, else code. Managing passkeys needs a code or wallet session
  // — a passkey-only session cannot enroll, list, or remove (server 403).
  const hasCodeSession = !!codeSession;
  const hasWalletSession = !!session && session.authMethod !== "code" && session.authMethod !== "passkey";
  const canManage = hasCodeSession || hasWalletSession;
  const effectiveUsername = username ?? codeUsername ?? passkeyUsername ?? session?.username ?? null;

  const load = useCallback(async () => {
    if (!isAuthenticated || !canManage || !effectiveUsername) {
      setCredentials(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await listPasskeys();
      setCredentials(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your passkeys.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, canManage, effectiveUsername, listPasskeys]);

  useEffect(() => {
    void load();
  }, [load]);

  async function enroll() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // Wallet sessions carry no handle in the token — pass the page's
      // handle so the server can prove on-chain ownership (or bootstrap
      // the account record) for a wallet-first enrollment.
      const r = await enrollPasskey(label.trim() || undefined, effectiveUsername ?? undefined);
      setNotice(
        `Passkey added to this device${r.label ? ` (“${r.label}”)` : ""}. Sign in with your face or fingerprint next time — nothing to type.`,
      );
      setLabel("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add a passkey.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(credentialId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const count = await removePasskey(credentialId);
      setConfirmRemove(null);
      setNotice(
        count === 0
          ? "Passkey removed. Your sign-in code is still your daily sign-in — add a new passkey any time."
          : "Passkey removed.",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove that passkey.");
    } finally {
      setBusy(false);
    }
  }

  if (!isAuthenticated) {
    return (
      <div style={CARD}>
        <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>Passkeys</div>
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, margin: 0 }}>
          Sign in to add a passkey to this device.
        </p>
      </div>
    );
  }

  return (
    <div style={CARD}>
      <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>Passkeys</div>
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
        A passkey signs you in with your face or fingerprint — nothing to type, and it only
        works on voicescape.app. It can never move money or change your page; those still need
        your wallet.
      </p>

      {!canManage && (
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
          You&apos;re signed in with a passkey only — to add, see, or remove passkeys, sign in
          with your sign-in code or your wallet first.
        </p>
      )}

      {canManage && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Name this device (optional, e.g. My phone)"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              style={{
                flex: "1 1 180px",
                minWidth: 0,
                padding: "9px 10px",
                borderRadius: 8,
                border: "1px solid var(--vs-border)",
                background: "var(--vs-panel)",
                color: "var(--vs-text)",
                fontFamily: "var(--vs-font)",
                fontSize: 14,
              }}
            />
            <button style={BTN_PRIMARY} onClick={() => void enroll()} disabled={busy}>
              {busy ? "Adding…" : "Add a passkey to this device"}
            </button>
          </div>

          {loading && (
            <p style={{ fontSize: 13.5, color: "var(--vs-muted)", marginTop: 12 }}>Loading…</p>
          )}
          {!loading && credentials !== null && credentials.length === 0 && (
            <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 12 }}>
              No passkeys yet for <strong style={{ color: "var(--vs-text)" }}>/{effectiveUsername}</strong>.
              Your sign-in code still works as your daily sign-in.
            </p>
          )}
          {!loading && credentials !== null && credentials.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              {credentials.map((c) => (
                <div
                  key={c.credentialId}
                  style={{
                    display: "flex",
                    gap: 10,
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "10px 12px",
                    borderRadius: 8,
                    border: "1px solid var(--vs-border)",
                    background: "var(--vs-bg)",
                  }}
                >
                  <div style={{ fontSize: 13.5, color: "var(--vs-text)", lineHeight: 1.6, minWidth: 0, overflowWrap: "anywhere" }}>
                    <strong>{c.label ?? "Passkey"}</strong>
                    <span style={{ color: "var(--vs-muted)" }}>
                      {" "}· added {fmtDate(c.createdAt)} · last used {fmtDate(c.lastUsedAt)}
                      {c.deviceType ? ` · ${c.deviceType}` : ""}
                    </span>
                  </div>
                  {confirmRemove === c.credentialId ? (
                    <button style={BTN_DANGER} onClick={() => void remove(c.credentialId)} disabled={busy}>
                      {busy ? "Removing…" : "Really remove this passkey?"}
                    </button>
                  ) : (
                    <button style={BTN_QUIET} onClick={() => setConfirmRemove(c.credentialId)} disabled={busy}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {notice && (
        <p style={{ fontSize: 13.5, color: "var(--vs-text)", marginTop: 10, lineHeight: 1.6 }}>{notice}</p>
      )}
      {error && (
        <p role="alert" style={{ fontSize: 13.5, color: "#ff9a9a", marginTop: 10, lineHeight: 1.6 }}>
          {error}
        </p>
      )}
    </div>
  );
}
