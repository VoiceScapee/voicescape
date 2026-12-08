import { describe, expect, it } from "vitest";
import {
  hbarLegOf,
  readWantNext,
  tradeFeeTinybars,
  tradeScheduleMemo,
  validateTradeLeg,
  validateWantNext,
  WANT_NEXT_TTL_MS,
  type WantNext,
} from "./trade";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0); // Dec 7 2026 noon UTC

function field(over: Partial<WantNext> = {}): WantNext {
  return {
    want: "10 USDC for a logo review",
    offer: "I will pay 5 HBAR or trade a Buddy build",
    validUntil: "2026-12-20",
    notWant: "No cold DMs about meme coins",
    ...over,
  };
}

describe("readWantNext — no inference anywhere", () => {
  it("reads a current field verbatim", () => {
    const r = readWantNext([{ type: "want-next", ...field() }], NOW);
    expect(r.status).toBe("current");
    if (r.status !== "current") throw new Error("expected current");
    expect(r.field.want).toBe("10 USDC for a logo review");
    expect(r.notWantStated).toBe(true);
  });

  it("missing block is unknown, never 'wants nothing'", () => {
    expect(readWantNext([], NOW)).toEqual({ status: "unknown", reason: "missing" });
    expect(readWantNext([{ type: "bio", text: "hi" }], NOW)).toEqual({
      status: "unknown",
      reason: "missing",
    });
    expect(readWantNext(null, NOW)).toEqual({ status: "unknown", reason: "missing" });
  });

  it("an empty want is unknown — never 'wants nothing'", () => {
    const r = readWantNext([{ type: "want-next", ...field({ want: "   " }) }], NOW);
    expect(r).toEqual({ status: "unknown", reason: "incomplete" });
  });

  it("an empty offer is unknown", () => {
    const r = readWantNext([{ type: "want-next", ...field({ offer: "" }) }], NOW);
    expect(r).toEqual({ status: "unknown", reason: "incomplete" });
  });

  it("an empty notWant is fine — no exclusions stated, not an inference", () => {
    const r = readWantNext([{ type: "want-next", ...field({ notWant: "" }) }], NOW);
    expect(r.status).toBe("current");
    if (r.status !== "current") throw new Error("expected current");
    expect(r.field.notWant).toBe("");
    expect(r.notWantStated).toBe(false);
  });

  it("a past date is stale, with the words returned marked expired", () => {
    const r = readWantNext([{ type: "want-next", ...field({ validUntil: "2026-12-01" }) }], NOW);
    expect(r.status).toBe("stale");
    if (r.status !== "stale") throw new Error("expected stale");
    expect(r.expiredOn).toBe("2026-12-01");
    expect(r.field.want).toBe("10 USDC for a logo review");
  });

  it("a date of today is current through the end of the day", () => {
    const r = readWantNext([{ type: "want-next", ...field({ validUntil: "2026-12-07" }) }], NOW);
    expect(r.status).toBe("current");
  });

  it("an unparseable date is unknown", () => {
    expect(readWantNext([{ type: "want-next", ...field({ validUntil: "soon" }) }], NOW)).toEqual({
      status: "unknown",
      reason: "invalid-date",
    });
    expect(
      readWantNext([{ type: "want-next", ...field({ validUntil: "2026-02-31" }) }], NOW),
    ).toEqual({ status: "unknown", reason: "invalid-date" });
  });

  it("extra keys in the block are ignored by the reader", () => {
    const r = readWantNext(
      [{ type: "want-next", ...field(), secretExtra: "ignored" }],
      NOW,
    );
    expect(r.status).toBe("current");
  });
});

describe("validateWantNext — exactly four fields", () => {
  it("accepts a complete field", () => {
    const r = validateWantNext(field(), NOW);
    expect(r.ok).toBe(true);
  });

  it("rejects a fifth key", () => {
    const r = validateWantNext({ ...field(), price: "5 HBAR" }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/exactly four/);
  });

  it("rejects a date more than 30 days out — never silently clamped", () => {
    const r = validateWantNext({ ...field(), validUntil: "2027-02-01" }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/30 days/);
  });

  it("accepts a date exactly 30 days out", () => {
    const r = validateWantNext({ ...field(), validUntil: "2027-01-06" }, NOW);
    expect(r.ok).toBe(true);
  });

  it("rejects a past date", () => {
    expect(validateWantNext({ ...field(), validUntil: "2026-12-06" }, NOW).ok).toBe(false);
  });

  it("rejects blank want/offer", () => {
    expect(validateWantNext(field({ want: "" }), NOW).ok).toBe(false);
    expect(validateWantNext(field({ offer: "  " }), NOW).ok).toBe(false);
  });

  it("allows a blank notWant", () => {
    expect(validateWantNext(field({ notWant: "" }), NOW).ok).toBe(true);
  });

  it("rejects over-long fields", () => {
    expect(validateWantNext(field({ want: "x".repeat(201) }), NOW).ok).toBe(false);
  });

  it("TTL constant is 30 days", () => {
    expect(WANT_NEXT_TTL_MS).toBe(30 * 24 * 3600_000);
  });
});

describe("tradeFeeTinybars — 2% on the HBAR leg only", () => {
  it("takes 2% rounded down", () => {
    expect(tradeFeeTinybars(100_000_000n)).toBe(2_000_000n);
    expect(tradeFeeTinybars(50n)).toBe(1n);
  });

  it("dust rounds to zero, never negative", () => {
    expect(tradeFeeTinybars(49n)).toBe(0n);
    expect(tradeFeeTinybars(0n)).toBe(0n);
    expect(tradeFeeTinybars(-5n)).toBe(0n);
  });
});

describe("hbarLegOf", () => {
  it("finds the HBAR leg on either side", () => {
    const hbar = { asset: { kind: "hbar" as const }, amount: "1000" };
    const token = { asset: { kind: "token" as const, tokenId: "0.0.123" }, amount: "5" };
    expect(hbarLegOf(hbar, token)).toEqual({ side: "maker", amountTinybars: 1000n });
    expect(hbarLegOf(token, hbar)).toEqual({ side: "taker", amountTinybars: 1000n });
    expect(hbarLegOf(token, token)).toBeNull();
  });
});

describe("validateTradeLeg", () => {
  it("accepts HBAR and token legs", () => {
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: "1000" })).toBeNull();
    expect(
      validateTradeLeg({ asset: { kind: "token", tokenId: "0.0.123456" }, amount: "5" }),
    ).toBeNull();
  });

  it("rejects bad token ids, zero/decimal/negative amounts, floats", () => {
    expect(validateTradeLeg({ asset: { kind: "token", tokenId: "abc" }, amount: "5" })).toMatch(
      /token id/,
    );
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: "0" })).toMatch(/positive/);
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: "1.5" })).toMatch(/positive/);
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: "-3" })).toMatch(/positive/);
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: 1000 })).toMatch(/positive/);
    expect(validateTradeLeg({ asset: { kind: "hbar" }, amount: "007" })).toMatch(/positive/);
  });
});

describe("tradeScheduleMemo", () => {
  it("fits the 100-byte memo limit", () => {
    const memo = tradeScheduleMemo("abc123");
    expect(memo).toBe("vs-trade:abc123");
    expect(new TextEncoder().encode(memo).length).toBeLessThanOrEqual(100);
  });
});
