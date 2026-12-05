import { describe, expect, it } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { createMemoryKvStore } from "./store";
import {
  buildPageUpdateMessage,
  PAGE_UPDATE_WINDOW_MS,
} from "../signed-page-update-message";
import {
  getNextPageUpdateNonce,
  getSignedPageUpdate,
  resolveEffectivePage,
  resolveEffectivePageCid,
  submitSignedPageUpdate,
  type SignedPageUpdateDeps,
} from "./signed-page-updates";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";
const ON_CHAIN_CID = "bafyonchaincid1";
const NEW_CID = "bafynewcid123";

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function makeWalletEd25519() {
  const priv = PrivateKey.generateED25519();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ED25519",
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

function makeWalletEcdsa() {
  const priv = PrivateKey.generateECDSA();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ECDSA_SECP256K1",
    // The SDK hashes with keccak256 internally — same convention the
    // server's verifier expects for ECDSA wallet signatures.
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

interface Fixture {
  deps: SignedPageUpdateDeps;
  ownerAccount: string;
  sign: (message: string) => string;
  keyType: string;
}

function makeFixture(wallet: ReturnType<typeof makeWalletEd25519>): Fixture {
  const store = createMemoryKvStore();
  const ownerAccount = "0.0.12345";
  return {
    deps: {
      store,
      nowMs: () => NOW,
      origin: () => ORIGIN,
      lookupPage: async () => ({
        found: true,
        owner_account: ownerAccount,
        ipfs_hash: ON_CHAIN_CID,
      }),
      fetchAccountKey: async (accountId: string) =>
        accountId === ownerAccount ? { keyHex: wallet.keyHex, keyType: wallet.keyType } : null,
      fetchPageContent: async (cid: string) => (cid === NEW_CID ? { username: "danny", cid } : null),
    },
    ownerAccount,
    sign: wallet.sign,
    keyType: wallet.keyType,
  };
}

function buildInput(f: Fixture, nonce = 1, cid = NEW_CID, baseCid = ON_CHAIN_CID) {
  const message = buildPageUpdateMessage({
    username: "danny",
    cid,
    baseCid,
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + PAGE_UPDATE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
  });
  return {
    username: "danny",
    cid,
    baseCid,
    nonce,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + PAGE_UPDATE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    message,
    signature: f.sign(message),
  };
}

describe("submitSignedPageUpdate — happy path", () => {
  it.each([["Ed25519", makeWalletEd25519], ["ECDSA secp256k1", makeWalletEcdsa]])(
    "accepts a real %s wallet signature and serves the new CID",
    async (_name, makeWallet) => {
      const f = makeFixture(makeWallet());
      const res = await submitSignedPageUpdate(buildInput(f), f.deps);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.record.cid).toBe(NEW_CID);
      expect(res.record.nonce).toBe(1);
      expect(res.record.signerAccountId).toBe(f.ownerAccount);
      expect(res.replayed).toBe(false);

      // Read path serves the signed CID while the base matches.
      expect(await resolveEffectivePageCid("danny", ON_CHAIN_CID, f.deps)).toBe(NEW_CID);
      // A later on-chain update retires the signed update.
      expect(await resolveEffectivePageCid("danny", "bafyonchaincid2", f.deps)).toBe("bafyonchaincid2");
      // Next nonce advances.
      expect(await getNextPageUpdateNonce("danny", f.deps)).toBe(2);
    },
  );

  it("re-presenting the identical signature is an idempotent replay", async () => {
    const f = makeFixture(makeWalletEd25519());
    const input = buildInput(f);
    const first = await submitSignedPageUpdate(input, f.deps);
    expect(first.ok).toBe(true);
    const second = await submitSignedPageUpdate(input, f.deps);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.replayed).toBe(true);
    expect(await getNextPageUpdateNonce("danny", f.deps)).toBe(2);
  });
});

