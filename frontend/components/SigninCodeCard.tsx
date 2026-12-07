"use client";

/**
 * SigninCodeCard — the account's sign-in code card: issue, rotate, and
 * revoke the per-page code that signs the owner in to Voicescape without
 * their wallet (no gas, no signature), plus the unified-login account
 * surface: recovery codes, passkeys, wallet attach, sign-out-everywhere,
 * and the audit trail.
 *
 * What the code is and is NOT (shown in plain words on the card):
 * - It only signs the owner in to Voicescape, only on voicescape.app.
 *   It is NOT a wallet key, NOT a seed phrase, NOT a private key.
 * - It can post to the KV-backed surfaces (DMs, follows, reviews,
 *   workshop, guest comments, polls, pagechat) and meter Buddy chat.
 * - It can NEVER change page content, tip, publish, mint, or post to
 *   Town Hall — those still need the wallet. The wallet stays the
 *   secure backup for building, tips, and page changes. Content
 *   updates stay wallet-only: the code is never offered as a way to
 *   sign a page update.
 *
 * Who can do what:
 * - Wallet session: issue / rotate / revoke the code (wallet proof),
 *   plus everything below.
 * - Code or passkey session: see the account, recovery-codes-remaining,
 *   make a new set (rotate with a recovery code as the proof — the old
 *   code dies everywhere), enroll/list/remove passkeys, attach a wallet,
 *   sign out everywhere, read the audit trail. Issue/revoke still need
 *   the wallet — the card says so plainly instead of showing a broken
 *   button.
 *
 * Security notes for future editors:
 * - The raw code is shown EXACTLY ONCE at issuance. It lives in React
 *   state only: never localStorage, never a cookie, never logged.
 *   DisplayOnceCodes renders it; this card never stores it.
 * - One active code per page: issuing rotates, never stacks. The screen
 *   says "this replaces your old code" whenever a rotation happens.
 * - Rotating from a code session (recovery-code proof) kills that
 *   session's token server-side (codeVer bump) — the card signs the
 *   local code session out after the user saves the new code.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession, type AccountInfo } from "@/lib/session";
import DisplayOnceCodes from "@/components/DisplayOnceCodes";
import PasskeyManager from "@/components/PasskeyManager";

const WARNING =
  "This is NOT your wallet key, NOT a seed phrase, NOT a private key. It only signs you in to Voicescape, only on voicescape.app.";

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

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return "never";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function SigninCodeCard({
  username,
  autoIssue = false,
  showPasskeys = true,
}: {
  username: string;
  /**
   * When true (builder post-publish), issue the code once as soon as
   * the wallet session is ready and show it once — instead of waiting
   * for the owner to tap "Get your sign-in code". Issue rotates when a
   * code already exists, and the screen says so.
   */
  autoIssue?: boolean;
  /** Set false when the caller renders <PasskeyManager /> itself (the /account page). */
  showPasskeys?: boolean;
}) {
  const {
    authHeader,
    isAuthenticated,
    session,
    signOutCode,
    signOutEverywhere,
    attachWallet,
  } = useSession();
  const [state, setState] = useState<LoadState>("loading");
  const [hasCode, setHasCode] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [freshCode, setFreshCode] = useState<string | null>(null);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [freshNote, setFreshNote] = useState<string | undefined>(undefined);
  const [freshInvalidatesSession, setFreshInvalidatesSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);
  const [signOutAllBusy, setSignOutAllBusy] = useState(false);
  const [newSetCode, setNewSetCode] = useState("");
  const [newSetBusy, setNewSetBusy] = useState(false);
  const [newSetError, setNewSetError] = useState<string | null>(null);
  const autoIssueAttempted = useRef(false);

  // The effective session is the wallet session when one exists, else
  // passkey, else code. A code/passkey session manages the account
  // (recovery, passkeys, sign-out-everywhere); only the wallet mints
  // or revokes a code by wallet proof.
  const accountSession = session?.authMethod === "code" || session?.authMethod === "passkey";
  const walletSession = !!session && !accountSession;

  const loadAccount = useCallback(async (): Promise<AccountInfo | null> => {
    const url = walletSession
      ? `/api/auth/code/account?username=${encodeURIComponent(username)}`
      : "/api/auth/code/account";
    try {
      const res = await fetch(url, { headers: authHeader() });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        username?: string;
        kind?: "handle" | "page";
        ownerAddress?: string | null;
        hasCode?: boolean;
        codeVersion?: number | null;
        passkeyCount?: number;
        recoveryCodesRemaining?: number;
        createdAt?: number | null;
        lastRecoveryUse?: number | null;
        walletBoundAt?: number | null;
        audit?: { ts: number; action: string; detail?: string }[];
      } | null;
      if (!res.ok || !data?.ok || typeof data.username !== "string") return null;
      return {
        username: data.username,
        kind: data.kind === "page" ? "page" : "handle",
        ownerAddress: typeof data.ownerAddress === "string" ? data.ownerAddress : null,
        // The server sends no hasCode flag — a code exists exactly when
        // the endpoint succeeds with a version (it 404s with no record).
        hasCode: typeof data.codeVersion === "number",
        codeVersion: typeof data.codeVersion === "number" ? data.codeVersion : null,
        passkeyCount: typeof data.passkeyCount === "number" ? data.passkeyCount : 0,
        recoveryCodesRemaining:
          typeof data.recoveryCodesRemaining === "number" ? data.recoveryCodesRemaining : 0,
        createdAt: typeof data.createdAt === "number" ? data.createdAt : null,
        lastRecoveryUse: typeof data.lastRecoveryUse === "number" ? data.lastRecoveryUse : null,
        walletBoundAt: typeof data.walletBoundAt === "number" ? data.walletBoundAt : null,
        audit: Array.isArray(data.audit) ? data.audit : [],
      };
    } catch {
      return null;
    }
  }, [username, walletSession, authHeader]);

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      setState("signed-out");
      return;
    }
    setState("loading");
    setError(null);
    setAccount(null);
    if (accountSession) {
      // A code/passkey session reads its own account — no wallet proof.
      const acct = await loadAccount();
      if (acct) {
        setAccount(acct);
        setHasCode(acct.hasCode);
        setVersion(acct.codeVersion);
        setCreatedAt(acct.createdAt);
        setState("ready");
      } else {
        setState("error");
        setError("Could not load your account — check your connection and try again.");
      }
      return;
    }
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
      setAccount(await loadAccount());
      setState("ready");
    } catch {
      setState("error");
      setError("Could not load the sign-in code status — check your connection and try again.");
    }
  }, [username, isAuthenticated, accountSession, authHeader, loadAccount]);

  useEffect(() => {
    void load();
  }, [load]);

  async function callApi(
    path: string,
    body?: Record<string, string>,
  ): Promise<{ ok: boolean; code?: string; recoveryCodes?: string[]; rotated?: boolean; error?: string }> {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader() },
      body: JSON.stringify({ username, ...(body ?? {}) }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      code?: string;
      recoveryCodes?: string[];
      rotated?: boolean;
      error?: string;
    } | null;
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? `Request failed (HTTP ${res.status}).` };
    }
    return { ok: true, code: data.code, recoveryCodes: data.recoveryCodes, rotated: data.rotated };
  }

  function showFreshCode(code: string, recoveryCodes?: string[], rotated?: boolean) {
    setFreshCode(code);
    setFreshRecoveryCodes(recoveryCodes && recoveryCodes.length > 0 ? recoveryCodes : null);
    setFreshNote(
      rotated
        ? "This replaces your old code — the old one stops working everywhere, immediately."
        : undefined,
    );
  }

  async function issueOrRotate(rotate: boolean) {
    setBusy(true);
    setError(null);
    setFreshCode(null);
    setFreshRecoveryCodes(null);
    setFreshNote(undefined);
    const r = await callApi(rotate ? "/api/auth/code/rotate" : "/api/auth/code/issue");
    setBusy(false);
    if (!r.ok || !r.code) {
      setError(r.error ?? "Could not make a sign-in code.");
      return;
    }
    showFreshCode(r.code, r.recoveryCodes, r.rotated);
    await load();
  }

  // Builder post-publish: mint the code once, automatically, and show
  // it once. Guarded to a single attempt per mount.
  useEffect(() => {
    if (!autoIssue || autoIssueAttempted.current) return;
    if (state !== "ready" || !walletSession) return;
    autoIssueAttempted.current = true;
    void issueOrRotate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoIssue, state, walletSession]);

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
    setFreshRecoveryCodes(null);
    await load();
  }

  /**
   * Make a new set of recovery codes from a code/passkey session: rotate
   * with a recovery code as the proof. This also makes a NEW sign-in
   * code — the old one dies everywhere, including the token this device
   * is signed in with. The new code is shown once; after the user saves
   * it, the dead local code session is signed out.
   */
  async function makeNewSet() {
    const words = newSetCode.trim().split(/\s+/).filter(Boolean);
    if (words.length === 12 || words.length === 24) {
      setNewSetError(
        "That looks like a wallet recovery phrase (12 or 24 words). Never enter your recovery phrase here — a recovery code is 16 letters and numbers in 4 groups.",
      );
      return;
    }
    const code = newSetCode.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 16) {
      setNewSetError("Enter one 16-character recovery code (4 groups of 4).");
      return;
    }
    setNewSetBusy(true);
    setNewSetError(null);
    setError(null);
    const r = await callApi("/api/auth/code/rotate", { recoveryCode: code });
    setNewSetBusy(false);
    if (!r.ok || !r.code) {
      setNewSetError(r.error ?? "That recovery code didn't work.");
      return;
    }
    setNewSetCode("");
    setFreshInvalidatesSession(true);
    showFreshCode(r.code, r.recoveryCodes, true);
    await load();
  }

  async function attach() {
    setAttachBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await attachWallet();
      setNotice(
        r.signInAgain
          ? `Wallet linked — ${r.ownerAddress} is now the wallet for /${r.username}. Sign in again with your code once, then you're set.`
          : `Wallet linked — ${r.ownerAddress} is now the wallet for /${r.username}.`,
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not link that wallet.");
    } finally {
      setAttachBusy(false);
    }
  }

  async function signOutAll() {
    setSignOutAllBusy(true);
    setError(null);
    setNotice(null);
    try {
      await signOutEverywhere();
      setNotice("Signed out everywhere — every device is signed out. Your sign-in code still works.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign out everywhere.");
    } finally {
      setSignOutAllBusy(false);
    }
  }

  function dismissFreshCode() {
    setFreshCode(null);
    setFreshRecoveryCodes(null);
    setFreshNote(undefined);
    if (freshInvalidatesSession) {
      // The rotation killed this device's code token server-side —
      // sign the dead local session out so the UI stops pretending
      // it is signed in.
      setFreshInvalidatesSession(false);
      void signOutCode();
    }
  }

  const walletBound = !!account?.ownerAddress;

  return (
    <div style={CARD}>
      {freshCode && (
        <DisplayOnceCodes
          code={freshCode}
          recoveryCodes={freshRecoveryCodes ?? undefined}
          title="Your sign-in code"
          note={freshNote}
          onDone={dismissFreshCode}
        />
      )}

      <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>
        Your sign-in code
      </div>

      {!isAuthenticated && (
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, margin: 0 }}>
          Sign in with your wallet to get this page&apos;s sign-in code.
        </p>
      )}

      {isAuthenticated && accountSession && (
        <>
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6, marginTop: 0 }}>
            You&apos;re signed in with a {session?.authMethod === "passkey" ? "passkey" : "sign-in code"} —
            no wallet needed for daily use. Sign in with your wallet to manage this page&apos;s
            code (make a new one, revoke it).
          </p>
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
            <strong style={{ color: "var(--vs-text)" }}>{WARNING}</strong>
          </p>
          <p style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
            It can&apos;t change your page, tip, publish, or post to Town Hall — those still need
            your wallet. A code or passkey can never sign a page update.
          </p>
        </>
      )}

      {isAuthenticated && walletSession && (
        <>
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
        </>
      )}

      {state === "loading" && isAuthenticated && (
        <p style={{ fontSize: 13.5, color: "var(--vs-muted)" }}>Loading…</p>
      )}
      {state === "error" && error && (
        <p style={{ fontSize: 13.5, color: "#ff9a9a" }}>{error}</p>
      )}

      {isAuthenticated && state === "ready" && walletSession && !freshCode && (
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

      {isAuthenticated && state === "ready" && account && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>
            Account — /{account.username}
          </div>
          <div style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.8 }}>
            <div>
              Type: <strong style={{ color: "var(--vs-text)" }}>{account.kind === "page" ? "Blockpage" : "Handle (no page yet)"}</strong>
            </div>
            <div>
              Wallet:{" "}
              <strong style={{ color: "var(--vs-text)" }}>
                {account.ownerAddress ? account.ownerAddress : "No wallet linked yet"}
              </strong>
            </div>
            <div>
              Sign-in code:{" "}
              <strong style={{ color: "var(--vs-text)" }}>
                {account.hasCode ? `active${account.codeVersion !== null ? ` (version ${account.codeVersion})` : ""}` : "none yet"}
              </strong>
            </div>
            <div>
              Passkeys: <strong style={{ color: "var(--vs-text)" }}>{account.passkeyCount}</strong>
            </div>
            <div>
              Recovery codes left:{" "}
              <strong style={{ color: "var(--vs-text)" }}>{account.recoveryCodesRemaining}</strong>
            </div>
            <div>Account made: {fmtDate(account.createdAt)}</div>
            {account.lastRecoveryUse !== null && (
              <div>Last recovery-code use: {fmtDate(account.lastRecoveryUse)}</div>
            )}
            {account.walletBoundAt !== null && <div>Wallet linked: {fmtDate(account.walletBoundAt)}</div>}
          </div>

          {accountSession && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
                Need a fresh set of recovery codes? Enter one recovery code — it makes a new
                sign-in code too, and your old code stops working everywhere, immediately.
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                <input
                  value={newSetCode}
                  onChange={(e) => setNewSetCode(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  className="vs-mono"
                  style={{
                    flex: "1 1 180px",
                    minWidth: 0,
                    padding: "9px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--vs-border)",
                    background: "var(--vs-panel)",
                    color: "var(--vs-text)",
                    fontSize: 14,
                    textTransform: "uppercase",
                  }}
                />
                <button style={BTN_QUIET} onClick={() => void makeNewSet()} disabled={newSetBusy}>
                  {newSetBusy ? "Making…" : "Make a new set"}
                </button>
              </div>
              {newSetError && (
                <p role="alert" style={{ fontSize: 13.5, color: "#ff9a9a", marginTop: 8 }}>
                  {newSetError}
                </p>
              )}
            </div>
          )}

          {!walletBound && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
                No wallet is linked to this account yet. Link one to receive revenue and use the
                contracts — the wallet signs each money action itself, and your code session never
                gains money scope.
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
                <button style={BTN_PRIMARY} onClick={() => void attach()} disabled={attachBusy}>
                  {attachBusy ? "Linking…" : "Link a wallet"}
                </button>
              </div>
            </div>
          )}

          {showPasskeys && <PasskeyManager username={username} />}

          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 13.5, color: "var(--vs-muted)", lineHeight: 1.6 }}>
              Lost a device? Sign out everywhere — every session on every device dies at once.
              Your sign-in code still works.
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
              <button style={BTN_DANGER} onClick={() => void signOutAll()} disabled={signOutAllBusy}>
                {signOutAllBusy ? "Signing out…" : "Sign out everywhere"}
              </button>
            </div>
          </div>

          {account.audit.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontWeight: 700, color: "var(--vs-text)", marginBottom: 6 }}>
                Recent activity
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {account.audit.map((entry, i) => (
                  <div
                    key={`${entry.ts}-${i}`}
                    style={{ fontSize: 13, color: "var(--vs-muted)", lineHeight: 1.6, overflowWrap: "anywhere" }}
                  >
                    {fmtDate(entry.ts)} — <strong style={{ color: "var(--vs-text)" }}>{entry.action}</strong>
                    {entry.detail ? ` — ${entry.detail}` : ""}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {notice && (
        <p style={{ fontSize: 13.5, color: "var(--vs-text)", marginTop: 12, lineHeight: 1.6 }}>{notice}</p>
      )}
      {error && state !== "error" && (
        <p style={{ fontSize: 13.5, color: "#ff9a9a", marginTop: 10 }}>{error}</p>
      )}
    </div>
  );
}
