/**
 * spending-policy tests — pure functions, no network, no mainnet spend.
 * Covers: defaults, per-tx cap boundary, daily cap boundary, allowlists
 * (open vs set, account/username/EVM, case-insensitive), blocklist, grant
 * expiry, zero/negative amounts, HBAR↔tinybar conversions, the kit-hooks
 * adapter, and the money-action record shape.
 */
import { describe, expect, it } from "vitest";
import { MaxRecipientsPolicy, RejectToolPolicy } from "@hashgraph/hedera-agent-kit/policies";
import {
  TINYBARS_PER_HBAR,
  DEFAULT_MAX_HBAR_PER_TX,
  buildKitPolicyHooks,
  defaultSpendingPolicy,
  evaluateBuy,
  evaluateTip,
  evaluateToolCall,
  evaluateX402,
  hashscanTxUrl,
  hbarToTinybars,
  makeMoneyActionRecord,
  tinybarsToHbarString,
  type SpendingPolicyConfig,
} from "./spending-policy";

const HBAR = (n: number): bigint => hbarToTinybars(n);
const NOW = 1_700_000_000_000;

function policyWith(overrides: Partial<SpendingPolicyConfig>): SpendingPolicyConfig {
  return defaultSpendingPolicy(overrides);
}

describe("defaultSpendingPolicy", () => {
  it("defaults mirror live behaviour: 100 HBAR/op, open allowlists, no daily cap, no expiry", () => {
    const p = defaultSpendingPolicy();
    expect(p.maxHbarPerTx).toBe(100);
    expect(p.maxHbarPerTx).toBe(DEFAULT_MAX_HBAR_PER_TX);
    expect(p.dailyCapHbar).toBeNull();
    expect(p.allowlistedRecipients).toBeNull();
    expect(p.allowlistedEndpoints).toBeNull();
    expect(p.grantExpiresAtMs).toBeNull();
    expect([...p.blockedTools].sort()).toEqual([
      "approve_hbar_allowance_tool",
      "approve_token_allowance_tool",
      "create_account_tool",
      "delete_account_tool",
    ]);
  });

  it("applies overrides and never mutates a passed-in set", () => {
    const recipients = new Set(["danny"]);
    const blocked = new Set(["transfer_hbar_tool"]);
    const p = defaultSpendingPolicy({
      maxHbarPerTx: 5,
      dailyCapHbar: 10,
      allowlistedRecipients: recipients,
      blockedTools: blocked,
      grantExpiresAtMs: NOW + 1000,
    });
    expect(p.maxHbarPerTx).toBe(5);
    expect(p.dailyCapHbar).toBe(10);
    expect(p.allowlistedRecipients).toEqual(new Set(["danny"]));
    expect(p.allowlistedRecipients).not.toBe(recipients);
    expect(p.blockedTools).toEqual(new Set(["transfer_hbar_tool"]));
    expect(p.blockedTools).not.toBe(blocked);
    // Mutating the returned config's sets leaves the caller's sets alone.
    (p.allowlistedRecipients as Set<string>).add("someone-else");
    (p.blockedTools as Set<string>).add("another_tool");
    expect(recipients).toEqual(new Set(["danny"]));
    expect(blocked).toEqual(new Set(["transfer_hbar_tool"]));
  });

  it("returns a fresh blockedTools set on every call", () => {
    const a = defaultSpendingPolicy();
    const b = defaultSpendingPolicy();
    expect(a.blockedTools).not.toBe(b.blockedTools);
  });
});

