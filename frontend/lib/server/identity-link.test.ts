/**
 * identity-link — unit tests (dual-path, Dec 9 2026).
 *
 * The wallet-first bootstrap (ensureAccountForPage) and the one verified
 * link read (getLinkedIdentity / isWalletLinkedToHandle) run against the
 * in-memory KV store. No network, no chain.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  ensureAccountForPage,
  getUserSigninCodeRecord,
  mintUserSigninCode,
} from "./user-signin-codes";
import { putPasskeyCredential } from "./account-passkeys";
import { getLinkedIdentity, isWalletLinkedToHandle } from "./identity-link";

let store: KvStore;
beforeEach(() => {
  store = createMemoryKvStore();
});

const OWNER = "0x000000000000000000000000000000000000a11c";
const OTHER = "0x00000000000000000000000000000000000000b0";

describe("ensureAccountForPage — wallet-first bootstrap", () => {
  it("creates a page-kind record for a fresh handle, code discarded", async () => {
    const rec = await ensureAccountForPage("alice", OWNER, store);
    expect(rec).not.toBeNull();
    expect(rec?.username).toBe("alice");
    expect(rec?.kind).toBe("page");
    expect(rec?.ownerAddress).toBe(OWNER);
    expect(rec?.version).toBe(1);
    expect(typeof rec?.codeHash).toBe("string");
    // The record is readable back through the normal getter.
    const again = await getUserSigninCodeRecord("alice", store);
    expect(again?.codeId).toBe(rec?.codeId);
  });

  it("returns the existing record untouched on a second call (no rotation)", async () => {
    const first = await ensureAccountForPage("alice", OWNER, store);
    const second = await ensureAccountForPage("alice", OWNER, store);
    expect(second?.codeId).toBe(first?.codeId);
    expect(second?.version).toBe(1);
  });

  it("does not overwrite a handle-only account's record", async () => {
    const minted = await mintUserSigninCode("bob", null, { kind: "handle" }, store);
    const bootstrapped = await ensureAccountForPage("bob", OWNER, store);
    expect(bootstrapped?.codeId).toBe(minted.record.codeId);
    expect(bootstrapped?.kind).toBe("handle");
    expect(bootstrapped?.ownerAddress).toBeNull();
  });

  it("returns null on bad input", async () => {
    expect(await ensureAccountForPage("bad name!", OWNER, store)).toBeNull();
    expect(await ensureAccountForPage("alice", "not-an-address", store)).toBeNull();
  });
});

describe("getLinkedIdentity — one verified link read", () => {
  it("reads the wallet link, meta, and passkey count from one store", async () => {
    await ensureAccountForPage("alice", OWNER, store);
    await putPasskeyCredential(
      "alice",
      {
        credentialId: "cred-1",
        publicKey: "AAAA",
        counter: 0,
        transports: [],
        deviceType: "singleDevice",
        backedUp: false,
        label: "Phone",
        createdAt: Date.now(),
        lastUsedAt: null,
      },
      store,
    );
    const link = await getLinkedIdentity("alice", store);
    expect(link).not.toBeNull();
    expect(link?.username).toBe("alice");
    expect(link?.kind).toBe("page");
    expect(link?.ownerAddress).toBe(OWNER);
    expect(link?.passkeyCount).toBe(1);
    expect(link?.codeVersion).toBe(1);
  });

  it("returns null for a handle with no account", async () => {
    expect(await getLinkedIdentity("nobody", store)).toBeNull();
    expect(await getLinkedIdentity("bad name!", store)).toBeNull();
  });

  it("isWalletLinkedToHandle matches only the bound wallet", async () => {
    await ensureAccountForPage("alice", OWNER, store);
    expect(await isWalletLinkedToHandle("alice", OWNER, store)).toBe(true);
    expect(await isWalletLinkedToHandle("alice", OTHER, store)).toBe(false);
    expect(await isWalletLinkedToHandle("alice", OWNER.toUpperCase(), store)).toBe(true);
    expect(await isWalletLinkedToHandle("nobody", OWNER, store)).toBe(false);
  });
});
