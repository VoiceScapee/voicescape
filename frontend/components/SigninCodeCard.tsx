"use client";

/**
 * SigninCodeCard — the page owner's sign-in code card: issue, rotate, and
 * revoke the per-page code that signs the owner in to Voicescape without
 * their wallet (no gas, no signature).
 *
 * What the code is and is NOT (shown in plain words on the card):
 * - It only signs the owner in to Voicescape, only on
 *   voicescape.vercel.app. It is NOT a wallet key, NOT a seed phrase,
 *   NOT a private key.
 * - It can post to the KV-backed surfaces (DMs, follows, reviews,
 *   workshop, guest comments, polls, pagechat) and meter Buddy chat.
 * - It can NEVER change page content, tip, publish, mint, or post to
 *   Town Hall — those still need the wallet. The wallet stays the
 *   secure backup for building, tips, and page changes.
 *
 * Security notes for future editors:
 * - The raw code is shown EXACTLY ONCE at issuance. It lives in React
 *   state only: never localStorage, never a cookie, never logged.
 * - Issue/rotate/revoke need a FULL wallet session that owns the page
 *   on-chain (the server proves ownership via the Registry). A code
 *   session can never manage codes — it gets a clear 403.
 * - One active code per page: issuing rotates, never stacks.
 */

import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/lib/session";

const WARNING =
  "This is NOT your wallet key, NOT a seed phrase, NOT a private key. It only signs you in to Voicescape, only on voicescape.vercel.app.";

