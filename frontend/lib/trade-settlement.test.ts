import { AccountId, Client, TransactionId } from "@hiero-ledger/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  buildTradeSchedule,
  buildTradeTransfer,
  findScheduleByMemo,
  getScheduleStatus,
  isTokenAssociated,
  requiredAssociations,
  tradeFeeFor,
  waitForScheduleExecution,
} from "./trade-settlement";
import { TRADE_SCHEDULE_EXPIRY_MS } from "./trade";

const MAKER = "0.0.111";
const TAKER = "0.0.222";
const TREASURY = "0.0.10424063";
const TOKEN = "0.0.999";

/** Peek at the SDK's token transfers — no public getter exists, so the test reads the internal list. */
function tokenTransfers(tx: ReturnType<typeof buildTradeTransfer>): Array<{
  tokenId: string;
  accountId: string;
  amount: string;
}> {
  const raw = (tx as unknown as { _tokenTransfers: Array<unknown> })._tokenTransfers ?? [];
  return raw.map((t) => {
    const o = t as { tokenId: { toString(): string }; accountId: { toString(): string }; amount: { toString(): string } };
    return { tokenId: o.tokenId.toString(), accountId: o.accountId.toString(), amount: o.amount.toString() };
  });
}

function hbarList(tx: ReturnType<typeof buildTradeTransfer>): Array<{ account: string; tinybars: string }> {
  return tx.hbarTransfersList.map((t) => ({
    account: t.accountId.toString(),
    tinybars: t.amount.toTinybars().toString(),
  }));
}

/** Freeze a built transfer the way the wallet flow does (tx id set first). */
function freeze(tx: ReturnType<typeof buildTradeTransfer>): void {
  tx.setTransactionId(TransactionId.generate(AccountId.fromString(TAKER)));
  tx.freezeWith(Client.forMainnet());
}

describe("buildTradeTransfer — maker sends HBAR, taker sends a token", () => {
  it("carries both legs plus the 2% taker→treasury fee leg, balanced", () => {
    const tx = buildTradeTransfer({
      makerAccount: MAKER,
      takerAccount: TAKER,
      makerLeg: { asset: { kind: "hbar" }, amount: "100000000" }, // maker sends 1 HBAR
      takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "7" },
    }, "vs-trade:abc");
    const list = hbarList(tx);
    // HBAR leg is 100,000,000 tinybars → fee 2,000,000 (2%), paid by the taker.
    expect(list).toContainEqual({ account: MAKER, tinybars: "-100000000" });
    expect(list).toContainEqual({ account: TAKER, tinybars: "98000000" }); // +100,000,000 − 2,000,000 fee
    expect(list).toContainEqual({ account: TREASURY, tinybars: "2000000" });
    const sum = list.reduce((acc, t) => acc + BigInt(t.tinybars), 0n);
    expect(sum).toBe(0n);
    const tokens = tokenTransfers(tx);
    expect(tokens).toContainEqual({ tokenId: TOKEN, accountId: TAKER, amount: "-7" });
    expect(tokens).toContainEqual({ tokenId: TOKEN, accountId: MAKER, amount: "7" });
    // The tx freezes cleanly — the SDK validates per-asset balance.
    expect(() => freeze(tx)).not.toThrow();
  });

  it("charges the fee on the HBAR leg even when the taker sends the HBAR", () => {
    const tx = buildTradeTransfer({
      makerAccount: MAKER,
      takerAccount: TAKER,
      makerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "7" },
      takerLeg: { asset: { kind: "hbar" }, amount: "50000000" }, // taker sends 0.5 HBAR
    }, "vs-trade:abc");
    const list = hbarList(tx);
    // Fee is 2% of the 50,000,000-tinybar HBAR leg = 1,000,000, still taker→treasury.
    expect(list).toContainEqual({ account: TAKER, tinybars: "-51000000" }); // −50,000,000 − 1,000,000 fee
    expect(list).toContainEqual({ account: MAKER, tinybars: "50000000" });
    expect(list).toContainEqual({ account: TREASURY, tinybars: "1000000" });
    expect(() => freeze(tx)).not.toThrow();
  });
});

