/**
 * Wallet sign-in persistence fix (Dec 6 2026, branch danny/wallet-persist-dec06).
 *
 * Brandon's report: "I've connected the app to my wallet already today,
 * I shouldnt have to re connect it every time I leave the app because
 * I'm wasting funds." Root cause (path 2, external browser +
 * WalletConnect → HashPack app): reconnecting WAS re-signing — the
 * picker's only entry minted a fresh paid VSLOGIN tx (~$0.0001 each)
 * instead of reusing the valid stored session, and boot restore was
 * single-shot fail-closed with a 0.0.x-only gate that discarded live
 * alias pairings.
 *
 * Pure-function tests here; React wiring (runPick, boot effect, banner)
 * is pinned by source assertions in wallet-signin-loop.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldReuseStoredSession, type StoredSession } from "./session-message";
import {
  normalizeRestoredAccountId,
  resolveReconnectAdapterId,
} from "./wallet";
import {
  extractBuildId,
  isNewerBuildAvailable,
  readCurrentBuildId,
  shouldCheckForUpdate,
} from "./app-update";

const CHAIN_ID = 295;
const NOW = 1_790_000_000_000;
// 0.0.10424063 in canonical long-zero form.
const ACCOUNT_0X = "0x00000000000000000000000000000000009f0eff";
const ALIAS_0X = "0x30c6d2b2e1a34f5a6b7c8d9e0f1a2b3c4d5e6f7a";

function storedSession(overrides?: Partial<StoredSession>): StoredSession {
  return {
    token: "tok",
    address: ACCOUNT_0X,
    chainId: CHAIN_ID,
    adapterId: "hashpack",
    expiresAtMs: NOW + 60_000,
    ...overrides,
  };
}

describe("shouldReuseStoredSession — signIn() never re-charges a live session", () => {
  it("reuses the session when no wallet is connected yet", () => {
    expect(
      shouldReuseStoredSession({ stored: storedSession(), chainId: CHAIN_ID, connectedAccount: null, nowMs: NOW }),
    ).toBe(true);
  });

  it("reuses the session when the connected wallet is the same account (0.0.x form)", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession(),
        chainId: CHAIN_ID,
        connectedAccount: "0.0.10424063",
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  it("reuses the session when the connected wallet reports its alias EVM form", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession({ address: ALIAS_0X }),
        chainId: CHAIN_ID,
        connectedAccount: ALIAS_0X,
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  it("does NOT reuse for a different connected wallet (account switch = real re-sign)", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession(),
        chainId: CHAIN_ID,
        connectedAccount: "0.0.99999999",
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does NOT reuse an expired session", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession({ expiresAtMs: NOW - 1 }),
        chainId: CHAIN_ID,
        connectedAccount: null,
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does NOT reuse a session for another chain", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession({ chainId: 296 }),
        chainId: CHAIN_ID,
        connectedAccount: null,
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does NOT reuse when there is no stored session", () => {
    expect(
      shouldReuseStoredSession({ stored: null, chainId: CHAIN_ID, connectedAccount: null, nowMs: NOW }),
    ).toBe(false);
  });

  it("does NOT reuse when the connected address is unparseable", () => {
    expect(
      shouldReuseStoredSession({
        stored: storedSession(),
        chainId: CHAIN_ID,
        connectedAccount: "garbage",
        nowMs: NOW,
      }),
    ).toBe(false);
  });
});

describe("normalizeRestoredAccountId — a live pairing is never discarded for its address form", () => {
  it("passes 0.0.x through", () => {
    expect(normalizeRestoredAccountId("0.0.10424063")).toBe("0.0.10424063");
  });

  it("converts a long-zero EVM address back to 0.0.x", () => {
    expect(normalizeRestoredAccountId(ACCOUNT_0X)).toBe("0.0.10424063");
  });

  it("keeps an alias EVM address as-is instead of discarding the pairing", () => {
    expect(normalizeRestoredAccountId(ALIAS_0X)).toBe(ALIAS_0X);
  });

  it("accepts an uppercase-checksummed alias address", () => {
    const upper = "0x30C6D2B2E1A34F5A6B7C8D9E0F1A2B3C4D5E6F7A";
    expect(normalizeRestoredAccountId(upper)).toBe(upper);
  });

  it("rejects empty, null, undefined, and garbage", () => {
    expect(normalizeRestoredAccountId(null)).toBeNull();
    expect(normalizeRestoredAccountId(undefined)).toBeNull();
    expect(normalizeRestoredAccountId("")).toBeNull();
    expect(normalizeRestoredAccountId("   ")).toBeNull();
    expect(normalizeRestoredAccountId("not-an-address")).toBeNull();
    expect(normalizeRestoredAccountId("0.0.abc")).toBeNull();
    expect(normalizeRestoredAccountId("0x1234")).toBeNull();
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeRestoredAccountId("  0.0.10424063  ")).toBe("0.0.10424063");
  });
});

describe("resolveReconnectAdapterId — pair-only reconnect uses the right wallet", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prefers the adapter the stored session was issued with", () => {
    expect(resolveReconnectAdapterId("blade")).toBe("blade");
    expect(resolveReconnectAdapterId("walletconnect")).toBe("walletconnect");
    expect(resolveReconnectAdapterId("hashpack")).toBe("hashpack");
  });

  it("falls back to HashPack when nothing is stored anywhere", () => {
    expect(resolveReconnectAdapterId(null)).toBe("hashpack");
    expect(resolveReconnectAdapterId(undefined)).toBe("hashpack");
    expect(resolveReconnectAdapterId("")).toBe("hashpack");
  });

  it("falls back instead of trusting an unknown stored adapter id", () => {
    expect(resolveReconnectAdapterId("code")).toBe("hashpack");
    expect(resolveReconnectAdapterId("metamask")).toBe("hashpack");
  });

  it("falls back to the last paired adapter when the session carries none", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => (k === "vs-wallet-adapter-v1" ? "blade" : null),
        setItem: () => {},
        removeItem: () => {},
      },
    });
    expect(resolveReconnectAdapterId(null)).toBe("blade");
  });
});

describe("app-update — version check core (stale-bundle safety net)", () => {
  it("extractBuildId reads the id from Next.js __NEXT_DATA__ HTML", () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">{"props":{},"page":"/","query":{},"buildId":"abc123-xyz","assetPrefix":""}</script>`;
    expect(extractBuildId(html)).toBe("abc123-xyz");
  });

  it("extractBuildId reads the App Router flight payload (the real production shape)", () => {
    // Raw production HTML: the flight payload is a JS string, so the
    // quotes are backslash-escaped: \"P\":null,\"b\":\"<id>\".
    const escaped =
      `<script>self.__next_f.push([1,"0:{\\"P\\":null,\\"b\\":\\"rkHjWKYUY_M8zL4LZBTMd\\",\\"p\\":\\"\\",\\"c\\":[\\"\\",\\"\\"]}"])</script>`;
    expect(extractBuildId(escaped)).toBe("rkHjWKYUY_M8zL4LZBTMd");
    // Unescaped variant (same payload after JSON parsing).
    const plain = `0:{"P":null,"b":"rkHjWKYUY_M8zL4LZBTMd","p":"","c":["",""]}`;
    expect(extractBuildId(plain)).toBe("rkHjWKYUY_M8zL4LZBTMd");
  });

  it("extractBuildId tolerates whitespace around the colon", () => {
    expect(extractBuildId(`{"buildId" : "dpl_1"}`)).toBe("dpl_1");
  });

  it("extractBuildId returns null when no build id is present", () => {
    expect(extractBuildId("<html><body>hello</body></html>")).toBeNull();
    expect(extractBuildId("")).toBeNull();
    expect(extractBuildId(`{"buildId":""}`)).toBeNull();
  });

  it("readCurrentBuildId reads the running document's __NEXT_DATA__", () => {
    const doc = {
      getElementById: (id: string) =>
        id === "__NEXT_DATA__"
          ? { textContent: JSON.stringify({ buildId: "running-1" }) }
          : null,
    } as unknown as Document;
    expect(readCurrentBuildId(doc)).toBe("running-1");
  });

  it("readCurrentBuildId reads the running document's flight payload when there is no __NEXT_DATA__", () => {
    const outerHTML =
      `<html><head></head><body><script>self.__next_f.push([1,"0:{\\"P\\":null,\\"b\\":\\"live-build-9\\",\\"p\\":\\"\\"}"])</script></body></html>`;
    const doc = {
      getElementById: () => null,
      documentElement: { outerHTML },
    } as unknown as Document;
    expect(readCurrentBuildId(doc)).toBe("live-build-9");
  });

  it("readCurrentBuildId returns null without the script tag, with bad JSON, or with no id", () => {
    const noTag = { getElementById: () => null } as unknown as Document;
    expect(readCurrentBuildId(noTag)).toBeNull();
    const badJson = {
      getElementById: () => ({ textContent: "{not json" }),
    } as unknown as Document;
    expect(readCurrentBuildId(badJson)).toBeNull();
    const noId = {
      getElementById: () => ({ textContent: JSON.stringify({ page: "/" }) }),
    } as unknown as Document;
    expect(readCurrentBuildId(noId)).toBeNull();
  });

  it("isNewerBuildAvailable is true only when both ids are known and differ", () => {
    expect(isNewerBuildAvailable("a", "b")).toBe(true);
    expect(isNewerBuildAvailable("a", "a")).toBe(false);
    expect(isNewerBuildAvailable(null, "b")).toBe(false);
    expect(isNewerBuildAvailable("a", null)).toBe(false);
    expect(isNewerBuildAvailable(null, null)).toBe(false);
    expect(isNewerBuildAvailable("", "b")).toBe(false);
  });

  it("shouldCheckForUpdate runs the first check and throttles the rest", () => {
    expect(shouldCheckForUpdate(1_000, null)).toBe(true);
    expect(shouldCheckForUpdate(1_000, 1_000)).toBe(false);
    expect(shouldCheckForUpdate(1_000 + 9 * 60 * 1000, 1_000)).toBe(false);
    expect(shouldCheckForUpdate(1_000 + 10 * 60 * 1000, 1_000)).toBe(true);
    expect(shouldCheckForUpdate(1_000 + 11 * 60 * 1000, 1_000)).toBe(true);
  });
});
