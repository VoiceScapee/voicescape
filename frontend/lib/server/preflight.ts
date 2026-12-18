/**
 * Pre-flight for agent money actions on mainnet: policy check first, then a
 * mirror-node dry-run of the exact contract call, then the exact 98/2 quote.
 *
 * The dry-run is live-confirmed (scope §6, Dec 8 2026, read-only mirror
 * queries, no tx, no signature, no spend): POST
 * https://mainnet.mirrornode.hedera.com/api/v1/contracts/call with EVM hex
 * from/to (NOT 0.0.x), data, value in tinybars as a string, gas 600000.
 *   - valid tipPage("danny", 1 HBAR) -> 200 {"result":"0x"}
 *   - unregistered username -> 400 CONTRACT_REVERT_EXECUTED, revert data is
 *     Error(string) carrying the username
 *   - zero value -> 400, custom error 0x659d0bd5
 *   - buyListing zero seller -> 400, custom error 0xbab7ca35
 *
 * Never signs or submits anything. A mirror failure degrades to a failed
 * pre-flight, never a throw — pre-flight must degrade, not crash.
 */
import { ethers } from "ethers";
import { TIPS_ABI } from "../tx";
import {
  defaultSpendingPolicy,
  evaluateBuy,
  evaluateTip,
  tinybarsToHbarString,
  type PolicyDecision,
  type SpendingPolicyConfig,
} from "./spending-policy";

/** Mirror-node contracts/call endpoint (mainnet). Read-only simulation. */
const MIRROR_CONTRACTS_CALL_URL =
  "https://mainnet.mirrornode.hedera.com/api/v1/contracts/call";

/**
 * EVM address of the Tips contract (0.0.10854060). No module exports it —
 * lib/contracts.ts keeps it as MAINNET_TIPS_EVM and mcp-tools-misc.ts:69 as a
 * local const — so the verified value is copied here with its provenance.
 * Do not change it without changing those two as well.
 */
const TIPS_CONTRACT_EVM = "0x571D6d0C5D5ee7Fc1e47283Ad864305b7f7A88e0";

const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
/** keccak("Error(string)")[:4] — the Solidity revert-string selector. */
const ERROR_STRING_SELECTOR = "0x08c379a0";
const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * est_network_fee_hbar is the same hardcoded "0.1" ceiling quote_tip uses
 * (mcp-tools.ts:3426-3428, grounded in observed mainnet tip calls
 * 0.053–0.090 HBAR). The dry-run does not return a fee, so the ceiling
 * stays the conservative estimate — never print the $0.0001 simple-transfer
 * fee for a tip.
 */
const EST_NETWORK_FEE_HBAR = "0.1";

export interface DryRunResult {
  /** True when the mirror call was actually attempted. */
  ran: boolean;
  /** True only when the mirror returned 200 (simulation succeeded). */
  ok: boolean;
  httpStatus: number | null;
  /** Raw revert data from the mirror ("", if the body carried none). */
  revertData: string | null;
  /** Plain-words reason: decoded revert string, "contract reverted: …", or the mirror failure. */
  reason: string | null;
}

/** Decode an Error(string) revert payload, or null when it isn't one / won't decode. */
function decodeErrorString(revertData: string): string | null {
  if (!revertData.toLowerCase().startsWith(ERROR_STRING_SELECTOR)) return null;
  try {
    const coder = new ethers.AbiCoder();
    const [message] = coder.decode(["string"], `0x${revertData.slice(10)}`);
    return typeof message === "string" ? message : null;
  } catch {
    return null;
  }
}

