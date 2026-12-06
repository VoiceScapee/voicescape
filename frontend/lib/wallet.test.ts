/**
 * Wallet deep link for sign requests — Dec 6 2026 regression tests.
 *
 * Root cause (Pixel video): pairing deep-links the wallet app
 * (openDeepLinkPairing) but the sign request never did — it relied on
 * the wallet's background relay subscription + push, which never
 * surfaced in HashPack: three attempts timed out at 30s with the app
 * never appearing. The fix rebuilds the live session's `wc:` URI from
 * signer → session topic → pairing topic → keychain symKey and navigates
 * to it when the request is sent (mobile only), so the pending approval
 * is on screen.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import { buildWalletDeepLinkUri, isMobileUserAgent, openWalletForSignRequest } from "./wallet";

const PIXEL_UA =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

type FakeConnectorOpts = {
  /** null → session.get() returns undefined (session gone). */
  session?: { pairingTopic?: string } | null;
  symKey?: string | null;
  symKeyThrows?: boolean;
  signerAccount?: string;
  client?: boolean;
};

function fakeConnector(opts: FakeConnectorOpts = {}): DAppConnector {
  const session =
    opts.session === null ? undefined : (opts.session ?? { pairingTopic: "pairing-abc" });
  return {
    walletConnectClient:
      opts.client === false
        ? undefined
        : {
            session: { get: () => session },
            core: {
              crypto: {
                keychain: {
                  get: () => {
                    if (opts.symKeyThrows) throw new Error("no such key");
                    return opts.symKey === undefined ? "symkey123" : opts.symKey;
                  },
                },
              },
            },
          },
    signers: [
      {
        getAccountId: () => ({ toString: () => opts.signerAccount ?? "0.0.10424063" }),
        topic: "session-topic",
      },
    ],
  } as unknown as DAppConnector;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildWalletDeepLinkUri", () => {
  it("rebuilds the session pairing URI for the matching account", () => {
    expect(buildWalletDeepLinkUri(fakeConnector(), "0.0.10424063")).toBe(
      "wc:pairing-abc@2?symKey=symkey123&relay-protocol=irn",
    );
  });

  it("returns null when no signer matches the account", () => {
    expect(buildWalletDeepLinkUri(fakeConnector(), "0.0.99999999")).toBeNull();
    expect(buildWalletDeepLinkUri(fakeConnector({ signerAccount: "0.0.111" }), "0.0.10424063")).toBeNull();
  });

  it("returns null when the session or pairing topic is missing", () => {
    expect(buildWalletDeepLinkUri(fakeConnector({ session: null }), "0.0.10424063")).toBeNull();
    expect(buildWalletDeepLinkUri(fakeConnector({ session: {} }), "0.0.10424063")).toBeNull();
  });

  it("returns null when the keychain has no symKey for the pairing", () => {
    expect(buildWalletDeepLinkUri(fakeConnector({ symKey: null }), "0.0.10424063")).toBeNull();
    expect(buildWalletDeepLinkUri(fakeConnector({ symKey: "" }), "0.0.10424063")).toBeNull();
    expect(buildWalletDeepLinkUri(fakeConnector({ symKeyThrows: true }), "0.0.10424063")).toBeNull();
  });

  it("returns null without a WalletConnect client", () => {
    expect(buildWalletDeepLinkUri(fakeConnector({ client: false }), "0.0.10424063")).toBeNull();
  });
});

describe("openWalletForSignRequest", () => {
  it("navigates to the session URI on a mobile UA and reports true", () => {
    const location = { href: "" };
    vi.stubGlobal("window", { location });
    vi.stubGlobal("navigator", { userAgent: PIXEL_UA });
    expect(isMobileUserAgent()).toBe(true);
    expect(openWalletForSignRequest(fakeConnector(), "0.0.10424063")).toBe(true);
    expect(location.href).toBe("wc:pairing-abc@2?symKey=symkey123&relay-protocol=irn");
  });

  it("does nothing on desktop (no wallet app to open)", () => {
    const location = { href: "" };
    vi.stubGlobal("window", { location });
    vi.stubGlobal("navigator", { userAgent: DESKTOP_UA });
    expect(openWalletForSignRequest(fakeConnector(), "0.0.10424063")).toBe(false);
    expect(location.href).toBe("");
  });

  it("does nothing without a resolvable session (falls back to the plain wait)", () => {
    const location = { href: "" };
    vi.stubGlobal("window", { location });
    vi.stubGlobal("navigator", { userAgent: PIXEL_UA });
    expect(openWalletForSignRequest(fakeConnector({ client: false }), "0.0.10424063")).toBe(false);
    expect(location.href).toBe("");
  });

  it("does nothing without a window (server render)", () => {
    vi.stubGlobal("navigator", { userAgent: PIXEL_UA });
    expect(openWalletForSignRequest(fakeConnector(), "0.0.10424063")).toBe(false);
  });
});