type LoadState = "signed-out" | "loading" | "ready" | "error";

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

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function SigninCodeCard({ username }: { username: string }) {
  const { authHeader, isAuthenticated, session } = useSession();
  const [state, setState] = useState<LoadState>("loading");
  const [hasCode, setHasCode] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  const [freshCode, setFreshCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  // A code session can never manage codes — say so plainly instead of
  // showing a broken card. (The effective `session` is the wallet
  // session when one exists, else the code session.)
  const codeOnly = session?.authMethod === "code";

  const load = useCallback(async () => {
    if (!isAuthenticated || codeOnly) {
      setState("signed-out");
      return;
    }
    setState("loading");
    setError(null);
    try {
      const res = await fetch(
        `/api/auth/code/status?username=${encodeURIComponent(username)}`,
        { headers: authHeader() },
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        hasCode?: boolean;
        version?: number;
        createdAt?: number;
      } | null;
      if (!res.ok || !data?.ok) {
        setState("error");
        setError(data?.error ?? `Could not load the sign-in code status (HTTP ${res.status}).`);
        return;
      }
      setHasCode(!!data.hasCode);
      setVersion(typeof data.version === "number" ? data.version : null);
      setCreatedAt(typeof data.createdAt === "number" ? data.createdAt : null);
      setState("ready");
    } catch {
      setState("error");
      setError("Could not load the sign-in code status — check your connection and try again.");
    }
  }, [username, isAuthenticated, codeOnly, authHeader]);

  useEffect(() => {
    void load();
  }, [load]);

  async function callApi(
    path: string,
  ): Promise<{ ok: boolean; code?: string; error?: string }> {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader() },
      body: JSON.stringify({ username }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      code?: string;
      error?: string;
    } | null;
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? `Request failed (HTTP ${res.status}).` };
    }
    return { ok: true, code: data.code };
  }

  async function issueOrRotate(rotate: boolean) {
    setBusy(true);
    setError(null);
    setFreshCode(null);
    const r = await callApi(rotate ? "/api/auth/code/rotate" : "/api/auth/code/issue");
    setBusy(false);
    if (!r.ok || !r.code) {
      setError(r.error ?? "Could not make a sign-in code.");
      return;
    }
    setFreshCode(r.code);
    await load();
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    const r = await callApi("/api/auth/code/revoke");
    setBusy(false);
    setConfirmRevoke(false);
    if (!r.ok) {
      setError(r.error ?? "Could not revoke the sign-in code.");
      return;
    }
    setFreshCode(null);
    await load();
  }

  async function copyCode() {
    if (!freshCode) return;
    try {
      await navigator.clipboard.writeText(freshCode);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = freshCode;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  if (!isAuthenticated || codeOnly) {
    return (
      <div style={CARD}>
        <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>
          Your sign-in code
        </div>
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, margin: 0 }}>
          {codeOnly
            ? "You're signed in with a sign-in code — sign in with your wallet to manage this page's code."
            : "Sign in with your wallet to get this page's sign-in code."}
        </p>
      </div>
    );
  }

  return (
    <div style={CARD}>
      <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>
        Your sign-in code
      </div>
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
        Sign in and post on Voicescape without your wallet — no gas, no signature. Your wallet
        stays the secure backup for building, tips, and page changes.
      </p>
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
        <strong style={{ color: "var(--vs-text)" }}>{WARNING}</strong>
      </p>
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
        It can&apos;t change your page, tip, publish, or post to Town Hall — those still need
        your wallet.
      </p>

      {state === "loading" && (
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)" }}>Loading…</p>
      )}
      {state === "error" && error && (
        <p style={{ fontSize: 13.5, color: "#ff9a9a" }}>{error}</p>
      )}

      {freshCode && (
        <div
          style={{
            marginTop: 12,
            padding: 16,
            borderRadius: 10,
            border: "2px solid var(--vs-accent)",
            background: "var(--vs-bg)",
          }}
        >
          <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 8 }}>
            Your sign-in code — shown once, never again
          </div>
          <div
            className="vs-mono"
            style={{
              fontSize: 18,
              letterSpacing: 2,
              textAlign: "center",
              wordBreak: "break-all",
              padding: 12,
              borderRadius: 8,
              background: "var(--vs-panel)",
              border: "1px solid var(--vs-border)",
              color: "var(--vs-text)",
            }}
          >
            {freshCode}
          </div>
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
            Save it somewhere safe now — after you leave this box, no one (not even you) can see
            it again. If you lose it, rotate for a fresh one below.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button style={BTN_PRIMARY} onClick={() => void copyCode()}>
              {copied ? "Copied ✓" : "Copy code"}
            </button>
            <button
              style={BTN_QUIET}
              onClick={() => {
                setFreshCode(null);
                setCopied(false);
              }}
            >
              I&apos;ve saved it
            </button>
          </div>
        </div>
      )}

      {state === "ready" && !freshCode && (
        <div style={{ marginTop: 12 }}>
          {hasCode ? (
            <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6 }}>
              ● A sign-in code is active for <strong style={{ color: "var(--vs-text)" }}>/{username}</strong>
              {version !== null ? ` (version ${version})` : ""}
              {createdAt !== null ? `, made ${fmtDate(createdAt)}` : ""}.
            </div>
          ) : (
            <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6 }}>
              No sign-in code yet for <strong style={{ color: "var(--vs-text)" }}>/{username}</strong>.
            </div>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
            {!hasCode && (
              <button style={BTN_PRIMARY} onClick={() => void issueOrRotate(false)} disabled={busy}>
                {busy ? "Making…" : "Get your sign-in code"}
              </button>
            )}
            {hasCode && (
              <>
                <button style={BTN_QUIET} onClick={() => void issueOrRotate(true)} disabled={busy}>
                  {busy ? "Rotating…" : "Rotate code"}
                </button>
                {!confirmRevoke ? (
                  <button style={BTN_DANGER} onClick={() => setConfirmRevoke(true)} disabled={busy}>
                    Revoke code
                  </button>
                ) : (
                  <button style={BTN_DANGER} onClick={() => void revoke()} disabled={busy}>
                    {busy ? "Revoking…" : "Really revoke? This signs out every device using the code."}
                  </button>
                )}
              </>
            )}
          </div>
          {error && (
            <p style={{ fontSize: 13.5, color: "#ff9a9a", marginTop: 10 }}>{error}</p>
          )}
        </div>
      )}
    </div>
  );
}
