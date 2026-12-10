/**
 * Wallet sign-in loop regression (Dec 6 2026): every blockpage → home
 * trip popped HashPack for a re-sign, then repeated. Root cause, three
 * parts: (1) WalletConnect auto-fired session.signIn() 1.5s after every
 * mount with a connected-but-unsigned wallet; (2) the session layer
 * wiped the stored session whenever the connected wallet differed — a
 * wallet switch, or the same ECDSA wallet reporting its alias EVM
 * address (0x30c6…) instead of 0.0.x; (3) NavShell unmounts on
 * blockpages, so every return home reset the once-per-mount guard.
 * A failed sign wiped the session too, re-arming the next popup.
 *
 * The fix: sign-in is explicit-only (tap "Sign in"), a stored session
 * is never wiped on wallet mismatch, and a failed/cancelled re-sign
 * restores the session the user already had.
 *
 * Correction (Dec 6 2026, wallet-persist diagnosis): claim (3) as
 * originally stated — "NavShell no longer unmounts WalletConnect on
 * blockpages" — was FALSE. NavShell still returns null on blockpages
 * (immersive, no-chrome by design, C1) and that is INTENTIONAL: the
 * re-arm vector was the auto-sign effect, which is gone, so the
 * unmount is now harmless — and blockpages render their own
 * WalletConnect inside the tip/pay panels anyway. The test below pins
 * the true behaviour instead of the false claim.
 *
 * Repo convention: source assertions (no DOM in this suite).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const walletSrc = readFileSync(
  new URL("../components/WalletConnect.tsx", import.meta.url),
  "utf8",
);
const sessionSrc = readFileSync(new URL("./session.tsx", import.meta.url), "utf8");
const signedPageUpdatesSrc = readFileSync(
  new URL("./signed-page-updates.ts", import.meta.url),
  "utf8",
);
const walletLibSrc = readFileSync(new URL("./wallet.tsx", import.meta.url), "utf8");
const providersSrc = readFileSync(new URL("../app/providers.tsx", import.meta.url), "utf8");
const navDestinationsSrc = readFileSync(new URL("./nav-destinations.ts", import.meta.url), "utf8");
const blockpageSrc = readFileSync(
  new URL("../app/[username]/BlockpageClient.tsx", import.meta.url),
  "utf8",
);
const legalSrc = readFileSync(new URL("./legal/legal.ts", import.meta.url), "utf8");

describe("wallet sign-in loop — no unsolicited signature prompt", () => {
  it("WalletConnect has no auto-sign effect left", () => {
    expect(walletSrc).not.toContain("autoSignFor");
    expect(walletSrc).not.toContain("autoSignArmed");
    expect(walletSrc).not.toContain("skipAutoSignIn");
    // The auto-sign fired as a bare void call from a timeout; the only
    // signIn() calls left are the explicit user taps (awaited).
    expect(walletSrc).not.toContain("void session.signIn()");
    expect(walletSrc).toContain("await session.signIn(adapterId);");
    expect(walletSrc).toContain("await session.signIn();");
  });

  it("sign-in stays available as an explicit tap", () => {
    expect(walletSrc).toContain("onClick={handleSignIn}");
    expect(walletSrc).toContain('t("wallet.signIn")');
    // Funnel telemetry for a wallet connection survives — no prompt
    // attached, just the aggregate counter.
    expect(walletSrc).toContain('recordConversionEvent("wallet_connected")');
  });

  it("the wallet picker closes on route change", () => {
    expect(walletSrc).toContain("usePathname");
    expect(walletSrc).toContain("}, [pathname]);");
    expect(walletSrc).toContain("setShowOptions(false);");
  });
});

describe("wallet sign-in loop — a stored session is never wiped on mismatch", () => {
  it("the account-sync effect no longer wipes on a different wallet", () => {
    expect(sessionSrc).not.toContain(
      "A different wallet connected — the old session belongs to someone else.",
    );
    expect(sessionSrc).toContain("NEVER wiped here");
    // Combined deploy (Dec 6): the claim-code credential authenticates
    // alongside the wallet session — a stored wallet session still means
    // authenticated whatever the wallet reports (bearer-token semantics),
    // and a code session alone authenticates too. Unified login (Dec 7):
    // a passkey session authenticates the same way — it is the code
    // session's sibling credential, same scope.
    expect(sessionSrc).toContain(
      'stored || codeOk || passkeyOk ? "authenticated" : account ? "connected" : "anonymous"',
    );
  });

  it("a failed or cancelled re-sign restores the prior session", () => {
    expect(sessionSrc).toContain("const priorSession = sessionRef.current;");
    expect(sessionSrc).toContain("setSessionBoth(priorSession);");
  });

  it("sign-in still canonicalises the wallet address for the new session", () => {
    expect(sessionSrc).toContain("canonicalAddress(activeAccount)");
  });
});

describe("wallet persistence — reconnecting never re-signs (Dec 6 2026, path 2)", () => {
  it("signIn() returns an existing valid session instead of minting a login tx", () => {
    expect(sessionSrc).toContain("shouldReuseStoredSession({");
    expect(sessionSrc).toContain("return existing;");
    // The guard runs before the in-flight guard, so a redundant call
    // never even claims the signing slot. Scoped to signIn itself:
    // checkSignInAgain has its own identical in-flight guard earlier
    // in the file (Dec 7 2026 race fix), so a whole-file indexOf would
    // find the wrong one.
    const signInAt = sessionSrc.indexOf("const signIn = useCallback");
    const signInSrc = sessionSrc.slice(signInAt);
    const guardAt = signInSrc.indexOf("shouldReuseStoredSession({");
    const flightAt = signInSrc.indexOf('if (signingRef.current) throw new Error("A sign-in request is already in progress.");');
    expect(signInAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(-1);
    expect(flightAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(flightAt);
  });

  it("the picker pairs only when a valid stored session exists", () => {
    expect(walletSrc).toContain("if (getStoredWalletSession()) {");
    expect(walletSrc).toContain("await connect(adapterId);");
    // Pair-only reconnect is an explicit tap, never automatic: no
    // auto-connect/auto-sign on this path.
    expect(walletSrc).not.toContain("autoSign");
  });

  it("a pair-only Reconnect wallet affordance exists on path 2", () => {
    expect(walletSrc).toContain("Reconnect wallet");
    expect(walletSrc).toContain("handleReconnectWallet");
    expect(walletSrc).toContain("resolveReconnectAdapterId");
    // The reconnect path never calls signIn().
    const reconnectAt = walletSrc.indexOf("async function handleReconnectWallet()");
    const signInAt = walletSrc.indexOf("session.signIn(", reconnectAt);
    const reconnectEnd = walletSrc.indexOf("async function handleSignIn()", reconnectAt);
    expect(reconnectAt).toBeGreaterThan(-1);
    expect(reconnectEnd).toBeGreaterThan(reconnectAt);
    expect(signInAt === -1 || signInAt > reconnectEnd).toBe(true);
  });

  it("only the two explicit sign-in taps call session.signIn()", () => {
    // (A comment mentions the old auto-sign's session.signIn() call, so
    // count awaited calls — the two real taps — not bare mentions.)
    const calls = walletSrc.match(/await session\.signIn\(/g) ?? [];
    expect(calls.length).toBe(2);
  });

  it("boot restore retries once via rewake on failure, never on clean absence", () => {
    expect(walletLibSrc).toContain("restoreHederaPairingOutcome");
    expect(walletLibSrc).toContain('if (outcome.status === "failed") {');
    expect(walletLibSrc).toContain("await rewakeHederaPairing()");
    expect(walletLibSrc).toContain("reportBootRestoreOutcome");
  });

  it("the restore gate accepts alias EVM addresses instead of discarding the pairing", () => {
    expect(walletLibSrc).toContain("normalizeRestoredAccountId");
    expect(walletLibSrc).not.toContain("if (!accountId || !/^0\\.0\\.\\d+$/.test(accountId)) return null;");
  });

  it("the 7-day copy is gone from user-facing session wording", () => {
    expect(walletSrc).not.toContain("signed in for 7 days");
    expect(legalSrc).not.toContain("lasts up to 7 days");
    expect(sessionSrc).not.toContain("stateless HMAC session token (7 days)");
    expect(walletSrc).toContain("stay signed in until you sign out");
  });
});

describe("wallet sign-in loop — NavShell unmount is intentional, not a re-arm vector", () => {
  it("NavShell still hides chrome on blockpages (immersive C1 design)", () => {
    expect(navDestinationsSrc).toContain("return isBlockpageRoute(pathname);");
  });

  it("blockpages render their own WalletConnect, so the NavShell unmount removes no wallet UI", () => {
    expect(blockpageSrc).toContain("<WalletConnect />");
  });

  it("no mount-time sign-in exists for the unmount to re-arm", () => {
    // The only signIn() calls are the two explicit taps (pinned above);
    // no useEffect in WalletConnect calls signIn, and the auto-sign
    // effect is gone.
    expect(walletSrc).not.toContain("autoSignFor");
    expect(walletSrc).not.toContain("autoSignArmed");
    expect(walletSrc).not.toContain("setTimeout(() =>");
  });
});

describe("app update check — a stale in-memory bundle gets a reload offer, never a forced reload", () => {
  it("the banner is wired into the root providers", () => {
    expect(providersSrc).toContain("AppUpdateBanner");
    expect(providersSrc).toContain("Reload now");
    expect(providersSrc).toContain("visibilitychange");
    expect(providersSrc).toContain("pageshow");
  });

  it("reload happens only on an explicit tap", () => {
    expect(providersSrc).toContain("onClick={() => window.location.reload()}");
    // No auto-reload timer or visibility-triggered reload in the banner.
    expect(providersSrc).not.toContain("setTimeout(() => window.location.reload()");
  });

  it("the banner is suppressed while a sign-in is in flight", () => {
    expect(providersSrc).toContain('if (session?.status === "signing") return null;');
  });
});

describe("sign-in is a free message signature — the VSLOGIN tx path is cut (Dec 6 2026 simplification)", () => {
  it("Hedera sign-in signs the login message via the pairing connector", () => {
    expect(sessionSrc).toContain("signHederaLoginMessage");
    expect(sessionSrc).toContain("connector.signMessage");
    expect(sessionSrc).toContain("hedera:mainnet:${accountId}");
    expect(sessionSrc).toContain("decodeSignatureMap");
    // The message is the same EIP-4361-style text the EVM branch signs.
    expect(sessionSrc).toContain("buildSignInMessage({");
  });

  it("no transaction path remains in the client sign-in", () => {
    // The VSLOGIN 1-tinybar self-transfer login charged a fee on every
    // sign-in — the loop Brandon reported. Cut, not deprecated: no
    // tx minting, no mirror polling for a login tx, no memo commitment.
    expect(sessionSrc).not.toContain("signHederaLoginTx");
    expect(sessionSrc).not.toContain("VSLOGIN");
    expect(sessionSrc).not.toContain("loginTxId");
    expect(sessionSrc).not.toContain("TransferTransaction");
    expect(sessionSrc).not.toContain("findLoginTxByMemo");
    expect(sessionSrc).not.toContain("checkLoginTxLanded");
    expect(sessionSrc).not.toContain("signAndExecuteTransaction");
  });

  it("a hanging sign prompt is bounded and cancellable, never a stuck 'checking' state", () => {
    // Dec 7 2026 race fix: the sign-in wait is its own 120s window
    // (WALLET_SIGNIN_TIMEOUT_MS). The 30s SIGN_MESSAGE_TIMEOUT_MS stays
    // for signed page updates only and no longer appears in session.tsx.
    expect(sessionSrc).toContain("WALLET_SIGNIN_TIMEOUT_MS");
    expect(sessionSrc).not.toContain("SIGN_MESSAGE_TIMEOUT_MS");
    expect(sessionSrc).toContain('new Error("Sign-in cancelled.")');
    // Every long wait races against the cancel promise.
    expect(sessionSrc).toContain("Promise.race([wallet.connect(targetAdapter), signInCancelled])");
    // The login exchange tells a user cancel apart from a timeout.
    expect(sessionSrc).toContain("Sign-in timed out — check your connection and try again.");
  });

  it("a user cancel is quiet — no error banner, no failure telemetry", () => {
    expect(sessionSrc).toContain('msg === "Sign-in cancelled."');
    // SignInButton offers the escape while the sign-in is in flight.
    expect(sessionSrc).toContain("cancelSignIn");
    expect(sessionSrc).toContain("Cancel");
  });

  it("the user-facing copy no longer promises a self-transfer", () => {
    // Dec 6 2026 clarity rewrite: "just a signature, no transaction"
    // is jargon to a human — the same promise in plain words ("just
    // a yes", "no payment, no fee"). The negative pin is unchanged:
    // no self-transfer is ever offered.
    expect(walletSrc).toContain("it&apos;s just a yes, no payment, no fee");
    expect(walletSrc).not.toContain("1 tinybar to yourself");
    expect(legalSrc).toContain("your wallet signs a login message");
    expect(legalSrc).toContain("no transaction, no fee");
  });
});

describe("sign-in race fix — a late approval still signs in (Dec 7 2026)", () => {
  it("the sign race waits 120s and keeps the request alive past the first timeout", () => {
    // The 30s constant stays for signed page updates only; the sign-in
    // wait is its own 120s window.
    expect(signedPageUpdatesSrc).toContain("WALLET_SIGNIN_TIMEOUT_MS = 120_000");
    expect(signedPageUpdatesSrc).toContain("SIGN_MESSAGE_TIMEOUT_MS = 30_000");
    expect(sessionSrc).toContain("WALLET_SIGNIN_TIMEOUT_MS");
    expect(sessionSrc).not.toContain("SIGN_MESSAGE_TIMEOUT_MS");
  });

  it("a timeout resolves to a waiting sentinel instead of rejecting the request", () => {
    expect(sessionSrc).toContain("WalletSignStillWaitingError");
    expect(sessionSrc).toContain(
      "We stopped waiting — your approval in your wallet app may still count. Tap Check again, or try again.",
    );
    expect(sessionSrc).toContain("PendingWalletSign");
    expect(sessionSrc).toContain("checkSignInAgain");
    // The old failure is gone: no rejection when the timer fires.
    expect(sessionSrc).not.toContain("No answer from your wallet yet");
  });

  it("Check again re-reads the pending request instead of minting a new one", () => {
    // checkSignInAgain never calls signHederaLoginMessage — a second
    // request would put a second approval in the wallet for one tap.
    const start = sessionSrc.indexOf("const checkSignInAgain");
    const end = sessionSrc.indexOf("const signIn = useCallback", start);
    const checkAgain = sessionSrc.slice(start, end);
    expect(checkAgain).not.toContain("signHederaLoginMessage");
    expect(checkAgain).toContain("pendingWalletSignRef.current");
    expect(checkAgain).toContain("exchangeWalletCredential");
  });

  it("signIn delegates to Check again when a wallet sign is already waiting", () => {
    expect(sessionSrc).toContain("pendingWalletSignRef.current && signInWaitingRef.current");
    expect(sessionSrc).toContain("return checkSignInAgain();");
  });

  it("coming back to the foreground re-checks a settled pending sign", () => {
    expect(sessionSrc).toContain('document.addEventListener("visibilitychange"');
    expect(sessionSrc).toContain('window.addEventListener("focus"');
    expect(sessionSrc).toContain("signInWaitingRef.current");
    // A settled attempt completes via Check again — the Dec 7 behavior.
    expect(sessionSrc).toContain("void checkSignInAgain().catch(");
    // An unsettled attempt gets a relay rewake instead of an endless
    // wait (Dec 10 2026 lost-response fix).
    expect(sessionSrc).toContain("rewakeAndRecheck");
    expect(sessionSrc).toContain("await rewakeHederaPairing()");
  });

  it("the wallet panel offers Check again while waiting", () => {
    expect(walletSrc).toContain("Check again");
    expect(walletSrc).toContain("onCheckAgain");
    expect(walletSrc).toContain("waiting={session?.signInWaiting ?? false}");
    expect(walletSrc).toContain("checkSignInAgain");
  });

  it("the login exchange is still bounded at 30s — only the wallet wait lengthened", () => {
    expect(sessionSrc).toContain("Sign-in timed out — check your connection and try again.");
    // The exchange abort is inside exchangeWalletCredential, shared by
    // signIn and checkSignInAgain.
    expect(sessionSrc).toContain("exchangeWalletCredential");
  });

  it("no stale mirror-polling copy survives in the sign-in path", () => {
    expect(sessionSrc).not.toContain("watches the mirror for up to 2 minutes");
    expect(walletSrc).not.toContain("watches the mirror for up to 2 minutes");
  });
});
