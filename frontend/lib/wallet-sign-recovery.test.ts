/**
 * Lost-response recovery helpers — pure unit tests. No network, no
 * provider render: the persistence, expiry, and lost-decision rules
 * are tested directly against a fake storage object.
 */
import { describe, expect, it } from "vitest";
import {
  clearPendingSignAttempt,
  DEEP_LINK_FAILED_COPY,
  LOST_SIGN_RECHECK_LIMIT,
  PENDING_SIGN_FRESH_MS,
  PENDING_SIGN_STORAGE_KEY,
  readPendingSignAttempt,
  shouldDeclareSignLost,
  SIGN_LOST_COPY,
  writePendingSignAttempt,
  type PendingSignAttempt,
  type SignStorage,
} from "./wallet-sign-recovery";

function fakeStorage(): SignStorage & { keys: () => string[] } {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    keys: () => [...map.keys()],
  };
}

const NOW = Date.now();

function attempt(over: Partial<PendingSignAttempt> = {}): PendingSignAttempt {
  return {
    accountId: "0.0.10424063",
    adapterId: "hashpack",
    message: "Voicescape wants you to sign in with your Hedera account:\n0.0.10424063\n\nNonce: abcdef0123456789",
    nonce: "abcdef0123456789",
    startedAt: NOW,
    ...over,
  };
}

describe("pending sign attempt persistence", () => {
  it("writes and reads back the same attempt", () => {
    const store = fakeStorage();
    writePendingSignAttempt(attempt(), store);
    expect(readPendingSignAttempt(store, NOW)).toEqual(attempt());
  });

  it("returns null when nothing was written", () => {
    expect(readPendingSignAttempt(fakeStorage(), NOW)).toBeNull();
  });

  it("clears the record", () => {
    const store = fakeStorage();
    writePendingSignAttempt(attempt(), store);
    clearPendingSignAttempt(store);
    expect(store.getItem(PENDING_SIGN_STORAGE_KEY)).toBeNull();
    expect(readPendingSignAttempt(store, NOW)).toBeNull();
  });

  it("keeps a fresh attempt (under one hour)", () => {
    const store = fakeStorage();
    writePendingSignAttempt(attempt({ startedAt: NOW - PENDING_SIGN_FRESH_MS + 1000 }), store);
    expect(readPendingSignAttempt(store, NOW)).not.toBeNull();
  });

  it("drops an expired attempt and removes the record", () => {
    const store = fakeStorage();
    writePendingSignAttempt(attempt({ startedAt: NOW - PENDING_SIGN_FRESH_MS - 1000 }), store);
    expect(readPendingSignAttempt(store, NOW)).toBeNull();
    expect(store.getItem(PENDING_SIGN_STORAGE_KEY)).toBeNull();
  });

  it("drops corrupt JSON and removes the record", () => {
    const store = fakeStorage();
    store.setItem(PENDING_SIGN_STORAGE_KEY, "{not json");
    expect(readPendingSignAttempt(store, NOW)).toBeNull();
    expect(store.getItem(PENDING_SIGN_STORAGE_KEY)).toBeNull();
  });

  it("drops a bad-shaped record (missing nonce) and removes it", () => {
    const store = fakeStorage();
    const { nonce: _nonce, ...withoutNonce } = attempt();
    store.setItem(PENDING_SIGN_STORAGE_KEY, JSON.stringify(withoutNonce));
    expect(readPendingSignAttempt(store, NOW)).toBeNull();
    expect(store.getItem(PENDING_SIGN_STORAGE_KEY)).toBeNull();
  });

  it("never throws when storage is unavailable", () => {
    const throwing: SignStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => writePendingSignAttempt(attempt(), throwing)).not.toThrow();
    expect(readPendingSignAttempt(throwing, NOW)).toBeNull();
    expect(() => clearPendingSignAttempt(throwing)).not.toThrow();
  });
});

describe("shouldDeclareSignLost", () => {
  it("is false below the limit", () => {
    expect(shouldDeclareSignLost(0)).toBe(false);
    expect(shouldDeclareSignLost(LOST_SIGN_RECHECK_LIMIT - 1)).toBe(false);
  });

  it("is true at and above the limit", () => {
    expect(shouldDeclareSignLost(LOST_SIGN_RECHECK_LIMIT)).toBe(true);
    expect(shouldDeclareSignLost(LOST_SIGN_RECHECK_LIMIT + 5)).toBe(true);
  });
});

describe("user-facing copy", () => {
  it("names the lost response plainly, without blaming the user", () => {
    expect(SIGN_LOST_COPY).toContain("approval didn't reach us");
    expect(SIGN_LOST_COPY).not.toMatch(/you (failed|didn't approve|timed out)/i);
  });

  it("tells the user what to do when the deep link fails", () => {
    expect(DEEP_LINK_FAILED_COPY).toContain("open HashPack");
  });
});
