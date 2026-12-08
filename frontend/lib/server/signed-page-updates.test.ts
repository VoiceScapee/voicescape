import { describe, expect, it } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { createMemoryKvStore, type KvStore } from "./store";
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
import { pageHistoryKey, parseSignedHistory } from "./page-history";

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

describe("submitSignedPageUpdate — page history", () => {
  const SECOND_CID = "bafysecondcid9";
  // A fixture whose fetchPageContent returns real docs, so the summary
  // is computed from the actual change (not the "Page updated" fallback).
  function makeHistoryFixture() {
    const f = makeFixture(makeWalletEd25519());
    const baseDoc = { blocks: [{ type: "hero", title: "Hello" }] };
    const deps: SignedPageUpdateDeps = {
      ...f.deps,
      fetchPageContent: async (cid: string) => {
        if (cid === ON_CHAIN_CID) return baseDoc;
        if (cid === NEW_CID) return { blocks: [{ type: "hero", title: "Hi" }] };
        if (cid === SECOND_CID) return { blocks: [{ type: "hero", title: "Hey" }] };
        return null;
      },
    };
    return { ...f, deps };
  }

  async function readHistory(f: ReturnType<typeof makeHistoryFixture>) {
    return parseSignedHistory(await f.deps.store!.get(pageHistoryKey("danny")), NOW);
  }

  it("records the version in history with a computed summary", async () => {
    const f = makeHistoryFixture();
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
    const history = await readHistory(f);
    expect(history).toHaveLength(1);
    const v = history[0];
    expect(v.kind).toBe("signed");
    if (v.kind !== "signed") return;
    expect(v.nonce).toBe(1);
    expect(v.cid).toBe(NEW_CID);
    expect(v.baseCid).toBe(ON_CHAIN_CID);
    expect(v.signerAccountId).toBe(f.ownerAccount);
    expect(v.receivedAtMs).toBe(NOW);
    expect(v.summary).toBe("Title updated");
  });

  it("a replay does not append a second version", async () => {
    const f = makeHistoryFixture();
    const input = buildInput(f);
    expect((await submitSignedPageUpdate(input, f.deps)).ok).toBe(true);
    const replay = await submitSignedPageUpdate(input, f.deps);
    expect(replay.ok).toBe(true);
    expect(replay).toMatchObject({ replayed: true });
    expect(await readHistory(f)).toHaveLength(1);
  });

  it("a second update appends a second version, newest first", async () => {
    const f = makeHistoryFixture();
    expect((await submitSignedPageUpdate(buildInput(f, 1), f.deps)).ok).toBe(true);
    expect(
      (await submitSignedPageUpdate(buildInput(f, 2, SECOND_CID), f.deps)).ok,
    ).toBe(true);
    const history = await readHistory(f);
    expect(history).toHaveLength(2);
    expect(history[0].kind).toBe("signed");
    if (history[0].kind === "signed") expect(history[0].nonce).toBe(2);
    if (history[1].kind === "signed") expect(history[1].nonce).toBe(1);
  });

  it("an on-chain retirement leaves the signed version in history with its base noted", async () => {
    const f = makeHistoryFixture();
    expect((await submitSignedPageUpdate(buildInput(f), f.deps)).ok).toBe(true);
    // The owner publishes on-chain, retiring the base CID — the signed
    // update stops being served (base mismatch), but its history row
    // stays, still noting the base it edited from.
    const eff = await resolveEffectivePage("danny", "bafyonchaincid2", f.deps);
    expect(eff.signedUpdate).toBeNull();
    const history = await readHistory(f);
    expect(history).toHaveLength(1);
    const v = history[0];
    expect(v.kind).toBe("signed");
    if (v.kind !== "signed") return;
    expect(v.cid).toBe(NEW_CID);
    expect(v.baseCid).toBe(ON_CHAIN_CID);
  });

  it("a history-append failure never fails the update", async () => {
    const f = makeHistoryFixture();
    // A store whose set fails on the HISTORY key only — the update's own
    // record set still succeeds. (Delegating wrapper, not a spread: the
    // memory store's methods read this.entries, so a spread would break
    // every call, not just the history one.)
    const base = f.deps.store!;
    const flaky: KvStore = {
      get: (key) => base.get(key),
      set: async (key, value, ttlMs) => {
        if (key.startsWith("signed-page-update:history:")) {
          throw new Error("kv down");
        }
        return base.set(key, value, ttlMs);
      },
      setNx: (key, value, ttlMs) => base.setNx(key, value, ttlMs),
      incr: (key, ttlMs) => base.incr(key, ttlMs),
      del: (key) => base.del(key),
      mget: (keys) => base.mget!(keys),
      clearPrefix: (prefix) => base.clearPrefix(prefix),
    };
    const res = await submitSignedPageUpdate(buildInput(f), { ...f.deps, store: flaky });
    expect(res.ok).toBe(true);
  });
});

describe("submitSignedPageUpdate — 'What I want next' write gate", () => {
  // NOW is 2026-12-05; a validUntil of 2026-12-20 is 15 days out (live),
  // 2026-12-01 is past, 2027-01-20 is past the 30-day ceiling.
  const goodField = {
    type: "want-next",
    want: "A reviewer for my new course",
    offer: "50 HBAR, or a review swap",
    validUntil: "2026-12-20",
    notWant: "No paid-promotion pitches",
  };

  function fixtureWithContent(content: unknown): Fixture {
    const f = makeFixture(makeWalletEd25519());
    return {
      ...f,
      deps: {
        ...f.deps,
        fetchPageContent: async (cid: string) => (cid === NEW_CID ? content : null),
      },
    };
  }

  it("accepts a page whose field holds exactly the four parts", async () => {
    const f = fixtureWithContent({ username: "danny", blocks: [goodField] });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
  });

  it("accepts a page with no field at all", async () => {
    const f = fixtureWithContent({ username: "danny", blocks: [{ type: "bio", text: "hi" }] });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(true);
  });

  it("rejects a field with a blank want — the write gate, not the lenient read path", async () => {
    const f = fixtureWithContent({
      username: "danny",
      blocks: [{ ...goodField, want: "  " }],
    });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("want-next-invalid");
  });

  it("rejects a field whose date has already passed", async () => {
    const f = fixtureWithContent({
      username: "danny",
      blocks: [{ ...goodField, validUntil: "2026-12-01" }],
    });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("want-next-invalid");
  });

  it("rejects a field dated past the 30-day ceiling", async () => {
    const f = fixtureWithContent({
      username: "danny",
      blocks: [{ ...goodField, validUntil: "2027-01-20" }],
    });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("want-next-invalid");
  });

  it("rejects a second 'What I want next' block — one field per page", async () => {
    const f = fixtureWithContent({ username: "danny", blocks: [goodField, { ...goodField }] });
    const res = await submitSignedPageUpdate(buildInput(f), f.deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("want-next-duplicate");
  });
});
