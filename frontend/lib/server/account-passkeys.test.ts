/**
 * Tests for account-passkeys (lib/server/account-passkeys.ts).
 *
 * The crypto half of a WebAuthn ceremony cannot be faked without a real
 * authenticator, so these tests cover what is testable offline:
 * - the options generation (real @simplewebauthn/server calls, no
 *   network) stores a challenge;
 * - a garbage verify fails gracefully (never a crash) and the challenge
 *   is single-use (the second attempt reports expiry);
 * - the credential store (list/count/get/remove) and the passkey-session
 *   generation round-trip, using a fixture credential put in the store
 *   directly (the public key is fixture bytes — no private key exists).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { getKvStore, type KvStore } from "./store";
import {
  PASSKEY_CHALLENGE_TTL_MS,
  bumpPasskeySessionVersion,
  clearPasskeys,
  generatePasskeyAuthenticationOptions,
  generatePasskeyRegistrationOptions,
  getPasskeyCredential,
  getPasskeySessionVersion,
  listPasskeyCredentials,
  passkeyCount,
  putPasskeyCredential,
  removePasskeyCredential,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
  type PasskeyCredentialRecord,
} from "./account-passkeys";

const RP = { rpID: "voicescape.app", origin: "https://voicescape.app" };

function fixtureCredential(overrides: Partial<PasskeyCredentialRecord> = {}): PasskeyCredentialRecord {
  return {
    credentialId: "dGVzdC1jcmVkZW50aWFsLWlk",
    // 65 zero bytes as base64url — fixture public key, never a real key.
    publicKey: Buffer.alloc(65).toString("base64url"),
    counter: 0,
    transports: ["internal"],
    deviceType: "multiDevice",
    backedUp: true,
    label: "This device",
    createdAt: Date.now(),
    lastUsedAt: null,
    ...overrides,
  };
}

beforeEach(async () => {
  await clearPasskeys("danny", getKvStore());
  await clearPasskeys("forge", getKvStore());
});

describe("account-passkeys — options generation", () => {
  it("registration options carry a challenge and store it for 5 minutes", async () => {
    const store = getKvStore();
    const result = await generatePasskeyRegistrationOptions("danny", { rp: RP, store });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(typeof result.options.challenge).toBe("string");
    expect(result.options.rp.id).toBe("voicescape.app");
    expect(result.options.user.name).toBe("danny");
    expect(result.options.attestation).toBe("none");
    // The challenge is stored — a garbage verify consumes it.
    const garbage = {
      id: "AAAA",
      rawId: "AAAA",
      response: { attestationObject: "AAAA", clientDataJSON: "AAAA" },
      type: "public-key",
      clientExtensionResults: {},
    } as never;
    const first = await verifyPasskeyRegistration("danny", garbage, { rp: RP, store });
    expect(first.ok).toBe(false);
    // Single-use: the second attempt reports expiry, not a crypto error.
    const second = await verifyPasskeyRegistration("danny", garbage, { rp: RP, store });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/expired/);
    expect(PASSKEY_CHALLENGE_TTL_MS).toBe(5 * 60 * 1000);
  });

  it("authentication options fail when no passkey is registered", async () => {
    const store = getKvStore();
    const result = await generatePasskeyAuthenticationOptions("danny", { rp: RP, store });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/no passkey/);
  });

  it("authentication options list the registered credentials", async () => {
    const store = getKvStore();
    await putPasskeyCredential("danny", fixtureCredential(), store);
    const result = await generatePasskeyAuthenticationOptions("danny", { rp: RP, store });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.options.allowCredentials).toHaveLength(1);
    expect(result.options.allowCredentials?.[0].id).toBe("dGVzdC1jcmVkZW50aWFsLWlk");
    // A garbage assertion fails gracefully and consumes the challenge.
    const garbage = {
      id: "dGVzdC1jcmVkZW50aWFsLWlk",
      rawId: "dGVzdC1jcmVkZW50aWFsLWlk",
      response: {
        authenticatorData: "AAAA",
        clientDataJSON: "AAAA",
        signature: "AAAA",
      },
      type: "public-key",
      clientExtensionResults: {},
    } as never;
    const first = await verifyPasskeyAuthentication("danny", garbage, { rp: RP, store });
    expect(first.ok).toBe(false);
    const second = await verifyPasskeyAuthentication("danny", garbage, { rp: RP, store });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/expired/);
  });
});

describe("account-passkeys — credential store", () => {
  it("list/count/get/remove round-trip", async () => {
    const store: KvStore = getKvStore();
    expect(await passkeyCount("danny", store)).toBe(0);
    await putPasskeyCredential("danny", fixtureCredential(), store);
    await putPasskeyCredential(
      "danny",
      fixtureCredential({ credentialId: "c2Vjb25kLWNyZWRlbnRpYWw", label: "Security key" }),
      store,
    );
    expect(await passkeyCount("danny", store)).toBe(2);
    const list = await listPasskeyCredentials("danny", store);
    expect(list.map((c) => c.label).sort()).toEqual(["Security key", "This device"]);
    const one = await getPasskeyCredential("danny", "c2Vjb25kLWNyZWRlbnRpYWw", store);
    expect(one?.label).toBe("Security key");
    expect(await getPasskeyCredential("danny", "bm9wZXhpc3Rz", store)).toBeNull();
    // Another handle is a separate store.
    expect(await passkeyCount("forge", store)).toBe(0);
    // Remove one; removing again is false.
    expect(await removePasskeyCredential("danny", "c2Vjb25kLWNyZWRlbnRpYWw", store)).toBe(true);
    expect(await removePasskeyCredential("danny", "c2Vjb25kLWNyZWRlbnRpYWw", store)).toBe(false);
    expect(await passkeyCount("danny", store)).toBe(1);
  });

  it("passkey-session generation starts at 0 and bumps on logout", async () => {
    const store = getKvStore();
    expect(await getPasskeySessionVersion("danny", store)).toBe(0);
    expect(await bumpPasskeySessionVersion("danny", store)).toBe(1);
    expect(await getPasskeySessionVersion("danny", store)).toBe(1);
  });

  it("clearPasskeys wipes credentials and the generation", async () => {
    const store = getKvStore();
    await putPasskeyCredential("danny", fixtureCredential(), store);
    await bumpPasskeySessionVersion("danny", store);
    await clearPasskeys("danny", store);
    expect(await passkeyCount("danny", store)).toBe(0);
    expect(await getPasskeySessionVersion("danny", store)).toBe(0);
  });
});
