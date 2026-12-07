"use client";

/**
 * DisplayOnceCodes — the shared display-once screen for a fresh sign-in
 * code and its recovery codes (signup, recovery, rotation, publish).
 *
 * The codes are shown EXACTLY ONCE. They live in React state only in the
 * caller: never localStorage, never a cookie, never logged, never in a
 * URL. This component renders what it is given and copies it on tap —
 * it stores nothing itself.
 *
 * Plain-words rules shown here, every time (design §5.3/§6a/§9):
 * - "shown once, never again"
 * - "never screenshot this — print these or write them down"
 * - "This is NOT your wallet key, NOT a seed phrase, NOT a private key.
 *   It only signs you in to Voicescape, only on voicescape.app."
 * - "Voicescape will never ask for your sign-in code."
 *
 * 375px-safe: the code wraps (break-all), recovery codes stack, buttons
 * wrap. Inline styles + var(--vs-*) tokens, like the rest of the cards.
 */

import { useState } from "react";

const CARD: React.CSSProperties = {
  border: "2px solid var(--vs-accent)",
  borderRadius: 12,
  padding: "16px",
  marginTop: 12,
  background: "var(--vs-bg)",
  maxWidth: "100%",
  boxSizing: "border-box",
};

const BTN_PRIMARY: React.CSSProperties = {
  borderRadius: 8,
  padding: "8px 16px",
  fontWeight: 700,
  fontSize: 13,
  cursor: "pointer",
  background: "var(--vs-accent)",
  border: "none",
  color: "#fff",
};

const BTN_QUIET: React.CSSProperties = {
  borderRadius: 8,
  padding: "8px 16px",
  fontWeight: 700,
  fontSize: 13,
  cursor: "pointer",
  background: "transparent",
  border: "1px solid var(--vs-border)",
  color: "var(--vs-text)",
};

/** Group a 16-char code as XXXX-XXXX-XXXX-XXXX for reading. */
export function groupSigninCode(code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.replace(/(.{4})(?=.)/g, "$1-");
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
}

export default function DisplayOnceCodes({
  code,
  recoveryCodes,
  title = "Your sign-in code",
  note,
  onDone,
}: {
  /** The fresh 16-char account code (raw or grouped — grouped on render). */
  code: string;
  /** The fresh set of 8 single-use recovery codes, when the server returned one. */
  recoveryCodes?: string[];
  title?: string;
  /** Extra one-line note, e.g. "This replaces your old code." */
  note?: string;
  /** Called when the user confirms they saved everything. */
  onDone: () => void;
}) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const grouped = groupSigninCode(code);

  return (
    <div style={CARD} role="status">
      <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 4 }}>
        {title} — shown once, never again
      </div>
      {note && (
        <p style={{ fontSize: 13.5, color: "var(--vs-text)", lineHeight: 1.6, margin: "0 0 8px" }}>
          <strong>{note}</strong>
        </p>
      )}
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
        Save these somewhere safe now — after you leave this box, no one (not even you) can see
        them again. Never screenshot this — print these or write them down, and keep them
        somewhere that isn&apos;t this phone.
      </p>
      <div
        className="vs-mono"
        style={{
          fontSize: 18,
          letterSpacing: 2,
          textAlign: "center",
          wordBreak: "break-all",
          overflowWrap: "anywhere",
          padding: 12,
          borderRadius: 8,
          background: "var(--vs-panel)",
          border: "1px solid var(--vs-border)",
          color: "var(--vs-text)",
        }}
      >
        {grouped}
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
        <button
          style={BTN_PRIMARY}
          onClick={() => {
            void copyText(grouped).then(() => {
              setCopiedCode(true);
              setTimeout(() => setCopiedCode(false), 2500);
            });
          }}
        >
          {copiedCode ? "Copied ✓" : "Copy code"}
        </button>
      </div>

      {recoveryCodes && recoveryCodes.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 4 }}>
            Your {recoveryCodes.length} recovery codes — each works once
          </div>
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
            If you lose your sign-in code and have no wallet, a recovery code is the only way
            back. Using one makes a new sign-in code and a fresh set of recovery codes.
          </p>
          <div
            className="vs-mono"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              wordBreak: "break-all",
              overflowWrap: "anywhere",
              padding: 12,
              borderRadius: 8,
              background: "var(--vs-panel)",
              border: "1px solid var(--vs-border)",
              color: "var(--vs-text)",
            }}
          >
            {recoveryCodes.map((rc) => (
              <span key={rc}>{groupSigninCode(rc)}</span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
            <button
              style={BTN_QUIET}
              onClick={() => {
                void copyText(recoveryCodes.map(groupSigninCode).join("\n")).then(() => {
                  setCopiedAll(true);
                  setTimeout(() => setCopiedAll(false), 2500);
                });
              }}
            >
              {copiedAll ? "Copied ✓" : "Copy all recovery codes"}
            </button>
          </div>
        </div>
      )}

      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
        <strong style={{ color: "var(--vs-text)" }}>
          This is NOT your wallet key, NOT a seed phrase, NOT a private key. It only signs you
          in to Voicescape, only on voicescape.app.
        </strong>
      </p>
      <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
        Voicescape will never ask for your sign-in code. If anyone asks for it — in a message, a
        DM, or a support chat — don&apos;t send it. There is no email to reset this: your code
        and your recovery codes are the account.
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
        <button style={BTN_PRIMARY} onClick={onDone}>
          I&apos;ve saved them
        </button>
      </div>
    </div>
  );
}