describe("submitSignedPageUpdate — rejections", () => {
  it("rejects a signature from a different wallet (not the owner)", async () => {
    const f = makeFixture(makeWalletEd25519());
    const other = makeWalletEd25519();
    const input = buildInput(f);
    input.signature = other.sign(input.message);
    const res = await submitSignedPageUpdate(input, f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("bad-signature");
      expect(res.status).toBe(401);
    }
    expect(await getSignedPageUpdate("danny", f.deps)).toBeNull();
  });

  it("rejects a message tampered after signing", async () => {
    const f = makeFixture(makeWalletEd25519());
    const input = buildInput(f);
    // Attacker changes the CID but keeps the owner's signature.
    const tampered = buildInput(f, 1, "bafyattacker999");
    tampered.signature = input.signature;
    const res = await submitSignedPageUpdate(tampered, f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("bad-signature");
  });

  it("rejects a nonce replay with different content", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitSignedPageUpdate(buildInput(f), f.deps)).ok).toBe(true);
    const res = await submitSignedPageUpdate(buildInput(f, 1, "bafyothercid7"), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("nonce-reused");
  });

  it("rejects an old nonce after a newer one landed", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect((await submitSignedPageUpdate(buildInput(f, 2), f.deps)).ok).toBe(true);
    const res = await submitSignedPageUpdate(buildInput(f, 1), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("nonce-reused");
  });

  it("rejects a stale base CID (page moved on-chain)", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitSignedPageUpdate(buildInput(f, 1, NEW_CID, "bafyoldbase999"), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("stale-base");
  });

  it("rejects an update for an unregistered page", async () => {
    const f = makeFixture(makeWalletEd25519());
    f.deps.lookupPage = async () => ({ found: false });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("owner-unknown");
  });

  it("fails closed when the mirror cannot confirm the owner", async () => {
    const f = makeFixture(makeWalletEd25519());
    f.deps.lookupPage = async () => {
      throw new Error("mirror down");
    };
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(503);
  });

  it("rejects unverifiable content (CID does not resolve to this page)", async () => {
    const f = makeFixture(makeWalletEd25519());
    f.deps.fetchPageContent = async () => null;
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("content-unverified");
    expect(await getSignedPageUpdate("danny", f.deps)).toBeNull();
  });

  it("rejects a stale signature (outside the 15-minute window)", async () => {
    const f = makeFixture(makeWalletEd25519());
    const old = buildInput(f);
    old.issuedAt = new Date(NOW - PAGE_UPDATE_WINDOW_MS - 60_000).toISOString();
    old.expiresAt = new Date(NOW - 60_000).toISOString();
    old.message = buildPageUpdateMessage({
      username: "danny",
      cid: NEW_CID,
      baseCid: ON_CHAIN_CID,
      nonce: 1,
      issuedAt: old.issuedAt,
      expiresAt: old.expiresAt,
      uri: ORIGIN,
    });
    old.signature = f.sign(old.message);
    const res = await submitSignedPageUpdate(old, f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("bad-message");
  });

  it("rejects an update addressed to a different site", async () => {
    const f = makeFixture(makeWalletEd25519());
    const input = buildInput(f);
    input.message = buildPageUpdateMessage({
      username: "danny",
      cid: NEW_CID,
      baseCid: ON_CHAIN_CID,
      nonce: 1,
      issuedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + PAGE_UPDATE_WINDOW_MS).toISOString(),
      uri: "https://evil.example",
    });
    input.uri = "https://evil.example";
    input.signature = f.sign(input.message);
    const res = await submitSignedPageUpdate(input, f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("bad-message");
  });

  it("rejects an unsupported key type", async () => {
    const f = makeFixture(makeWalletEd25519());
    f.deps.fetchAccountKey = async () => ({ keyHex: "00", keyType: "KEYLIST" });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("unsupported-key");
  });
});

describe("read path", () => {
  it("returns null with no stored update and serves the on-chain CID", async () => {
    const f = makeFixture(makeWalletEd25519());
    expect(await getSignedPageUpdate("danny", f.deps)).toBeNull();
    expect(await resolveEffectivePageCid("danny", ON_CHAIN_CID, f.deps)).toBe(ON_CHAIN_CID);
    expect(await getNextPageUpdateNonce("danny", f.deps)).toBe(1);
  });

  it("does not serve a corrupt stored record", async () => {
    const f = makeFixture(makeWalletEd25519());
    await f.deps.store!.set("signed-page-update:danny", "not json", 60_000);
    expect(await getSignedPageUpdate("danny", f.deps)).toBeNull();
    expect(await resolveEffectivePageCid("danny", ON_CHAIN_CID, f.deps)).toBe(ON_CHAIN_CID);
  });

  it("resolveEffectivePage returns the record while the base CID matches", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
    const eff = await resolveEffectivePage("danny", ON_CHAIN_CID, f.deps);
    expect(eff.cid).toBe(NEW_CID);
    expect(eff.signedUpdate?.cid).toBe(NEW_CID);
    expect(eff.signedUpdate?.nonce).toBe(1);
    expect(eff.signedUpdate?.signerAccountId).toBe(f.ownerAccount);
  });

  it("resolveEffectivePage returns no record once the base CID moved on-chain", async () => {
    const f = makeFixture(makeWalletEd25519());
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
    const eff = await resolveEffectivePage("danny", "bafyonchaincid2", f.deps);
    expect(eff.cid).toBe("bafyonchaincid2");
    expect(eff.signedUpdate).toBeNull();
  });
});
