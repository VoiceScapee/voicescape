/**
 * Tests for account-recovery-codes (lib/server/account-recovery-codes.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 * The raw codes are only ever asserted at issuance; afterwards only
 * hashes exist in the store.
 */
import { describe, it, expect } from "vitest";
import type { KvStore } from "./store";
import {
  RECOVERY_CODE_SET_SIZE,
  countRemainingRecoveryCodes,
  clearRecoveryCodes,
  issueRecoveryCodes,
  verifyRecoveryCode,
} from "./account-recovery-codes";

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
      return n;
    },
    async setNx(k: string, v: string) {
      if (map.has(k)) return false;
      map.set(k, v);
      return true;
    },
    async clearPrefix(prefix: string) {
      for (const k of [...map.keys()]) {
        if (k.startsWith(prefix)) map.delete(k);
      }
    },
  };
}

const CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

describe("account-recovery-codes", () => {
  it("issues 8 codes in XXXX-XXXX-XXXX-XXXX form", async () => {
    const store = fakeStore();
    const { codes, setId } = await issueRecoveryCodes("danny", store);
    expect(codes).toHaveLength(RECOVERY_CODE_SET_SIZE);
    expect(RECOVERY_CODE_SET_SIZE).toBe(8);
    for (const c of codes) expect(c).toMatch(CODE_RE);
    expect(setId).toMatch(/^[0-9a-f]{16}$/);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(8);
  });

  it("a code verifies exactly once, then is spent", async () => {
    const store = fakeStore();
    const { codes } = await issueRecoveryCodes("danny", store);
    const first = await verifyRecoveryCode("danny", codes[0], store);
    expect(first.ok).toBe(true);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(7);
    const again = await verifyRecoveryCode("danny", codes[0], store);
    expect(again.ok).toBe(false);
    // The other codes still work.
    expect((await verifyRecoveryCode("danny", codes[1], store)).ok).toBe(true);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(6);
  });

  it("wrong codes fail generically, and a code for another handle fails", async () => {
    const store = fakeStore();
    const { codes } = await issueRecoveryCodes("danny", store);
    expect((await verifyRecoveryCode("danny", "AAAA-AAAA-AAAA-AAAA", store)).ok).toBe(false);
    expect((await verifyRecoveryCode("forge", codes[0], store)).ok).toBe(false);
    expect((await verifyRecoveryCode("danny", "not a code", store)).ok).toBe(false);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(8);
  });

  it("issuing a fresh set kills the old codes", async () => {
    const store = fakeStore();
    const { codes: oldCodes } = await issueRecoveryCodes("danny", store);
    const { codes: newCodes } = await issueRecoveryCodes("danny", store);
    expect((await verifyRecoveryCode("danny", oldCodes[0], store)).ok).toBe(false);
    expect((await verifyRecoveryCode("danny", newCodes[0], store)).ok).toBe(true);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(7);
  });

  it("clearing the set removes every code", async () => {
    const store = fakeStore();
    const { codes } = await issueRecoveryCodes("danny", store);
    await clearRecoveryCodes("danny", store);
    expect(await countRemainingRecoveryCodes("danny", store)).toBe(0);
    expect((await verifyRecoveryCode("danny", codes[0], store)).ok).toBe(false);
  });

  it("rejects bad usernames at issue time", async () => {
    const store = fakeStore();
    await expect(issueRecoveryCodes("DANNY!", store)).rejects.toThrow();
    await expect(issueRecoveryCodes("ab", store)).rejects.toThrow();
  });
});
