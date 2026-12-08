/**
 * Voicescape spending policy — pure, deterministic guardrails for agent
 * money actions (tip / buy / x402) on mainnet.
 *
 * Why this module exists (scope §0.2): Agent Kit 4.1.0 ships only
 * MaxRecipientsPolicy + RejectToolPolicy — no amount cap, no daily cap, no
 * allowlist policy — and kit hooks fire only for kit BaseTool runs. Our real
 * money flows (tipPage / buyListing) are ContractExecuteTransactions built
 * in frontend/lib/server/agents/executor.ts, NOT kit tools, so kit policies
 * do not fire there. The evaluators below are the real policy layer for our
 * payment paths; `buildKitPolicyHooks` is only the adapter for the day a kit
 * BaseTool transfer runs.
 *
 * Defaults mirror live behaviour so nothing changes on merge: the
 * per-transaction cap is 100 HBAR, matching the existing MAX_HBAR_PER_OP
 * (executor.ts:41); allowlists and the daily cap default to open/unset
 * (opt-in via config, Phase 3). No network, no signing, no storage here —
 * every check is a pure function of its inputs.
 */
import { MaxRecipientsPolicy, RejectToolPolicy } from "@hashgraph/hedera-agent-kit/policies";
import { HASHSCAN_TX_BASE, TIPS_CONTRACT_ID } from "../tx-proof";

export const TINYBARS_PER_HBAR = 100_000_000n;

/** Default per-transaction cap, HBAR — matches MAX_HBAR_PER_OP (executor.ts:41). */
export const DEFAULT_MAX_HBAR_PER_TX = 100;

export type PolicyCode =
  | "SPEND_OK"
  | "SPEND_OVER_PER_TX_CAP"
  | "SPEND_OVER_DAILY_CAP"
  | "SPEND_RECIPIENT_NOT_ALLOWLISTED"
  | "SPEND_ENDPOINT_NOT_ALLOWLISTED"
  | "SPEND_TOOL_BLOCKED"
  | "SPEND_GRANT_EXPIRED"
  | "SPEND_BELOW_MINIMUM";

export interface SpendingPolicyConfig {
  /** Per-transaction cap, HBAR. Defaults to 100 (DEFAULT_MAX_HBAR_PER_TX). */
  maxHbarPerTx: number;
  /** Daily cumulative cap, HBAR. null = no daily cap (open). */
  dailyCapHbar: number | null;
  /**
   * Recipient allowlist: account ids (0.0.x), usernames, or EVM addresses,
   * stored lowercased. null or empty = open (no block). Matched case-insensitively.
   */
  allowlistedRecipients: ReadonlySet<string> | null;
  /**
   * x402 endpoint allowlist: exact endpoint strings. null or empty = open.
   * Matched exactly (case-sensitive) — endpoints are URLs, not identifiers.
   */
  allowlistedEndpoints: ReadonlySet<string> | null;
  /** Tools an agent may never be offered / may never call. */
  blockedTools: ReadonlySet<string>;
  /** Epoch ms after which the spending grant has expired. null = no expiry. */
  grantExpiresAtMs: number | null;
}

/**
 * Tools blocked by default: allowance approvals (an agent must never be able
 * to approve spending on the owner's behalf) and account create/delete.
 * These are kit tool names — the same names RejectToolPolicy takes.
 */
const DEFAULT_BLOCKED_TOOLS: ReadonlyArray<string> = [
  "approve_hbar_allowance_tool",
  "approve_token_allowance_tool",
  "create_account_tool",
  "delete_account_tool",
];

export function defaultSpendingPolicy(
  overrides?: Partial<SpendingPolicyConfig>,
): SpendingPolicyConfig {
  return {
    maxHbarPerTx: overrides?.maxHbarPerTx ?? DEFAULT_MAX_HBAR_PER_TX,
    dailyCapHbar: overrides?.dailyCapHbar ?? null,
    // Defensive copies: a caller's set is never mutated, and later mutation
    // of the returned config's sets never leaks back into the caller's set.
    allowlistedRecipients: overrides?.allowlistedRecipients
      ? new Set(overrides.allowlistedRecipients)
      : null,
    allowlistedEndpoints: overrides?.allowlistedEndpoints
      ? new Set(overrides.allowlistedEndpoints)
      : null,
    blockedTools: overrides?.blockedTools
      ? new Set(overrides.blockedTools)
      : new Set(DEFAULT_BLOCKED_TOOLS),
    grantExpiresAtMs: overrides?.grantExpiresAtMs ?? null,
  };
}

