/**
 * Tests for user-sign-in codes (lib/server/user-signin-codes.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 * The raw code is only ever asserted at issuance; afterwards only hashes
 * exist in the store.
 */
import { describe, it, expect } from "vitest";
import type { KvStore } from "./store";
import {
  accountIdentityAddress,
  bindWalletToAccount,
  bumpAccountSessionVersion,
  generateUserSigninCode,
  getAccountMeta,
  getAccountSessionVersion,
  normalizeUserSigninCode,
  looksLikeSeedPhrase,
  mintUserSigninCode,
  verifyUserSigninCode,
  getUserSigninCodeRecord,
  revokeUserSigninCode,
  getCodeSessionVersion,
  bumpCodeSessionVersion,
  consumeCodeWriteCap,
  setAccountMeta,
  isUsernameLoginLocked,
  CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS,
  USERNAME_LOGIN_FAIL_MAX_ATTEMPTS,
  USER_SIGNIN_CODE_ALPHABET,
} from "./user-signin-codes";

function fakeStore(): KvStore {
  const map = new Map<string, string>();
  const counts = new Map<string, number>();
  return {
    async get(k: string) {
      return map.get(k) ?? null;
    },
    async set(k: string, v: string) {
      map.set(k, v);
    },
    async del(k: string) {
      map.delete(k);
      counts.delete(k);
    },
    async incr(k: string) {
      const n = (counts.get(k) ?? 0) + 1;
      counts.set(k, n);
      map.set(k, String(n));
      return n;
    },
    async setNx(k: string, v: string) {
      if (map.has(k)) return false;
      map.set(k, v);
      return true;
    },
    async clearPrefix(prefix: string) {
      for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k);
      for (const k of [...counts.keys()]) if (k.startsWith(prefix)) counts.delete(k);
    },
    __map: map,
  } as unknown as KvStore;
}

