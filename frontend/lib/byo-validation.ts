/**
 * Dec 15 2026 BYO settlement validation + distinct inference (January,
 * branch-only). Scoped ourselves after Lab token limit. No custody/escrow/
 * server key: we only verify a transfer the seller already settled.
 *
 * Trust rule: full trust ONLY from a direct RPC read matching token,
 * payee and atomic amount with enough confirmations. An indexer answer is
 * provisional (labelled, zero trust until RPC cross-check); a self-asserted
 * ref is zero trust. Unknown chain/token is invalid, never guessed.
 */
export const BYO_RAILS: Record<number, { name: string; token: string; symbol: string; decimals: number }> = {
  // Native USDC on Base (Circle) — same address the self-fund tool uses.
  8453: { name: "base", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6 },
};

export interface SettlementRef { chainId: number; txHash: string; logIndex: number; replayKey: string }
const REF = /^evm:(\d+):(0x[0-9a-fA-F]{64}):(\d+)$/;

/** Canonical settlementRef: evm:<chainId>:0x<64hex>:<logIndex>. */
export function parseSettlementRef(ref: string | null | undefined): SettlementRef | null {
  if (!ref) return null;
  const m = REF.exec(ref.trim());
  if (!m) return null;
  const chainId = Number(m[1]), logIndex = Number(m[3]);
  if (!BYO_RAILS[chainId] || !Number.isSafeInteger(logIndex)) return null;
  const txHash = m[2].toLowerCase();
  return { chainId, txHash, logIndex, replayKey: `${chainId}:${txHash}:${logIndex}` };
}

export interface ObservedTransfer {
  chainId: number; token: string; from: string; to: string;
  amountAtomic: string; success: boolean; confirmations: number;
  source: "rpc" | "indexer" | "self-asserted";
}
export type ByoValidation =
  | { status: "verified"; trustWeight: "full"; reason: null; replayKey: string }
  | { status: "provisional" | "invalid" | "unverified"; trustWeight: "none"; reason: string; replayKey: string | null };

export function validateByoSettlement(input: {
  settlementRef: string | null | undefined;
  expectedPayee: string; expectedAmountAtomic: string;
  observed: ObservedTransfer | null;
  usedReplayKeys?: ReadonlySet<string>;
  minConfirmations?: number;
}): ByoValidation {
  const parsed = parseSettlementRef(input.settlementRef);
  if (!parsed) return { status: "invalid", trustWeight: "none", reason: "INPUT_SETTLEMENT_REF_INVALID", replayKey: null };
  const bad = (reason: string): ByoValidation =>
    ({ status: "invalid", trustWeight: "none", reason, replayKey: parsed.replayKey });
  if (input.usedReplayKeys?.has(parsed.replayKey)) return bad("settlement already used (replay)");
  const o = input.observed;
  if (!o) return { status: "unverified", trustWeight: "none", reason: "no on-chain read yet", replayKey: parsed.replayKey };
  const rail = BYO_RAILS[parsed.chainId];
  let expected: bigint, amount: bigint;
  try { expected = BigInt(input.expectedAmountAtomic); amount = BigInt(o.amountAtomic); }
  catch { return bad("amounts must be integer atomic strings"); }
  const checks: [boolean, string][] = [
    [o.chainId === parsed.chainId, "chain mismatch"],
    [o.token.toLowerCase() === rail.token.toLowerCase(), `token is not ${rail.symbol} on ${rail.name}`],
    [o.to.toLowerCase() === input.expectedPayee.toLowerCase(), "payee mismatch"],
    [amount === expected && expected > 0n, "amount mismatch"],
    [o.success, "transfer failed on-chain"],
    [o.confirmations >= (input.minConfirmations ?? 12), "not enough confirmations"],
  ];
  const failed = checks.find(([ok]) => !ok);
  if (failed) return bad(failed[1]);
  if (o.source === "indexer")
    return { status: "provisional", trustWeight: "none", reason: "indexer-only: cross-check via RPC before trust", replayKey: parsed.replayKey };
  if (o.source === "self-asserted")
    return { status: "unverified", trustWeight: "none", reason: "self-asserted: no independent read", replayKey: parsed.replayKey };
  return { status: "verified", trustWeight: "full", reason: null, replayKey: parsed.replayKey };
}

/**
 * Distinct inference: settled + zero repeat ALONE never proves distinct —
 * house/canary/unattributed rows and whether repeat was measured over the
 * same set are unknown. Distinct derives only from participant refs, or an
 * explicit same-set attestation with exclusions counted.
 */
export function distinctInference(input: {
  settled: number; repeatPayers: number | null;
  participantRefs?: readonly string[] | null;
  sameSetAttested?: boolean; excludedHouseCanary?: number | null;
}): { distinctPayers: number | null; bounds: [number, number]; basis: string } {
  const settled = Math.max(0, Math.floor(input.settled));
  if (input.participantRefs && input.participantRefs.length > 0) {
    const distinct = new Set(input.participantRefs).size;
    return { distinctPayers: distinct, bounds: [distinct, distinct], basis: "participant refs" };
  }
  if (input.sameSetAttested && input.repeatPayers === 0 && input.excludedHouseCanary != null) {
    const distinct = Math.max(0, settled - input.excludedHouseCanary);
    return { distinctPayers: distinct, bounds: [distinct, distinct],
      basis: "same-set attested, zero repeat, house/canary excluded" };
  }
  return { distinctPayers: null, bounds: [settled > 0 ? 1 : 0, settled],
    basis: "settled count alone never proves distinct; participant refs required" };
}