export interface PolicyDecision {
  allowed: boolean;
  code: PolicyCode;
  /** Plain-words reason naming the rule and the numbers. */
  reason: string;
  /** Short name of the check that decided, e.g. "per-tx-cap". */
  rule: string;
  /** Daily allowance left (HBAR, floored at 0) when a daily cap is set, else null. */
  remainingDailyHbar: string | null;
}

function resolvePolicy(policy?: SpendingPolicyConfig): SpendingPolicyConfig {
  return policy ?? defaultSpendingPolicy();
}

/** Daily allowance left, HBAR string — cap minus settled, floored at 0; null when no cap. */
function remainingDaily(
  policy: SpendingPolicyConfig,
  settledTodayTinybars: bigint,
): string | null {
  if (policy.dailyCapHbar === null || policy.dailyCapHbar === undefined) return null;
  const capTiny = hbarToTinybars(policy.dailyCapHbar);
  const remaining = capTiny - settledTodayTinybars;
  return tinybarsToHbarString(remaining > 0n ? remaining : 0n);
}

interface AmountCheckInput {
  amountTinybars: bigint;
  settledTodayTinybars?: bigint;
  nowMs?: number;
  policy?: SpendingPolicyConfig;
}

/**
 * Checks shared by every money action, in order: grant expiry, then
 * positive amount, then per-tx cap, then daily cap. Returns the blocking
 * decision, or null when the amount passes all four. `label` is the verb
 * used in reasons ("Tip", "Purchase", "x402 payment").
 */
function checkGrantAndAmount(
  input: AmountCheckInput,
  label: string,
): { decision: PolicyDecision | null; policy: SpendingPolicyConfig; remaining: string | null } {
  const policy = resolvePolicy(input.policy);
  const nowMs = input.nowMs ?? Date.now();
  const settled = input.settledTodayTinybars ?? 0n;
  const remaining = remainingDaily(policy, settled);
  const amount = input.amountTinybars;

  if (policy.grantExpiresAtMs !== null && nowMs >= policy.grantExpiresAtMs) {
    return {
      policy,
      remaining,
      decision: {
        allowed: false,
        code: "SPEND_GRANT_EXPIRED",
        reason:
          `${label} blocked: the spending grant expired at ` +
          `${new Date(policy.grantExpiresAtMs).toISOString()}.`,
        rule: "grant-expiry",
        remainingDailyHbar: remaining,
      },
    };
  }
  if (amount <= 0n) {
    return {
      policy,
      remaining,
      decision: {
        allowed: false,
        code: "SPEND_BELOW_MINIMUM",
        reason: `${label} amount must be positive (got ${tinybarsToHbarString(amount)} HBAR).`,
        rule: "minimum-amount",
        remainingDailyHbar: remaining,
      },
    };
  }
  const capTiny = hbarToTinybars(policy.maxHbarPerTx);
  if (amount > capTiny) {
    return {
      policy,
      remaining,
      decision: {
        allowed: false,
        code: "SPEND_OVER_PER_TX_CAP",
        reason:
          `${label} of ${tinybarsToHbarString(amount)} HBAR exceeds the ` +
          `per-transaction cap of ${policy.maxHbarPerTx} HBAR.`,
        rule: "per-tx-cap",
        remainingDailyHbar: remaining,
      },
    };
  }
  if (policy.dailyCapHbar !== null && policy.dailyCapHbar !== undefined) {
    const dailyCapTiny = hbarToTinybars(policy.dailyCapHbar);
    if (settled + amount > dailyCapTiny) {
      return {
        policy,
        remaining,
        decision: {
          allowed: false,
          code: "SPEND_OVER_DAILY_CAP",
          reason:
            `${label} of ${tinybarsToHbarString(amount)} HBAR would take today's settled ` +
            `spend to ${tinybarsToHbarString(settled + amount)} HBAR, over the daily cap ` +
            `of ${policy.dailyCapHbar} HBAR (${remaining} HBAR remaining).`,
          rule: "daily-cap",
          remainingDailyHbar: remaining,
        },
      };
    }
  }
  return { policy, remaining, decision: null };
}

function okDecision(
  label: string,
  amountTinybars: bigint,
  policy: SpendingPolicyConfig,
  remaining: string | null,
): PolicyDecision {
  return {
    allowed: true,
    code: "SPEND_OK",
    reason:
      `${label} of ${tinybarsToHbarString(amountTinybars)} HBAR is within policy ` +
      `(per-transaction cap ${policy.maxHbarPerTx} HBAR).`,
    rule: "ok",
    remainingDailyHbar: remaining,
  };
}

