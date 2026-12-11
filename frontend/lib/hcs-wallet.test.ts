import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { assertHcsMessageFits, MAX_HCS_MESSAGE_BYTES, submitHcsViaWallet } from "./hcs-wallet";
import { WalletTimeoutError } from "./wallet-timeout";

describe("assertHcsMessageFits", () => {
  it("accepts a small message and returns the JSON", () => {
    const json = assertHcsMessageFits({ v: 1, kind: "post", text: "hi" });
    expect(json).toBe(JSON.stringify({ v: 1, kind: "post", text: "hi" }));
  });

  it("accepts a message exactly at the cap", () => {
    const filler = "x".repeat(MAX_HCS_MESSAGE_BYTES - JSON.stringify({ t: "" }).length);
    expect(() => assertHcsMessageFits({ t: filler })).not.toThrow();
  });

  it("throws a user-friendly error for an oversized message", () => {
    const tooLong = "x".repeat(MAX_HCS_MESSAGE_BYTES + 1);
    expect(() => assertHcsMessageFits({ t: tooLong })).toThrow(
      /too long.*shorten your message/i,
    );
  });
});

describe("submitHcsViaWallet wallet silence", () => {
  beforeAll(async () => {
    // Warm the SDK module cache with real timers so the fake-timer test
    // below isn't waiting on dynamic-import IO.
    await import("@hiero-ledger/sdk");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("throws WalletTimeoutError(txId) when the outcome is unknown — never 'failed, try again'", async () => {
    // Mirror node: tx not found, no head signal → outcome stays unknown.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    vi.useFakeTimers();
    const pending = submitHcsViaWallet(
      "0.0.7001",
      { v: 1, kind: "post", text: "hi" },
      {
        // Wallet never answers (lost response / stale session).
        signAndExecuteTransaction: () => new Promise<never>(() => {}),
        accountId: "0.0.1234",
        network: "mainnet",
      },
    );
    const assertion = expect(pending).rejects.toBeInstanceOf(WalletTimeoutError);
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    await pending.catch((e: unknown) => {
      const err = e as WalletTimeoutError;
      expect(err.txId).toMatch(/^0\.0\.1234@\d+\.\d+$/);
      expect(err.message.toLowerCase()).not.toContain("failed");
    });
  });
});
