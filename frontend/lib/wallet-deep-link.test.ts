/**
 * Wallet deep-link failure reasons — unit tests with fake connectors.
 * Each resolution step that can return null in buildWalletDeepLinkUri
 * now reports WHICH step failed, so the sign-in path can tell "request
 * never surfaced" apart from "response lost" in the outcome log.
 */
import { describe, expect, it } from "vitest";
import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";
import {
  buildWalletDeepLinkUri,
  getWalletDeepLinkFailureReason,
} from "./wallet";

const ACCOUNT = "0.0.10424063";
const TOPIC = "a".repeat(64);
const PAIRING_TOPIC = "b".repeat(64);
const SYM_KEY = "symkey0123456789";

type FakeClient = {
  session: { get: (topic: string) => { pairingTopic?: string } | undefined };
  core: { crypto: { keychain: { get: (topic: string) => string } } };
};

function fakeConnector(over: {
  client?: FakeClient | null;
  signers?: { topic?: string; accountId?: string }[];
  keychainValue?: string | null;
  keychainThrows?: boolean;
} = {}): DAppConnector {
  const keychainValue: string | null =
    over.keychainValue === undefined ? SYM_KEY : over.keychainValue;
  const client: FakeClient | null =
    over.client === undefined
      ? {
          session: {
            get: (t: string) => (t === TOPIC ? { pairingTopic: PAIRING_TOPIC } : undefined),
          },
          core: {
            crypto: {
              keychain: {
                get: (t: string) => {
                  if (over.keychainThrows) throw new Error("keychain unavailable");
                  if (t !== PAIRING_TOPIC) throw new Error("unknown topic");
                  if (keychainValue === null) return "";
                  return keychainValue;
                },
              },
            },
          },
        }
      : over.client;
  const signers = (over.signers ?? [{ topic: TOPIC, accountId: ACCOUNT }]).map((s) => ({
    topic: s.topic,
    getAccountId: () => ({
      toString: () => s.accountId ?? ACCOUNT,
    }),
  }));
  return { walletConnectClient: client, signers } as unknown as DAppConnector;
}

describe("getWalletDeepLinkFailureReason", () => {
  it("returns null on the happy path (URI builds)", () => {
    const connector = fakeConnector();
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBeNull();
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBe(
      `wc:${PAIRING_TOPIC}@2?symKey=${SYM_KEY}&relay-protocol=irn`,
    );
  });

  it("reports no-client when the connector has no WalletConnect client", () => {
    const connector = fakeConnector({ client: null });
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBe("no-client");
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBeNull();
  });

  it("reports no-signer when no signer matches the account", () => {
    const connector = fakeConnector({ signers: [{ topic: TOPIC, accountId: "0.0.99999" }] });
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBe("no-signer");
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBeNull();
  });

  it("reports no-signer when the signer has no session topic", () => {
    const connector = fakeConnector({ signers: [{ accountId: ACCOUNT }] });
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBe("no-signer");
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBeNull();
  });

  it("reports no-session when the session is gone", () => {
    const connector = fakeConnector({
      client: {
        session: { get: () => undefined },
        core: { crypto: { keychain: { get: () => SYM_KEY } } },
      },
    });
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBe("no-session");
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBeNull();
  });

  it("reports no-pairing-topic when the session has none", () => {
    const connector = fakeConnector({
      client: {
        session: { get: () => ({}) },
        core: { crypto: { keychain: { get: () => SYM_KEY } } },
      },
    });
    expect(getWalletDeepLinkFailureReason(connector, ACCOUNT)).toBe("no-pairing-topic");
    expect(buildWalletDeepLinkUri(connector, ACCOUNT)).toBeNull();
  });

  it("reports no-sym-key when the keychain throws or is empty", () => {
    expect(
      getWalletDeepLinkFailureReason(fakeConnector({ keychainThrows: true }), ACCOUNT),
    ).toBe("no-sym-key");
    expect(
      getWalletDeepLinkFailureReason(fakeConnector({ keychainValue: null }), ACCOUNT),
    ).toBe("no-sym-key");
    expect(buildWalletDeepLinkUri(fakeConnector({ keychainThrows: true }), ACCOUNT)).toBeNull();
  });
});

describe("buildWalletDeepLinkUri agrees with the reason helper", () => {
  it("returns a URI exactly when the reason is null", () => {
    const cases = [
      fakeConnector(),
      fakeConnector({ client: null }),
      fakeConnector({ signers: [{ topic: TOPIC, accountId: "0.0.99999" }] }),
      fakeConnector({ keychainThrows: true }),
    ];
    for (const connector of cases) {
      const reason = getWalletDeepLinkFailureReason(connector, ACCOUNT);
      const uri = buildWalletDeepLinkUri(connector, ACCOUNT);
      expect(reason === null).toBe(uri !== null);
    }
  });
});