/**
 * Recipient-allowlist check, shared by tip (account id / username) and buy
 * (EVM address / account id). Only enforced when the allowlist is set and
 * non-empty; entries are matched lowercased. `display` is what the reason
 * names when nothing matches.
 */
function checkRecipientAllowlist(
  policy: SpendingPolicyConfig,
  candidates: Array<string | null | undefined>,
  display: string,
  remaining: string | null,
): PolicyDecision | null {
  if (!policy.allowlistedRecipients || policy.allowlistedRecipients.size === 0) return null;
  const matched = candidates.some(
    (c) => c !== null && c !== undefined && policy.allowlistedRecipients!.has(c.toLowerCase()),
  );
  if (matched) return null;
  return {
    allowed: false,
    code: "SPEND_RECIPIENT_NOT_ALLOWLISTED",
    reason: `Recipient ${display} is not on the recipient allowlist.`,
    rule: "recipient-allowlist",
    remainingDailyHbar: remaining,
  };
}

export function evaluateTip(input: {
  amountTinybars: bigint;
  recipientAccountId?: string | null;
  recipientUsername?: string;
  settledTodayTinybars?: bigint;
  nowMs?: number;
  policy?: SpendingPolicyConfig;
}): PolicyDecision {
  const { decision, policy, remaining } = checkGrantAndAmount(input, "Tip");
  if (decision) return decision;
  const blocked = checkRecipientAllowlist(
    policy,
    [input.recipientAccountId, input.recipientUsername],
    input.recipientUsername ?? input.recipientAccountId ?? "unknown recipient",
    remaining,
  );
  if (blocked) return blocked;
  return okDecision("Tip", input.amountTinybars, policy, remaining);
}

export function evaluateBuy(input: {
  amountTinybars: bigint;
  sellerEvm?: string | null;
  sellerAccountId?: string | null;
  settledTodayTinybars?: bigint;
  nowMs?: number;
  policy?: SpendingPolicyConfig;
}): PolicyDecision {
  const { decision, policy, remaining } = checkGrantAndAmount(input, "Purchase");
  if (decision) return decision;
  const blocked = checkRecipientAllowlist(
    policy,
    [input.sellerEvm, input.sellerAccountId],
    input.sellerAccountId ?? input.sellerEvm ?? "unknown seller",
    remaining,
  );
  if (blocked) return blocked;
  return okDecision("Purchase", input.amountTinybars, policy, remaining);
}

export function evaluateX402(input: {
  amountTinybars: bigint;
  endpoint?: string;
  payTo?: string | null;
  settledTodayTinybars?: bigint;
  nowMs?: number;
  policy?: SpendingPolicyConfig;
}): PolicyDecision {
  const { decision, policy, remaining } = checkGrantAndAmount(input, "x402 payment");
  if (decision) return decision;
  if (policy.allowlistedEndpoints && policy.allowlistedEndpoints.size > 0) {
    if (!input.endpoint || !policy.allowlistedEndpoints.has(input.endpoint)) {
      return {
        allowed: false,
        code: "SPEND_ENDPOINT_NOT_ALLOWLISTED",
        reason: `Endpoint ${input.endpoint ?? "unknown endpoint"} is not on the endpoint allowlist.`,
        rule: "endpoint-allowlist",
        remainingDailyHbar: remaining,
      };
    }
  }
  const blocked = checkRecipientAllowlist(
    policy,
    [input.payTo],
    input.payTo ?? "unknown payee",
    remaining,
  );
  if (blocked) return blocked;
  return okDecision("x402 payment", input.amountTinybars, policy, remaining);
}

export function evaluateToolCall(input: {
  tool: string;
  policy?: SpendingPolicyConfig;
}): PolicyDecision {
  const policy = resolvePolicy(input.policy);
  if (policy.blockedTools.has(input.tool)) {
    return {
      allowed: false,
      code: "SPEND_TOOL_BLOCKED",
      reason: `Tool "${input.tool}" is blocked by spending policy.`,
      rule: "tool-blocklist",
      remainingDailyHbar: null,
    };
  }
  return {
    allowed: true,
    code: "SPEND_OK",
    reason: `Tool "${input.tool}" is not blocked by spending policy.`,
    rule: "ok",
    remainingDailyHbar: null,
  };
}

/**
 * Exact HBAR → tinybars via toFixed(8): 1 HBAR = 100,000,000 tinybars, and
 * HBAR has at most 8 decimals, so nothing is lost. Rejects non-finite or
 * negative inputs — a negative amount must never silently become a huge
 * unsigned value downstream.
 */