export async function dryRunContractCall(input: {
  toEvmAddress: string;
  fromEvmAddress: string;
  data: string;
  valueTinybars: bigint;
  gas?: number;
  fetchFn?: typeof fetch;
}): Promise<DryRunResult> {
  const fetchFn = input.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(MIRROR_CONTRACTS_CALL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: input.fromEvmAddress,
        to: input.toEvmAddress,
        data: input.data,
        value: input.valueTinybars.toString(),
        gas: input.gas ?? 600_000,
        estimate: false,
      }),
    });
  } catch (err) {
    // Network failure: degrade, never throw.
    return {
      ran: true,
      ok: false,
      httpStatus: null,
      revertData: null,
      reason: `dry-run request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 200) {
    return { ran: true, ok: true, httpStatus: 200, revertData: null, reason: null };
  }
  const bodyObj = (body !== null && typeof body === "object" ? body : {}) as Record<
    string,
    unknown
  >;
  const revertData = typeof bodyObj.data === "string" ? bodyObj.data : "";
  const isRevert =
    res.status === 400 ||
    JSON.stringify(body ?? "").includes("CONTRACT_REVERT_EXECUTED");
  if (isRevert) {
    const decoded = revertData ? decodeErrorString(revertData) : null;
    const reason =
      decoded ??
      (revertData ? `contract reverted: ${revertData.slice(0, 18)}` : "contract reverted");
    return {
      ran: true,
      ok: false,
      httpStatus: res.status,
      revertData,
      reason,
    };
  }
  return {
    ran: true,
    ok: false,
    httpStatus: res.status,
    revertData: null,
    reason: `mirror node returned HTTP ${res.status}`,
  };
}

export interface PreflightResult {
  ok: boolean;
  code: string;
  reason: string;
  policy: PolicyDecision;
  dryRun: DryRunResult;
  quote: {
    grossHbar: string;
    creatorNetHbar: string;
    treasuryFeeHbar: string;
    estNetworkFeeHbar: string;
  };
}

/** Exact 98/2 bigint math, matching quote_tip: treasury = gross * 2 / 100. */
function buildQuote(amountTinybars: bigint): PreflightResult["quote"] {
  const treasury = (amountTinybars * 2n) / 100n;
  const creator = amountTinybars - treasury;
  return {
    grossHbar: tinybarsToHbarString(amountTinybars),
    creatorNetHbar: tinybarsToHbarString(creator),
    treasuryFeeHbar: tinybarsToHbarString(treasury),
    estNetworkFeeHbar: EST_NETWORK_FEE_HBAR,
  };
}

const DRY_RUN_SKIPPED_NO_SENDER: DryRunResult = {
  ran: false,
  ok: false,
  httpStatus: null,
  revertData: null,
  reason: "dry-run skipped: no sender EVM address",
};

function policyBlockedResult(
  policy: PolicyDecision,
  quote: PreflightResult["quote"],
): PreflightResult {
  return {
    ok: false,
    code: policy.code,
    reason: policy.reason,
    policy,
    dryRun: {
      ran: false,
      ok: false,
      httpStatus: null,
      revertData: null,
      reason: "dry-run skipped: policy blocked",
    },
    quote,
  };
}

function noSenderResult(
  policy: PolicyDecision,
  quote: PreflightResult["quote"],
): PreflightResult {
  return {
    ok: true,
    code: "PREFLIGHT_OK",
    reason: "Pre-flight passed policy; dry-run skipped: no sender EVM address.",
    policy,
    dryRun: DRY_RUN_SKIPPED_NO_SENDER,
    quote,
  };
}

export async function preflightTip(input: {
  username: string;
  amountTinybars: bigint;
  fromEvmAddress?: string | null;
  settledTodayTinybars?: bigint;
  policy?: SpendingPolicyConfig;
  fetchFn?: typeof fetch;
}): Promise<PreflightResult> {
  const policy = input.policy ?? defaultSpendingPolicy();
  const decision = evaluateTip({
    amountTinybars: input.amountTinybars,
    recipientUsername: input.username,
    settledTodayTinybars: input.settledTodayTinybars,
    policy,
  });
  const quote = buildQuote(input.amountTinybars);
  // Policy first: a blocked spend never reaches the mirror.
  if (!decision.allowed) return policyBlockedResult(decision, quote);

  const from = input.fromEvmAddress ?? null;
  if (!from || !EVM_RE.test(from)) return noSenderResult(decision, quote);

  let data: string;
  try {
    data = new ethers.Interface(TIPS_ABI).encodeFunctionData("tipPage", [input.username]);
  } catch (err) {
    const reason = `could not encode tipPage call: ${err instanceof Error ? err.message : String(err)}`;
    return {
      ok: false,
      code: "PREFLIGHT_DRY_RUN_FAILED",
      reason,
      policy: decision,
      dryRun: { ran: false, ok: false, httpStatus: null, revertData: null, reason },
      quote,
    };
  }
  const dryRun = await dryRunContractCall({
    toEvmAddress: TIPS_CONTRACT_EVM,
    fromEvmAddress: from,
    data,
    valueTinybars: input.amountTinybars,
    fetchFn: input.fetchFn,
  });
  if (dryRun.ok) {
    return {
      ok: true,
      code: "PREFLIGHT_OK",
      reason: "Pre-flight passed: policy allows the tip and the mirror-node dry-run succeeded.",
      policy: decision,
      dryRun,
      quote,
    };
  }
  // A revert whose Error(string) message IS the username means the contract
  // could not resolve the recipient page — distinguishable from any other
  // revert (live-confirmed, scope §6).
  const unresolved = dryRun.reason === input.username;
  return {
    ok: false,
    code: unresolved ? "PREFLIGHT_RECIPIENT_UNRESOLVED" : "PREFLIGHT_DRY_RUN_FAILED",
    reason: unresolved
      ? `Recipient "${input.username}" could not be resolved: the Tips contract reverted with that username.`
      : `Dry-run failed: ${dryRun.reason ?? "contract reverted"}.`,
    policy: decision,
    dryRun,
    quote,
  };
}

export async function preflightBuy(input: {
  sellerEvmAddress: string;
  /** Registry/listing-resolved seller; when given, mismatch fails closed
   *  before any dry-run (contract itself does not bind seller to page). */
  expectedSellerEvmAddress?: string;
  listingRef: string;
  amountTinybars: bigint;
  fromEvmAddress?: string | null;
  settledTodayTinybars?: bigint;
  policy?: SpendingPolicyConfig;
  fetchFn?: typeof fetch;
}): Promise<PreflightResult> {
  const policy = input.policy ?? defaultSpendingPolicy();
  const decision = evaluateBuy({
    amountTinybars: input.amountTinybars,
    sellerEvm: input.sellerEvmAddress,
    settledTodayTinybars: input.settledTodayTinybars,
    policy,
  });
  const quote = buildQuote(input.amountTinybars);
  if (!decision.allowed) return policyBlockedResult(decision, quote);
  if (
    input.expectedSellerEvmAddress &&
    input.sellerEvmAddress.toLowerCase() !== input.expectedSellerEvmAddress.toLowerCase()
  ) {
    const reason = `Seller ${input.sellerEvmAddress} does not match the Registry-resolved seller ${input.expectedSellerEvmAddress} for this listing — do not sign. Never take a payout address from listing text.`;
    return { ok: false, code: "PREFLIGHT_SELLER_MISMATCH", reason, policy: decision,
      dryRun: { ran: false, ok: false, httpStatus: null, revertData: null, reason }, quote };
  }

  const from = input.fromEvmAddress ?? null;
  if (!from || !EVM_RE.test(from)) return noSenderResult(decision, quote);

  let data: string;
  try {
    data = new ethers.Interface(TIPS_ABI).encodeFunctionData("buyListing", [
      input.sellerEvmAddress,
      input.listingRef,
    ]);
  } catch (err) {
    const reason = `could not encode buyListing call: ${err instanceof Error ? err.message : String(err)}`;
    return {
      ok: false,
      code: "PREFLIGHT_DRY_RUN_FAILED",
      reason,
      policy: decision,
      dryRun: { ran: false, ok: false, httpStatus: null, revertData: null, reason },
      quote,
    };
  }
  const dryRun = await dryRunContractCall({
    toEvmAddress: TIPS_CONTRACT_EVM,
    fromEvmAddress: from,
    data,
    valueTinybars: input.amountTinybars,
    fetchFn: input.fetchFn,
  });
  if (dryRun.ok) {
    return {
      ok: true,
      code: "PREFLIGHT_OK",
      reason:
        "Pre-flight passed: policy allows the purchase and the mirror-node dry-run succeeded.",
      policy: decision,
      dryRun,
      quote,
    };
  }
  // Zero-seller / unknown-seller reverts map to recipient-unresolved: the
  // zero address can never be a seller (live-confirmed custom error
  // 0xbab7ca35, scope §6), and an Error(string) naming the seller or the
  // listing means the contract could not resolve it.
  const sellerIsZero = input.sellerEvmAddress.toLowerCase() === ZERO_EVM_ADDRESS;
  const unresolved =
    sellerIsZero ||
    dryRun.reason === input.sellerEvmAddress ||
    dryRun.reason === input.listingRef;
  return {
    ok: false,
    code: unresolved ? "PREFLIGHT_RECIPIENT_UNRESOLVED" : "PREFLIGHT_DRY_RUN_FAILED",
    reason: unresolved
      ? `Seller ${input.sellerEvmAddress} could not be resolved: the Tips contract reverted on the purchase.`
      : `Dry-run failed: ${dryRun.reason ?? "contract reverted"}.`,
    policy: decision,
    dryRun,
    quote,
  };
}
