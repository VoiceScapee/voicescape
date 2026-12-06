import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  HOLIDAY_REGISTRATION_INDEX_KEY,
  buildRegistrationMap,
  clearHolidayRegistrationCache,
  deriveRegistrationTxId,
  getHolidayRegistration,
  parseRegistrationIndex,
  refreshHolidayRegistrationIndex,
} from "./holiday-registration-index";
import { getKvStore, resetKvStoreSingleton } from "./store";

const MIRROR = "https://mainnet.mirrornode.hedera.com";
const REGISTRY = "0.0.10854058";
const DANNY_TS = "1789350068.813732104";
const DANNY_TX = "0.0.10857765-1789350062-919733807";

beforeEach(() => {
  resetKvStoreSingleton();
  clearHolidayRegistrationCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseRegistrationIndex", () => {
  it("parses a valid blob", () => {
    const map = parseRegistrationIndex(
      JSON.stringify({ danny: { registeredAt: DANNY_TS, txId: DANNY_TX } }),
    );
    expect(map.danny).toEqual({ registeredAt: DANNY_TS, txId: DANNY_TX });
  });
  it("returns an empty map for malformed JSON or a non-object", () => {
    expect(parseRegistrationIndex("not json")).toEqual({});
    expect(parseRegistrationIndex("[1,2]")).toEqual({});
    expect(parseRegistrationIndex("null")).toEqual({});
  });
  it("drops invalid entries and normalizes an empty txId to null", () => {
    const map = parseRegistrationIndex(
      JSON.stringify({
        good: { registeredAt: DANNY_TS, txId: "" },
        noTs: { txId: DANNY_TX },
        notAnObject: "danny",
      }),
    );
    expect(map).toEqual({ good: { registeredAt: DANNY_TS, txId: null } });
  });
});

describe("buildRegistrationMap", () => {
  it("keeps rows with a timestamp, drops rows without one, attaches tx ids", () => {
    const map = buildRegistrationMap(
      [
        { username: "danny", registeredAt: DANNY_TS },
        { username: "ghost", registeredAt: null },
      ],
      new Map([["danny", DANNY_TX]]),
    );
    expect(map).toEqual({ danny: { registeredAt: DANNY_TS, txId: DANNY_TX } });
  });
  it("defaults a missing tx id to null", () => {
    const map = buildRegistrationMap(
      [{ username: "danny", registeredAt: DANNY_TS }],
      new Map(),
    );
    expect(map.danny.txId).toBeNull();
  });
});

describe("deriveRegistrationTxId", () => {
  it("returns the tx id when the timestamp query finds the Registry call", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          transactions: [
            { transaction_id: DANNY_TX, entity_id: REGISTRY, result: "SUCCESS" },
          ],
        }),
      })),
    );
    expect(await deriveRegistrationTxId(MIRROR, REGISTRY, DANNY_TS)).toBe(DANNY_TX);
  });
  it("returns null when the only result is a different contract", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          transactions: [
            { transaction_id: "0.0.1-1-1", entity_id: "0.0.10854060", result: "SUCCESS" },
          ],
        }),
      })),
    );
    expect(await deriveRegistrationTxId(MIRROR, REGISTRY, DANNY_TS)).toBeNull();
  });
  it("returns null on a failed or erroring mirror call", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect(await deriveRegistrationTxId(MIRROR, REGISTRY, DANNY_TS)).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    expect(await deriveRegistrationTxId(MIRROR, REGISTRY, DANNY_TS)).toBeNull();
  });
});

describe("getHolidayRegistration", () => {
  it("reads an entry from the KV index, null for an unknown username", async () => {
    await getKvStore().set(
      HOLIDAY_REGISTRATION_INDEX_KEY,
      JSON.stringify({ danny: { registeredAt: DANNY_TS, txId: DANNY_TX } }),
      60_000,
    );
    expect(await getHolidayRegistration("danny")).toEqual({
      registeredAt: DANNY_TS,
      txId: DANNY_TX,
    });
    expect(await getHolidayRegistration("nobody")).toBeNull();
  });
  it("returns null when the index is empty", async () => {
    expect(await getHolidayRegistration("danny")).toBeNull();
  });
});

describe("refreshHolidayRegistrationIndex", () => {
  it("builds the index from given scan rows and stores it in KV", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          transactions: [
            { transaction_id: DANNY_TX, entity_id: REGISTRY, result: "SUCCESS" },
          ],
        }),
      })),
    );
    const map = await refreshHolidayRegistrationIndex(REGISTRY, [
      { username: "danny", registeredAt: DANNY_TS },
      { username: "ghost", registeredAt: null },
    ]);
    expect(map).toEqual({ danny: { registeredAt: DANNY_TS, txId: DANNY_TX } });
    // And the render path now reads it back.
    expect(await getHolidayRegistration("danny")).toEqual({
      registeredAt: DANNY_TS,
      txId: DANNY_TX,
    });
  });
  it("leaves txId null when the mirror lookup fails, but still indexes the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("mirror down");
    }));
    const map = await refreshHolidayRegistrationIndex(REGISTRY, [
      { username: "danny", registeredAt: DANNY_TS },
    ]);
    expect(map).toEqual({ danny: { registeredAt: DANNY_TS, txId: null } });
  });
});