export function hbarToTinybars(hbar: number): bigint {
  if (!Number.isFinite(hbar) || hbar < 0) {
    throw new Error(`hbarToTinybars: expected a finite non-negative HBAR amount, got ${hbar}`);
  }
  const fixed = hbar.toFixed(8); // e.g. "1.50000000"
  const [whole, frac] = fixed.split(".");
  return BigInt(whole) * TINYBARS_PER_HBAR + BigInt(frac);
}

/** Exact tinybars → HBAR string, up to 8 decimals, no trailing zeros ("1.5", "0.00000001", "100"). */
export function tinybarsToHbarString(tiny: bigint): string {
  const sign = tiny < 0n ? "-" : "";
  const abs = tiny < 0n ? -tiny : tiny;
  const whole = abs / TINYBARS_PER_HBAR;
  const frac = abs % TINYBARS_PER_HBAR;
  if (frac === 0n) return `${sign}${whole.toString()}`;
  return `${sign}${whole.toString()}.${frac.toString().padStart(8, "0").replace(/0+$/, "")}`;
}

export interface MoneyActionRecord {
  kind: "tip" | "buy" | "x402";
  /** What triggered the action (e.g. the MCP tool name or executor op). */
  trigger: string;
  /** The agent's stated intent in its own words. */
  intent: string;
  policy: PolicyDecision;
  amountTinybars: string;
  amountHbar: string;
  recipient: string;
  contractId: string;
  txId: string | null;
  hashscanUrl: string | null;
  dryRunOk: boolean | null;
  createdAtMs: number;
}

export function makeMoneyActionRecord(input: {
  kind: "tip" | "buy" | "x402";
  trigger: string;
  intent: string;
  policy: PolicyDecision;
  amountTinybars: bigint;
  recipient: string;
  contractId?: string;
  txId?: string | null;
  dryRunOk?: boolean | null;
  nowMs?: number;
}): MoneyActionRecord {
  const txId = input.txId ?? null;
  return {
    kind: input.kind,
    trigger: input.trigger,
    intent: input.intent,
    policy: input.policy,
    amountTinybars: input.amountTinybars.toString(),
    amountHbar: tinybarsToHbarString(input.amountTinybars),
    recipient: input.recipient,
    contractId: input.contractId ?? TIPS_CONTRACT_ID,
    txId,
    hashscanUrl: txId ? hashscanTxUrl(txId) : null,
    dryRunOk: input.dryRunOk ?? null,
    createdAtMs: input.nowMs ?? Date.now(),
  };
}

export function hashscanTxUrl(txId: string): string {
  return `${HASHSCAN_TX_BASE}/${txId}`;
}

/**
 * Kit transfer-tool names, for the RejectToolPolicy below. These are the
 * tools that move funds through the kit — the kit's own MaxRecipientsPolicy
 * lists the same set as its default relevantTools.
 */
const KIT_TRANSFER_TOOLS: ReadonlyArray<string> = [
  "transfer_hbar_tool",
  "transfer_hbar_with_allowance_tool",
  "transfer_fungible_token_tool",
  "transfer_fungible_token_with_allowance_tool",
  "transfer_non_fungible_token_tool",
  "transfer_non_fungible_token_with_allowance_tool",
  "transfer_erc20_tool",
  "transfer_erc721_tool",
];

/**
 * Kit adapter: the two stock Agent Kit 4.1.0 policies for the day a kit
 * BaseTool transfer actually runs — RejectToolPolicy over the configured
 * blocklist plus every kit transfer tool (fail-closed: kit transfers are not
 * our money path, our money moves through tipPage/buyListing contract calls)
 * and MaxRecipientsPolicy(1) (tip/buy are single-recipient by construction).
 *
 * This import is isolated to this adapter on purpose: the pure evaluators
 * above have no kit dependency, so their tests never load the kit.
 *
 * DOCUMENTED LIMIT: kit policies/hooks fire only for kit BaseTool runs
 * (Context.hooks). They do NOT fire on our tipPage/buyListing contract-call
 * paths in executor.ts — those are guarded by evaluateTip/evaluateBuy
 * above. Wiring only this adapter would silently guard nothing.
 */
export function buildKitPolicyHooks(policy?: SpendingPolicyConfig): unknown[] {
  const cfg = resolvePolicy(policy);
  const rejected = [...new Set([...cfg.blockedTools, ...KIT_TRANSFER_TOOLS])];
  return [new RejectToolPolicy(rejected), new MaxRecipientsPolicy(1)];
}