describe("evaluateTip — per-tx cap", () => {
  it("allows exactly 100 HBAR and blocks 100 HBAR + 1 tinybar", () => {
    expect(evaluateTip({ amountTinybars: HBAR(100) }).code).toBe("SPEND_OK");
    const over = evaluateTip({ amountTinybars: HBAR(100) + 1n });
    expect(over.allowed).toBe(false);
    expect(over.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(over.rule).toBe("per-tx-cap");
    expect(over.reason).toContain("100");
    expect(over.reason).toContain("100.00000001");
  });

  it("honours a tighter configured cap", () => {
    const p = policyWith({ maxHbarPerTx: 1 });
    expect(evaluateTip({ amountTinybars: HBAR(1), policy: p }).allowed).toBe(true);
    expect(evaluateTip({ amountTinybars: HBAR(1.5), policy: p }).code).toBe(
      "SPEND_OVER_PER_TX_CAP",
    );
  });
});

describe("evaluateTip — daily cap", () => {
  it("allows settled + amount == cap, blocks settled + amount > cap", () => {
    const p = policyWith({ dailyCapHbar: 10 });
    const ok = evaluateTip({
      amountTinybars: HBAR(1),
      settledTodayTinybars: HBAR(9),
      policy: p,
    });
    expect(ok.allowed).toBe(true);
    expect(ok.remainingDailyHbar).toBe("1");
    const over = evaluateTip({
      amountTinybars: HBAR(1) + 1n,
      settledTodayTinybars: HBAR(9),
      policy: p,
    });
    expect(over.code).toBe("SPEND_OVER_DAILY_CAP");
    expect(over.rule).toBe("daily-cap");
    expect(over.remainingDailyHbar).toBe("1");
  });

  it("floors remaining at 0 when settled already exceeds the cap", () => {
    const p = policyWith({ dailyCapHbar: 10 });
    const d = evaluateTip({
      amountTinybars: HBAR(1),
      settledTodayTinybars: HBAR(12),
      policy: p,
    });
    expect(d.code).toBe("SPEND_OVER_DAILY_CAP");
    expect(d.remainingDailyHbar).toBe("0");
  });

  it("reports remainingDailyHbar null when no daily cap is set", () => {
    expect(evaluateTip({ amountTinybars: HBAR(1) }).remainingDailyHbar).toBeNull();
  });
});

describe("evaluateTip — allowlist", () => {
  it("is open when the allowlist is null or empty", () => {
    expect(evaluateTip({ amountTinybars: HBAR(1) }).allowed).toBe(true);
    const empty = policyWith({ allowlistedRecipients: new Set() });
    expect(
      evaluateTip({ amountTinybars: HBAR(1), recipientUsername: "anyone", policy: empty })
        .allowed,
    ).toBe(true);
  });

  it("matches by account id and by username, case-insensitively", () => {
    const p = policyWith({ allowlistedRecipients: new Set(["0.0.123", "danny"]) });
    expect(
      evaluateTip({ amountTinybars: HBAR(1), recipientAccountId: "0.0.123", policy: p })
        .allowed,
    ).toBe(true);
    expect(
      evaluateTip({ amountTinybars: HBAR(1), recipientUsername: "Danny", policy: p }).allowed,
    ).toBe(true);
    expect(
      evaluateTip({ amountTinybars: HBAR(1), recipientUsername: "DANNY", policy: p }).allowed,
    ).toBe(true);
  });

  it("blocks a recipient in neither form", () => {
    const p = policyWith({ allowlistedRecipients: new Set(["0.0.123", "danny"]) });
    const d = evaluateTip({
      amountTinybars: HBAR(1),
      recipientAccountId: "0.0.999",
      recipientUsername: "stranger",
      policy: p,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("SPEND_RECIPIENT_NOT_ALLOWLISTED");
    expect(d.rule).toBe("recipient-allowlist");
  });

  it("blocks when no recipient is given at all and an allowlist is set", () => {
    const p = policyWith({ allowlistedRecipients: new Set(["danny"]) });
    expect(evaluateTip({ amountTinybars: HBAR(1), policy: p }).code).toBe(
      "SPEND_RECIPIENT_NOT_ALLOWLISTED",
    );
  });
});

describe("evaluateBuy — allowlist", () => {
  it("matches by seller EVM address (lowercased) and by seller account id", () => {
    const p = policyWith({
      allowlistedRecipients: new Set(["0xabcdef0000000000000000000000000000000001", "0.0.555"]),
    });
    expect(
      evaluateBuy({
        amountTinybars: HBAR(1),
        sellerEvm: "0xABCDEF0000000000000000000000000000000001",
        policy: p,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateBuy({ amountTinybars: HBAR(1), sellerAccountId: "0.0.555", policy: p })
        .allowed,
    ).toBe(true);
    expect(
      evaluateBuy({
        amountTinybars: HBAR(1),
        sellerEvm: "0x0000000000000000000000000000000000000002",
        policy: p,
      }).code,
    ).toBe("SPEND_RECIPIENT_NOT_ALLOWLISTED");
  });
});

describe("evaluateX402", () => {
  it("is open when both allowlists are unset", () => {
    expect(
      evaluateX402({ amountTinybars: HBAR(1), endpoint: "https://example.com/x" }).allowed,
    ).toBe(true);
  });

  it("matches the endpoint exactly and blocks anything else", () => {
    const p = policyWith({
      allowlistedEndpoints: new Set(["https://agent.example.com/meme"]),
    });
    expect(
      evaluateX402({
        amountTinybars: HBAR(1),
        endpoint: "https://agent.example.com/meme",
        policy: p,
      }).allowed,
    ).toBe(true);
    const d = evaluateX402({
      amountTinybars: HBAR(1),
      endpoint: "https://agent.example.com/MEME",
      policy: p,
    });
    expect(d.code).toBe("SPEND_ENDPOINT_NOT_ALLOWLISTED");
    expect(d.rule).toBe("endpoint-allowlist");
    // Missing endpoint with an allowlist set is also a block, not an open pass.
    expect(evaluateX402({ amountTinybars: HBAR(1), policy: p }).code).toBe(
      "SPEND_ENDPOINT_NOT_ALLOWLISTED",
    );
  });

  it("reuses the recipient allowlist for payTo", () => {
    const p = policyWith({ allowlistedRecipients: new Set(["0.0.777"]) });
    expect(
      evaluateX402({ amountTinybars: HBAR(1), payTo: "0.0.777", policy: p }).allowed,
    ).toBe(true);
    expect(evaluateX402({ amountTinybars: HBAR(1), payTo: "0.0.888", policy: p }).code).toBe(
      "SPEND_RECIPIENT_NOT_ALLOWLISTED",
    );
  });

  it("still enforces the per-tx and daily caps", () => {
    const p = policyWith({ dailyCapHbar: 2 });
    // 3 HBAR is under the 100 HBAR per-tx cap but over the 2 HBAR daily cap.
    expect(
      evaluateX402({
        amountTinybars: HBAR(3),
        settledTodayTinybars: HBAR(0),
        policy: p,
      }).code,
    ).toBe("SPEND_OVER_DAILY_CAP");
    // 101 HBAR trips the per-tx cap first, even with a roomy daily cap.
    expect(
      evaluateX402({
        amountTinybars: HBAR(101),
        policy: policyWith({ dailyCapHbar: 500 }),
      }).code,
    ).toBe("SPEND_OVER_PER_TX_CAP");
  });
});

describe("evaluateToolCall — blocklist", () => {
  it("blocks the default blocked tools and allows everything else", () => {
    for (const tool of [
      "approve_hbar_allowance_tool",
      "approve_token_allowance_tool",
      "create_account_tool",
      "delete_account_tool",
    ]) {
      const d = evaluateToolCall({ tool });
      expect(d.allowed).toBe(false);
      expect(d.code).toBe("SPEND_TOOL_BLOCKED");
      expect(d.rule).toBe("tool-blocklist");
    }
    const ok = evaluateToolCall({ tool: "transfer_hbar_tool" });
    expect(ok.allowed).toBe(true);
    expect(ok.code).toBe("SPEND_OK");
    expect(ok.remainingDailyHbar).toBeNull();
  });

  it("honours a custom blocklist", () => {
    const p = policyWith({ blockedTools: new Set(["lookup_blockpage"]) });
    expect(evaluateToolCall({ tool: "lookup_blockpage", policy: p }).code).toBe(
      "SPEND_TOOL_BLOCKED",
    );
    expect(evaluateToolCall({ tool: "approve_hbar_allowance_tool", policy: p }).allowed).toBe(
      true,
    );
  });
});

describe("grant expiry and amount floor", () => {
  it("blocks an expired grant before any other check", () => {
    const p = policyWith({ grantExpiresAtMs: NOW });
    const d = evaluateTip({
      amountTinybars: HBAR(1000),
      nowMs: NOW,
      policy: p,
    });
    expect(d.code).toBe("SPEND_GRANT_EXPIRED");
    expect(d.rule).toBe("grant-expiry");
  });

  it("allows a grant that has not expired yet (expiry is exclusive at the boundary)", () => {
    const p = policyWith({ grantExpiresAtMs: NOW + 1000 });
    expect(evaluateTip({ amountTinybars: HBAR(1), nowMs: NOW, policy: p }).allowed).toBe(
      true,
    );
  });

  it("rejects zero and negative amounts", () => {
    for (const amount of [0n, -5n, -100_000_000n]) {
      const d = evaluateTip({ amountTinybars: amount });
      expect(d.allowed).toBe(false);
      expect(d.code).toBe("SPEND_BELOW_MINIMUM");
      expect(d.rule).toBe("minimum-amount");
    }
    expect(evaluateBuy({ amountTinybars: 0n }).code).toBe("SPEND_BELOW_MINIMUM");
    expect(evaluateX402({ amountTinybars: -1n }).code).toBe("SPEND_BELOW_MINIMUM");
  });
});

describe("hbarToTinybars / tinybarsToHbarString", () => {
  it("converts exactly", () => {
    expect(hbarToTinybars(1.5)).toBe(150_000_000n);
    expect(hbarToTinybars(0.00000001)).toBe(1n);
    expect(hbarToTinybars(100)).toBe(10_000_000_000n);
    expect(hbarToTinybars(0)).toBe(0n);
    expect(TINYBARS_PER_HBAR).toBe(100_000_000n);
  });

  it("rejects non-finite and negative inputs", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.5]) {
      expect(() => hbarToTinybars(bad)).toThrow(Error);
    }
  });

  it("formats exactly with no trailing zeros", () => {
    expect(tinybarsToHbarString(150_000_000n)).toBe("1.5");
    expect(tinybarsToHbarString(1n)).toBe("0.00000001");
    expect(tinybarsToHbarString(10_000_000_000n)).toBe("100");
    expect(tinybarsToHbarString(0n)).toBe("0");
    expect(tinybarsToHbarString(101_000_000n)).toBe("1.01");
    expect(tinybarsToHbarString(-150_000_000n)).toBe("-1.5");
  });

  it("round-trips", () => {
    const cases: Array<[number, string]> = [
      [0, "0"],
      [0.00000001, "0.00000001"],
      [1.5, "1.5"],
      [99.99999999, "99.99999999"],
      [100, "100"],
    ];
    for (const [h, expected] of cases) {
      expect(tinybarsToHbarString(hbarToTinybars(h))).toBe(expected);
    }
  });
});

describe("hashscanTxUrl / makeMoneyActionRecord", () => {
  it("builds a mainnet HashScan transaction URL", () => {
    expect(hashscanTxUrl("0.0.123@1700000000.000000000")).toBe(
      "https://hashscan.io/mainnet/transaction/0.0.123@1700000000.000000000",
    );
  });

  it("records a settled tip with tx + HashScan link", () => {
    const record = makeMoneyActionRecord({
      kind: "tip",
      trigger: "prepare_tip",
      intent: "tip danny 1.5 HBAR for the review",
      policy: evaluateTip({ amountTinybars: HBAR(1.5) }),
      amountTinybars: HBAR(1.5),
      recipient: "danny",
      txId: "0.0.123@1700000000.000000000",
      dryRunOk: true,
      nowMs: NOW,
    });
    expect(record.kind).toBe("tip");
    expect(record.amountTinybars).toBe("150000000");
    expect(record.amountHbar).toBe("1.5");
    expect(record.contractId).toBe("0.0.10854060");
    expect(record.txId).toBe("0.0.123@1700000000.000000000");
    expect(record.hashscanUrl).toBe(
      "https://hashscan.io/mainnet/transaction/0.0.123@1700000000.000000000",
    );
    expect(record.dryRunOk).toBe(true);
    expect(record.createdAtMs).toBe(NOW);
    expect(record.policy.code).toBe("SPEND_OK");
  });

  it("records a blocked action with no tx and no HashScan link", () => {
    const record = makeMoneyActionRecord({
      kind: "buy",
      trigger: "prepare_purchase",
      intent: "buy the listing",
      policy: evaluateBuy({ amountTinybars: HBAR(101) }),
      amountTinybars: HBAR(101),
      recipient: "0.0.999",
      nowMs: NOW,
    });
    expect(record.txId).toBeNull();
    expect(record.hashscanUrl).toBeNull();
    expect(record.dryRunOk).toBeNull();
    expect(record.policy.code).toBe("SPEND_OVER_PER_TX_CAP");
  });

  it("honours an explicit contractId", () => {
    const record = makeMoneyActionRecord({
      kind: "x402",
      trigger: "pay_x402_service",
      intent: "pay for the meme",
      policy: evaluateX402({ amountTinybars: HBAR(1) }),
      amountTinybars: HBAR(1),
      recipient: "0.0.777",
      contractId: "0.0.1",
    });
    expect(record.contractId).toBe("0.0.1");
  });
});

describe("buildKitPolicyHooks", () => {
  it("returns the two stock kit policies: reject-list + max 1 recipient", () => {
    const hooks = buildKitPolicyHooks();
    expect(hooks).toHaveLength(2);
    const [reject, maxRecipients] = hooks;
    expect(reject).toBeInstanceOf(RejectToolPolicy);
    expect(maxRecipients).toBeInstanceOf(MaxRecipientsPolicy);
    expect((reject as RejectToolPolicy).relevantTools).toEqual(
      expect.arrayContaining([
        "approve_hbar_allowance_tool",
        "approve_token_allowance_tool",
        "create_account_tool",
        "delete_account_tool",
        "transfer_hbar_tool",
        "transfer_fungible_token_tool",
        "transfer_non_fungible_token_tool",
      ]),
    );
    expect((maxRecipients as MaxRecipientsPolicy).name).toBe("Max Recipients Policy");
    expect((maxRecipients as MaxRecipientsPolicy).relevantTools).toEqual(
      expect.arrayContaining(["transfer_hbar_tool"]),
    );
  });

  it("uses the configured blocklist", () => {
    const hooks = buildKitPolicyHooks(
      policyWith({ blockedTools: new Set(["custom_blocked_tool"]) }),
    );
    expect((hooks[0] as RejectToolPolicy).relevantTools).toEqual(
      expect.arrayContaining(["custom_blocked_tool", "transfer_hbar_tool"]),
    );
    expect((hooks[0] as RejectToolPolicy).relevantTools).not.toContain(
      "approve_hbar_allowance_tool",
    );
  });
});
