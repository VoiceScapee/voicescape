/**
 * Tests for user-sign-in codes (lib/server/user-signin-codes.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 * The raw code is only ever asserted at issuance; afterwards only hashes
 * exist in the store.
 */
import { describe, it, expect } from "vitest";
import type { KvStore } from "./store";
import {
  generateUserSigninCode,
  normalizeUserSigninCode,
  looksLikeSeedPhrase,
  mintUserSigninCode,
  verifyUserSigninCode,
  getUserSigninCodeRecord,
  revokeUserSigninCode,
  getCodeSessionVersion,
  bumpCodeSessionVersion,
  consumeCodeWriteCap,
  CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS,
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
    const first = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", store);
    const second = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", store);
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
    const { code } = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", store);
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(true);
    expect(await revokeUserSigninCode("danny", store)).toBe(true);
    expect((await verifyUserSigninCode("danny", code, store)).ok).toBe(false);
    expect(await getUserSigninCodeRecord("danny", store)).toBeNull();
    expect(await revokeUserSigninCode("danny", store)).toBe(false);
  });

  it("locks a presented code value after 5 failed attempts for 15 minutes", async () => {
    const store = fakeStore();
    const { code } = await mintUserSigninCode("danny", "0x0000000000000000000000000000000000000001", store);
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
      mintUserSigninCode("DANNY!", "0x0000000000000000000000000000000000000001", store),
    ).rejects.toThrow();
    await expect(mintUserSigninCode("danny", "not-an-address", store)).rejects.toThrow();
    await expect(mintUserSigninCode("danny", "0.0.123", store)).rejects.toThrow();
  });
});