describe("buildTradeTransfer — token ↔ token is fee-free", () => {
  it("carries only the two token legs, no HBAR at all", () => {
    const tx = buildTradeTransfer({
      makerAccount: MAKER,
      takerAccount: TAKER,
      makerLeg: { asset: { kind: "token", tokenId: "0.0.100" }, amount: "10" },
      takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "3" },
    }, "vs-trade:abc");
    expect(hbarList(tx)).toEqual([]);
    const tokens = tokenTransfers(tx);
    expect(tokens).toHaveLength(4);
    expect(tokens).toContainEqual({ tokenId: "0.0.100", accountId: MAKER, amount: "-10" });
    expect(tokens).toContainEqual({ tokenId: "0.0.100", accountId: TAKER, amount: "10" });
    expect(tokens).toContainEqual({ tokenId: TOKEN, accountId: TAKER, amount: "-3" });
    expect(tokens).toContainEqual({ tokenId: TOKEN, accountId: MAKER, amount: "3" });
    expect(() => freeze(tx)).not.toThrow();
  });
});

describe("buildTradeTransfer — validation", () => {
  const base = {
    makerAccount: MAKER,
    takerAccount: TAKER,
    makerLeg: { asset: { kind: "hbar" as const }, amount: "1000" },
    takerLeg: { asset: { kind: "token" as const, tokenId: TOKEN }, amount: "5" },
  };
  it("rejects the same account on both sides", () => {
    expect(() => buildTradeTransfer({ ...base, takerAccount: MAKER }, "vs-trade:x")).toThrow(
      /two different accounts/,
    );
  });
  it("rejects the same asset on both legs", () => {
    expect(() =>
      buildTradeTransfer(
        { ...base, takerLeg: { asset: { kind: "hbar" }, amount: "5" } },
        "vs-trade:x",
      ),
    ).toThrow(/two different assets/);
  });
  it("rejects a bad leg", () => {
    expect(() =>
      buildTradeTransfer({ ...base, makerLeg: { asset: { kind: "hbar" }, amount: "0" } }, "vs-trade:x"),
    ).toThrow(/invalid/);
  });
});

describe("buildTradeSchedule", () => {
  it("memo carries the accept id, expiry is 24h, execute-on-signatures", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const transfer = buildTradeTransfer(
      {
        makerAccount: MAKER,
        takerAccount: TAKER,
        makerLeg: { asset: { kind: "hbar" }, amount: "1000" },
        takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "5" },
      },
      "vs-trade:abc123",
    );
    const schedule = buildTradeSchedule(transfer, "abc123", now);
    expect(schedule.getScheduleMemo).toBe("vs-trade:abc123");
    expect(schedule.waitForExpiry).toBe(false);
    const expiry = schedule.expirationTime;
    expect(expiry).not.toBeNull();
    const expiryMs = Number(expiry!.seconds) * 1000 + Math.floor(Number(expiry!.nanos) / 1_000_000);
    expect(expiryMs - now).toBe(TRADE_SCHEDULE_EXPIRY_MS);
  });
});

describe("tradeFeeFor + requiredAssociations", () => {
  it("fee is 2% of the HBAR leg, 0 for token-only", () => {
    expect(
      tradeFeeFor({
        makerAccount: MAKER,
        takerAccount: TAKER,
        makerLeg: { asset: { kind: "hbar" }, amount: "100000000" },
        takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "5" },
      }),
    ).toBe(2000000n);
    expect(
      tradeFeeFor({
        makerAccount: MAKER,
        takerAccount: TAKER,
        makerLeg: { asset: { kind: "token", tokenId: "0.0.100" }, amount: "10" },
        takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "5" },
      }),
    ).toBe(0n);
  });

  it("each side must be associated with the token it RECEIVES", () => {
    expect(
      requiredAssociations({
        makerAccount: MAKER,
        takerAccount: TAKER,
        makerLeg: { asset: { kind: "token", tokenId: "0.0.100" }, amount: "10" },
        takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "5" },
      }),
    ).toEqual([
      { account: TAKER, tokenId: "0.0.100" },
      { account: MAKER, tokenId: TOKEN },
    ]);
    expect(
      requiredAssociations({
        makerAccount: MAKER,
        takerAccount: TAKER,
        makerLeg: { asset: { kind: "hbar" }, amount: "1000" },
        takerLeg: { asset: { kind: "token", tokenId: TOKEN }, amount: "5" },
      }),
    ).toEqual([{ account: MAKER, tokenId: TOKEN }]);
  });
});