describe("user-signin-codes", () => {
  it("generates 16-char codes in XXXX-XXXX-XXXX-XXXX form from the unambiguous alphabet", () => {
    for (let i = 0; i < 20; i++) {
      const code = generateUserSigninCode();
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      for (const c of code.replace(/-/g, "")) {
        expect(USER_SIGNIN_CODE_ALPHABET.includes(c)).toBe(true);
      }
      // No two generated codes collide in a small sample.
      expect(normalizeUserSigninCode(code)).toHaveLength(16);
    }
    const a = generateUserSigninCode();
    const b = generateUserSigninCode();
    expect(a).not.toBe(b);
  });

  it("normalizes codes (case/dash-insensitive) and rejects bad shapes", () => {
    expect(normalizeUserSigninCode("abcd-efgh-jkmn-pqrs")).toBe("ABCDEFGHJKMNPQRS");
    expect(normalizeUserSigninCode("abcd efgh jkmn pqrs")).toBe("ABCDEFGHJKMNPQRS");
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQRS")).toBe("ABCDEFGHJKMNPQRS");
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQR")).toBeNull(); // 15 chars
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQRST")).toBeNull(); // 17 chars
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQR0")).toBeNull(); // 0 not in alphabet
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQRO")).toBeNull(); // O not in alphabet
    expect(normalizeUserSigninCode("ABCD-EFGH-JKMN-PQR1")).toBeNull(); // 1 not in alphabet
    expect(normalizeUserSigninCode("")).toBeNull();
    expect(normalizeUserSigninCode(null)).toBeNull();
    expect(normalizeUserSigninCode(123)).toBeNull();
  });

  it("detects seed-phrase-shaped input (12/24 words)", () => {
    expect(looksLikeSeedPhrase("abandon ".repeat(11).trim() + " about")).toBe(true);
    expect(looksLikeSeedPhrase(Array.from({ length: 24 }, () => "abandon").join(" "))).toBe(true);
    expect(looksLikeSeedPhrase("ABCD-EFGH-JKLM-NPQR")).toBe(false);
    expect(looksLikeSeedPhrase("eleven words here only")).toBe(false);
    expect(looksLikeSeedPhrase("")).toBe(false);
    expect(looksLikeSeedPhrase(null)).toBe(false);
  });

  it("issues a code and verifies it; the raw code never lands in the store", async () => {
    const store = fakeStore();
    const { code, record, rotated } = await mintUserSigninCode(
      "danny",
      "0x0000000000000000000000000000000000000001",
      {},
      store,
    );
    expect(rotated).toBe(false);
    expect(record.username).toBe("danny");
    expect(record.version).toBe(1);
    expect(record.revokedAt).toBeNull();
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // The store holds only hashes — the raw code appears nowhere.
    const map = (store as unknown as { __map: Map<string, string> }).__map;
    for (const v of map.values()) {
      expect(v).not.toContain(code);
      expect(v).not.toContain(code.replace(/-/g, ""));
    }
    // …and the record itself carries the hash, not the code.
    expect(record.codeHash).toMatch(/^[0-9a-f]{64}$/);

    const v = await verifyUserSigninCode("danny", code, store);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.record.username).toBe("danny");

    // Wrong page, wrong code, wrong case-insensitive-but-wrong value: all fail.
    expect((await verifyUserSigninCode("forge", code, store)).ok).toBe(false);
    expect((await verifyUserSigninCode("danny", generateUserSigninCode(), store)).ok).toBe(false);
    expect((await verifyUserSigninCode("danny", "not-a-code", store)).ok).toBe(false);
  });

  it("issuing a second code rotates: the old code dies, version bumps", async () => {
    const store = fakeStore();
    const first = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", {}, store);
    const second = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", {}, store);
    expect(second.rotated).toBe(true);
    expect(second.record.version).toBe(2);
    expect((await verifyUserSigninCode("danny", first.code, store)).ok).toBe(false);
    expect((await verifyUserSigninCode("danny", second.code, store)).ok).toBe(true);
    // Only one live record for the page.
    const live = await getUserSigninCodeRecord("danny", store);
    expect(live?.codeId).toBe(second.record.codeId);
  });

  it("revocation kills the code immediately", async () => {
    const store = fakeStore();
    const { code } = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", {}, store);
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(true);
    expect(await revokeUserSigninCode("danny", store)).toBe(true);
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(false);
    expect(await getUserSigninCodeRecord("danny", store)).toBeNull();
    expect(await revokeUserSigninCode("danny", store)).toBe(false);
  });

  it("locks a presented code value after 5 failed attempts for 15 minutes", async () => {
    const store = fakeStore();
    const { code } = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", {}, store);
    const wrong = generateUserSigninCode();
    expect(wrong).not.toBe(code);
    for (let i = 0; i < CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS; i++) {
      const r = await verifyUserSigninCode("danny", wrong, store);
      expect(r.ok).toBe(false);
      expect((r as { locked?: boolean }).locked).toBeUndefined();
    }
    const locked = await verifyUserSigninCode("danny", wrong, store);
    expect(locked.ok).toBe(false);
    expect((locked as { locked?: boolean }).locked).toBe(true);
    // The real code still works — the lockout is per presented value.
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(true);
  });

  it("code-session generation starts at 0 and bumps on sign-out", async () => {
    const store = fakeStore();
    expect(await getCodeSessionVersion("danny", store)).toBe(0);
    expect(await bumpCodeSessionVersion("danny", store)).toBe(1);
    expect(await getCodeSessionVersion("danny", store)).toBe(1);
    expect(await bumpCodeSessionVersion("danny", store)).toBe(2);
  });

  it("per-code daily write cap allows 50 then refuses", async () => {
    const store = fakeStore();
    for (let i = 0; i < 50; i++) {
      const r = await consumeCodeWriteCap("danny", store);
      expect(r.allowed).toBe(true);
    }
    const over = await consumeCodeWriteCap("danny", store);
    expect(over.allowed).toBe(false);
    expect(over.used).toBe(51);
    // Another page has its own budget.
    expect((await consumeCodeWriteCap("forge", store)).allowed).toBe(true);
  });

  it("rejects bad usernames and owner addresses at mint time", async () => {
    const store = fakeStore();
    await expect(
      mintUserSigninCode("DANNY!", "0x0000000000000000000000000000000000000001", {}, store),
    ).rejects.toThrow();
    await expect(mintUserSigninCode("danny", "not-an-address", {}, store)).rejects.toThrow();
    await expect(mintUserSigninCode("danny", "0.0.123", {}, store)).rejects.toThrow();
  });

  it("mints a handle-only account with no wallet, and the code verifies", async () => {
    const store = fakeStore();
    const { code, record } = await mintUserSigninCode("solo", null, { kind: "handle" }, store);
    expect(record.ownerAddress).toBeNull();
    expect(record.kind).toBe("handle");
    expect(record.version).toBe(1);
    const verified = await verifyUserSigninCode("solo", code, store);
    expect(verified.ok).toBe(true);
    // The identity address for a handle-only account is deterministic
    // (no key exists for it) and stable across reads.
    const a = accountIdentityAddress("solo", null);
    expect(a).toMatch(/^0x[0-9a-f]{40}$/);
    expect(a).toBe(accountIdentityAddress("solo", null));
    expect(a).not.toBe(accountIdentityAddress("other", null));
    // A wallet owner resolves to its own address.
    expect(
      accountIdentityAddress("danny", "0x0000000000000000000000000000000000000001"),
    ).toBe("0x0000000000000000000000000000000000000001");
  });

  it("stores salted hashes: the stored hash is not the unsalted hash", async () => {
    const store = fakeStore();
    const { createHash } = await import("node:crypto");
    const { code, record } = await mintUserSigninCode(
      "danny",
      "0x0000000000000000000000000000000000000001",
      {},
      store,
    );
    expect(record.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(record.codeHash).toMatch(/^[0-9a-f]{64}$/);
    const normalized = normalizeUserSigninCode(code);
    const legacy = createHash("sha256").update(normalized ?? "", "utf8").digest("hex");
    expect(record.codeHash).not.toBe(legacy);
    // And the salted record still verifies.
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(true);
  });

  it("per-username failure budget: 20 failures lock the handle, a success clears it", async () => {
    const store = fakeStore();
    const { code } = await mintUserSigninCode(
      "budget",
      "0x0000000000000000000000000000000000000001",
      {},
      store,
    );
    expect(await isUsernameLoginLocked("budget", store)).toBe(false);
    // Distinct wrong values each time (all from the code alphabet — no
    // I, L, O, 0, or 1, so they normalize), so the per-code lockout (5
    // per value) never fires — only the per-username budget (20/hour) counts.
    const letters = "ABCDEFGHJKMNPQRSTUVWXYZ";
    for (let i = 0; i < USERNAME_LOGIN_FAIL_MAX_ATTEMPTS - 1; i++) {
      const wrong = `BBBB-BBBB-BBBB-${letters[i]}234`;
      const r = await verifyUserSigninCode("budget", wrong, store);
      expect(r.ok).toBe(false);
      expect((r as { locked?: boolean }).locked).toBeUndefined();
    }
    const last = await verifyUserSigninCode("budget", "BBBB-BBBB-BBBB-9999", store);
    expect(last.ok).toBe(false);
    expect((last as { locked?: boolean }).locked).toBe(true);
    expect(await isUsernameLoginLocked("budget", store)).toBe(true);
    // While locked, even the CORRECT code is refused.
    const correct = await verifyUserSigninCode("budget", code, store);
    expect(correct.ok).toBe(false);
    expect((correct as { locked?: boolean }).locked).toBe(true);
    // A different handle is unaffected.
    expect(await isUsernameLoginLocked("other", store)).toBe(false);
  });

  it("bindWalletToAccount records the owner and keeps the code working", async () => {
    const store = fakeStore();
    const { code } = await mintUserSigninCode("solo", null, { kind: "handle" }, store);
    const wallet = "0x00000000000000000000000000000000000000a1";
    expect(await bindWalletToAccount("solo", wallet, "page", store)).toBe(true);
    const record = await getUserSigninCodeRecord("solo", store);
    expect(record?.ownerAddress).toBe(wallet);
    expect(record?.kind).toBe("page");
    expect(accountIdentityAddress("solo", record?.ownerAddress ?? null)).toBe(wallet);
    // The same code still verifies after the bind.
    expect((await verifyUserSigninCode("solo", code, store)).ok).toBe(true);
    // Unknown handles can't bind.
    expect(await bindWalletToAccount("nobody", wallet, "page", store)).toBe(false);
  });

  it("account-wide session generation starts at 0 and bumps on sign-out-everywhere", async () => {
    const store = fakeStore();
    expect(await getAccountSessionVersion("danny", store)).toBe(0);
    expect(await bumpAccountSessionVersion("danny", store)).toBe(1);
    expect(await getAccountSessionVersion("danny", store)).toBe(1);
  });

  it("account metadata round-trips and defaults nulls", async () => {
    const store = fakeStore();
    expect(await getAccountMeta("danny", store)).toBeNull();
    const meta = await setAccountMeta("danny", { walletBoundAt: 123 }, store);
    expect(meta?.createdAt).toBeGreaterThan(0);
    expect(meta?.walletBoundAt).toBe(123);
    expect(meta?.lastRecoveryUse).toBeNull();
    expect(meta?.introLinked).toBe(false);
    const reread = await getAccountMeta("danny", store);
    expect(reread?.walletBoundAt).toBe(123);
  });
});
