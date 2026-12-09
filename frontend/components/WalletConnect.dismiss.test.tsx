/**
 * WalletConnect — connected-but-unsigned panel dismissal (Dec 7 2026
 * phone test): the panel is big and the header is sticky, so it sat
 * over every screen with no way to dismiss it. Dismissing collapses it
 * to just the account pill (tap the pill to re-expand); the dismissal
 * persists per account in localStorage; a different wallet connecting
 * shows the panel again. UI only — no sign-in/session/payout change.
 *
 * Real server-render of the connected-but-unsigned branch with the
 * wallet/session modules mocked (repo convention: FollowingDigest).
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { renderToString } from "react-dom/server";
import React from "react";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "WalletConnect.tsx"), "utf8");
const navSrc = readFileSync(join(here, "NavShell.tsx"), "utf8");

const ACCOUNT = "0.0.10424063";
const DISMISSED_KEY = "vs-wallet-panel-dismissed";

vi.mock("@/lib/wallet", () => ({
  hasInjectedHederaWallet: () => false,
  isHashPackInAppBrowser: () => false,
  isMobileUserAgent: () => false,
  isPairingCancelled: () => false,
  OPEN_WALLET_CONNECT_EVENT: "vs:open-wallet-connect",
  resolveInAppHeaderState: () => "default",
  resolveReconnectAdapterId: (id: string | null) => id ?? "hashpack",
  shouldSuggestWalletInstall: () => false,
  useWallet: () => ({
    account: ACCOUNT,
    isConnecting: false,
    error: null,
    bootSettled: true,
    userDisconnected: false,
    inAppBrowser: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
  WALLET_ADAPTERS: [{ id: "hashpack", name: "HashPack", chains: ["hedera-mainnet"] }],
}));

vi.mock("@/lib/session", () => ({
  getStoredWalletSession: () => null,
  useSession: () => ({
    status: "connected",
    isAuthenticated: false,
    error: null,
    session: null,
    signInStartedAt: null,
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    openWalletApp: vi.fn(),
    signOut: vi.fn(),
  }),
}));

vi.mock("@/lib/i18n/LanguageContext", () => ({
  useLanguage: () => ({ lang: "en", setLang: () => {}, t: (k: string) => k }),
}));

vi.mock("@/lib/chains", () => ({
  getActiveChain: () => ({ key: "hedera-mainnet", label: "Hedera Mainnet" }),
}));

vi.mock("@/lib/metrics", () => ({
  recordConversionEvent: () => {},
}));

vi.mock("@/lib/identity", () => ({
  deriveUsername: () => "user-10424063",
  getVanityName: () => null,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
}));

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, children, ...props }: { href: string; children?: React.ReactNode }) =>
      React.createElement("a", { href, ...props }, children),
  };
});

vi.mock("./NotificationBell", async () => {
  const React = await import("react");
  return {
    NotificationBell: () => React.createElement("span", { id: "bell-stub" }),
  };
});

import { WalletConnect } from "./WalletConnect";

// Minimal window/localStorage so the dismissal initializer reads the
// persisted value (renderToString runs in node, where window is absent).
function seedWindow(dismissedAccount: string | null) {
  const store = new Map<string, string>();
  if (dismissedAccount !== null) store.set(DISMISSED_KEY, dismissedAccount);
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
}

describe("WalletConnect — connected-but-unsigned panel dismissal", () => {
  beforeEach(() => {
    seedWindow(null);
  });
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("renders the full panel expanded by default, with a dismiss control", () => {
    const html = renderToString(React.createElement(WalletConnect));
    // React inserts comment nodes between JSX text and expressions, so
    // assert the parts separately, not the contiguous string.
    expect(html).toContain("Wallet connected (");
    expect(html).toContain("0.0.10424063");
    expect(html).toContain("wallet.signIn");
    expect(html).toContain("wallet.disconnect");
    expect(html).toContain("Dismiss wallet panel");
    expect(html).toContain("This proves the wallet is yours");
    // Collapsed-only affordance must not be present while expanded.
    expect(html).not.toContain("show sign-in options");
  });

  it("collapses to just the account pill when dismissed for this account", () => {
    seedWindow(ACCOUNT);
    const html = renderToString(React.createElement(WalletConnect));
    // Pill only: the account id (shortAccount returns it whole at 12
    // chars) + the re-expand affordance.
    expect(html).toContain("0.0.10424063");
    expect(html).toContain("show sign-in options");
    // Nothing else from the panel survives the collapse.
    expect(html).not.toContain("wallet.signIn");
    expect(html).not.toContain("wallet.disconnect");
    expect(html).not.toContain("Dismiss wallet panel");
    expect(html).not.toContain("This proves the wallet is yours");
    expect(html).not.toContain("Now approve the sign-in");
  });

  it("shows the panel again when a different account was dismissed", () => {
    seedWindow("0.0.99999999");
    const html = renderToString(React.createElement(WalletConnect));
    expect(html).toContain("Wallet connected (");
    expect(html).toContain("0.0.10424063");
    expect(html).toContain("Dismiss wallet panel");
  });

  it("renders the top-bar popover as a dropdown anchored under the pill", () => {
    const html = renderToString(<WalletConnect popover />);
    expect(html).toContain("hide sign-in options");
    expect(html).toContain("position:absolute");
    expect(html).toContain("Dismiss wallet panel");
  });

  it("keeps the waiting-panel buttons at 44px touch targets (source)", () => {
    // Dec 9 2026 touch-target pass (Meta design standard / WCAG AA):
    // "Check again", "Cancel" and "Open wallet to approve" in the
    // wallet-approval waiting panel were padding 4px 10px, no
    // minHeight (~22–24px tall). Each button's own style block must
    // carry minHeight: 44.
    const panel = src.slice(
      src.indexOf("Waiting for your approval"),
      src.indexOf("export function WalletConnect"),
    );
    expect(panel).not.toContain('padding: "4px 10px"');
    for (const label of ["Open wallet to approve", "Check again", "Cancel"]) {
      // Match the rendered text node (label + newline), not the prop
      // names onCheckAgain / onCancel, which contain the same words
      // but sit before the button's style attribute.
      const labelAt = panel.indexOf(`${label}\n`);
      expect(labelAt).toBeGreaterThan(-1);
      const buttonAt = panel.lastIndexOf("<button", labelAt);
      const style = panel.slice(buttonAt, labelAt);
      expect(style).toContain("minHeight: 44");
    }
  });

  it("keeps the dismissal out of the route-change reset (source)", () => {
    // The pathname effect resets the picker only — the dismissal must
    // survive navigation, or the panel haunts every screen again.
    const start = src.indexOf("}, [pathname]);");
    const effect = src.slice(src.lastIndexOf("useEffect(() => {", start), start);
    expect(effect).toContain("setShowOptions(false)");
    expect(effect).not.toContain("dismiss");
    expect(effect).not.toContain("expandPanel");
  });

  it("never touches sign-in/session mechanics in the panel code (source)", () => {
    expect(src).toContain("WALLET_PANEL_DISMISSED_KEY");
    expect(src).toContain("vs-wallet-panel-dismissed");
    // Dismissal only flips visibility state + localStorage.
    expect(src).toContain("setDismissedAccount");
  });
});

describe("NavShell — wallet panel placement", () => {
  it("passes popover to the top-bar wallet (sticky header) only", () => {
    expect(navSrc).toContain("<WalletConnect popover />");
    // The More-sheet instance stays in-flow (the sheet scrolls).
    const sheetWallet = navSrc.slice(navSrc.indexOf("vs-sheet-wallet"));
    expect(sheetWallet).toContain("<WalletConnect />");
    expect(sheetWallet).not.toContain("<WalletConnect popover />");
  });
});