function mockFetch(routes: Array<[RegExp, unknown]>): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    for (const [re, body] of routes) {
      if (re.test(url)) {
        return { ok: true, status: 200, json: async () => body } as Response;
      }
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

describe("mirror readers (mocked fetch)", () => {
  it("getScheduleStatus decodes execution + the executed tx id", async () => {
    const fetchFn = mockFetch([
      [
        /\/schedules\/0\.0\.555$/,
        {
          schedule_id: "0.0.555",
          creator_account_id: TAKER,
          payer_account_id: TAKER,
          memo: "vs-trade:abc",
          executed_timestamp: "1790000000.000000000",
          scheduled_transaction_id: "0.0.222@1790000000.000000000",
          expiration_time: "1790086400.000000000",
        },
      ],
    ]);
    const s = await getScheduleStatus("0.0.555", fetchFn);
    expect(s?.executed).toBe(true);
    expect(s?.executedTxId).toBe("0.0.222@1790000000.000000000");
    expect(s?.memo).toBe("vs-trade:abc");
    expect(s?.expired).toBe(false);
  });

  it("findScheduleByMemo matches the exact memo in the creator's list", async () => {
    const fetchFn = mockFetch([
      [
        /\/schedules\?account\.id=0\.0\.222/,
        {
          schedules: [
            { schedule_id: "0.0.1", memo: "vs-trade:other", expiration_time: "9999999999.000000000" },
            { schedule_id: "0.0.2", memo: "vs-trade:abc", expiration_time: "9999999999.000000000" },
          ],
        },
      ],
    ]);
    expect(await findScheduleByMemo(TAKER, "vs-trade:abc", 100, fetchFn)).toBe("0.0.2");
  });

  it("isTokenAssociated reads the account's token list", async () => {
    const yes = mockFetch([[/\/accounts\/0\.0\.222\/tokens/, { tokens: [{ token_id: TOKEN }] }]]);
    const no = mockFetch([[/\/accounts\/0\.0\.222\/tokens/, { tokens: [] }]]);
    expect(await isTokenAssociated(TAKER, TOKEN, yes)).toBe(true);
    expect(await isTokenAssociated(TAKER, TOKEN, no)).toBe(false);
  });

  it("waitForScheduleExecution returns the executed tx id, throws on expiry", async () => {
    const executed = mockFetch([
      [
        /\/schedules\/0\.0\.555$/,
        {
          schedule_id: "0.0.555",
          memo: "vs-trade:abc",
          executed_timestamp: "1790000000.000000000",
          scheduled_transaction_id: "0.0.222@1790000000.000000000",
          expiration_time: "1790086400.000000000",
        },
      ],
    ]);
    await expect(
      waitForScheduleExecution("0.0.555", { timeoutMs: 5000, pollMs: 10, fetchFn: executed }),
    ).resolves.toBe("0.0.222@1790000000.000000000");

    const expired = mockFetch([
      [
        /\/schedules\/0\.0\.555$/,
        {
          schedule_id: "0.0.555",
          memo: "vs-trade:abc",
          executed_timestamp: null,
          expiration_time: "1000000000.000000000",
        },
      ],
    ]);
    await expect(
      waitForScheduleExecution("0.0.555", { timeoutMs: 5000, pollMs: 10, fetchFn: expired }),
    ).rejects.toThrow(/expired/);
  });
});
