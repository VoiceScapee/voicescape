"use client";

/**
 * /account — the account screen for the unified login (Variant B:
 * passkey daily + code as bootstrap/recovery).
 *
 * Gated by RequireSession: any of the three credentials (wallet, code,
 * passkey) gets in. Renders the SigninCodeCard (account metadata,
 * recovery codes, wallet attach, sign-out-everywhere, audit) and the
 * PasskeyManager as siblings — the card's own embedded passkey section
 * is switched off here so the manager renders exactly once.
 *
 * The handle comes from the session when the user signed in with a
 * code or passkey. A wallet-only session carries no handle, so the page
 * asks for the page name once and loads the card for it (the wallet
 * session still proves ownership server-side).
 *
 * 375px-safe: single column, padded, wrapping rows, inline styles +
 * var(--vs-*) tokens.
 */

import { useState } from "react";
import { RequireSession, useSession } from "@/lib/session";
import SigninCodeCard from "@/components/SigninCodeCard";
import PasskeyManager from "@/components/PasskeyManager";
import FundingPanel from "@/components/FundingPanel";

function AccountContent() {
  const { codeUsername, passkeyUsername, session } = useSession();
  const sessionUsername = codeUsername ?? passkeyUsername ?? session?.username ?? null;
  const [handleInput, setHandleInput] = useState("");
  const [handle, setHandle] = useState<string | null>(sessionUsername);
  const [handleError, setHandleError] = useState<string | null>(null);

  function submitHandle() {
    const h = handleInput.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,32}$/.test(h)) {
      setHandleError("Enter your page name (3–32 letters, numbers, _ or -).");
      return;
    }
    setHandleError(null);
    setHandle(h);
  }

  return (
    <main
      style={{
        maxWidth: 640,
        margin: "0 auto",
        padding: "24px 16px 48px",
        boxSizing: "border-box",
      }}
    >
      <h1 style={{ fontSize: 22, fontWeight: 700, color: "var(--vs-text)", margin: "0 0 4px" }}>
        Your account
      </h1>
      <p style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6, margin: "0 0 8px" }}>
        {handle
          ? `Signed in as /${handle} — your sign-in code, passkeys, and sessions live here.`
          : "Your sign-in code, passkeys, and sessions live here."}{" "}
        Nothing here costs anything — no gas, no fee, ever.
      </p>

      {!handle && (
        <div
          style={{
            border: "1px solid var(--vs-border)",
            borderRadius: 12,
            padding: "14px 16px",
            marginTop: 12,
            background: "var(--vs-panel)",
          }}
        >
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
            You&apos;re signed in with your wallet, which doesn&apos;t carry a page name. Enter
            the page name to manage its sign-in code and passkeys.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              value={handleInput}
              onChange={(e) => setHandleInput(e.target.value)}
              placeholder="Your page name"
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
            <button
              onClick={submitHandle}
              style={{
                borderRadius: 8,
                padding: "8px 16px",
                fontWeight: 700,
                fontSize: 13,
                cursor: "pointer",
                background: "var(--vs-accent)",
                border: "none",
                color: "#fff",
              }}
            >
              Show account
            </button>
          </div>
          {handleError && (
            <p role="alert" style={{ fontSize: 13.5, color: "#ff9a9a", marginTop: 8 }}>
              {handleError}
            </p>
          )}
        </div>
      )}

      {handle && (
        <>
          <SigninCodeCard username={handle} showPasskeys={false} />
          <PasskeyManager username={handle} />
        </>
      )}

      {/* Funding route in settings (Phase 2): top up your own Hedera
          wallet from another network — display/link only. */}
      <FundingPanel />
    </main>
  );
}

export default function AccountPage() {
  return (
    <RequireSession
      title="Your account"
      description="Sign in with your wallet, your sign-in code, or a passkey to manage your account."
    >
      <AccountContent />
    </RequireSession>
  );
}
