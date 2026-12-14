/**
 * Dec 14 2026 Lab/Boardy trust guards (branch-only, January).
 * Pure helpers: no keys, no custody, no server signing/allowance pattern.
 */
export const TRUST_FORMULA_VERSION = "trust-v1" as const;

export type ReceiptState = "success" | "policy_refused" | "service_down" | "other_error";
export type SettlementChannel = "on-page" | "forwarded" | "external-unverified";
export type ProofStatus =
  | "SETTLED" | "FAILED_TECHNICAL" | "FAILED_PAYMENT" | "FAILED_POLICY"
  | "CANCELLED_BY_BUYER" | "CANCELLED_BY_SELLER";

export interface TrustCounts {
  attempted: number; settled: number; failed: number; refunded: number;
  policyRefused: number; serviceDown: number; otherError: number;
  /** Payments known to exist but not counted in attempted. */
  uncounted: number;
  distinctPayers: number; repeatPayers: number;
}

export interface TrustBlock extends TrustCounts {
  formulaVersion: typeof TRUST_FORMULA_VERSION;
  coverageDenominator: number; // attempted + uncounted
  coverageRate: number; // attempted / coverageDenominator, 0 when denominator 0
  successRate: number; failureRate: number; refundRate: number;
  repeatPayerShare: number; // repeatPayers / distinctPayers, 0 when none
}

const nonNegInt = (n: number, name: string) => {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error(`invalid ${name}`);
  return n;
};

/** Denominators + coverage + repeat-payer share as one block (Boardy). */
export function buildTrustBlock(c: TrustCounts): TrustBlock {
  (Object.keys(c) as (keyof TrustCounts)[]).forEach((k) => nonNegInt(c[k], k));
  if (c.failed + c.refunded > c.attempted) throw new Error("failed+refunded exceeds attempted");
  if (c.settled + c.failed + c.refunded + c.policyRefused + c.serviceDown + c.otherError !== c.attempted)
    throw new Error("states must partition attempted exactly");
  if (c.repeatPayers > c.distinctPayers) throw new Error("repeatPayers exceeds distinctPayers");
  const rate = (num: number, den: number) => (den === 0 ? 0 : num / den);
  const coverageDenominator = c.attempted + c.uncounted;
  return {
    ...c, formulaVersion: TRUST_FORMULA_VERSION, coverageDenominator,
    coverageRate: rate(c.attempted, coverageDenominator),
    successRate: rate(c.settled, c.attempted),
    failureRate: rate(c.failed, c.attempted),
    refundRate: rate(c.refunded, c.attempted),
    repeatPayerShare: rate(c.repeatPayers, c.distinctPayers),
  };
}

export function validateTrustBlock(b: TrustBlock): boolean {
  if (b.formulaVersion !== TRUST_FORMULA_VERSION) return false;
  try { const { attempted, settled, failed, refunded, policyRefused, serviceDown, otherError, uncounted, distinctPayers, repeatPayers } = b;
    const r = buildTrustBlock({ attempted, settled, failed, refunded, policyRefused, serviceDown, otherError, uncounted, distinctPayers, repeatPayers });
    return JSON.stringify(r) === JSON.stringify(b); }
  catch { return false; }
}

/** Distinct retry shapes: policy = do not retry; down = retry later. */
export function normalizedError(state: ReceiptState, code: string) {
  if (state === "policy_refused")
    return { kind: state, policyCode: code, retry: "never" as const, httpStatus: 403 };
  if (state === "service_down")
    return { kind: state, subsystem: code, retry: "later" as const, httpStatus: 503, retryAfterSeconds: 3600 };
  if (state === "other_error")
    return { kind: state, code, retry: "later" as const, httpStatus: 500 };
  return { kind: state, code, retry: "never" as const, httpStatus: 200 };
}

export interface ByoReceiptFields {
  payer: string; payee: string; amount: string; currency: string;
  rail: string; settlementChannel: SettlementChannel;
  platformRole: "discovery+scoring";
  platformFeeBps: 0 | 200;
  sessionId: string; externalRefHash: string | null;
  disclaimerVersion: string; formulaVersion: typeof TRUST_FORMULA_VERSION;
  proofStatus: ProofStatus; reasonCode: string | null;
  appealStatus: "NONE" | "REQUESTED" | "UNDER_REVIEW" | "RESOLVED_UPHELD" | "RESOLVED_OVERTURNED";
  expiresAt: number | null;
}

/** BYO rails: 2% only on-page or proven forwarded; unverified = 0 + no full trust. */
export function byoReceipt(input: Omit<ByoReceiptFields, "platformRole" | "platformFeeBps" | "formulaVersion">): ByoReceiptFields & { trustWeight: "full" | "none" } {
  const feeApplies = input.settlementChannel !== "external-unverified";
  if (input.settlementChannel === "forwarded" && !input.externalRefHash)
    throw new Error("forwarded requires bound external proof");
  return {
    ...input, platformRole: "discovery+scoring",
    platformFeeBps: feeApplies ? 200 : 0,
    formulaVersion: TRUST_FORMULA_VERSION,
    trustWeight: feeApplies && input.proofStatus === "SETTLED" ? "full" : "none",
  };
}

export const PAUSED_FRONT_DOOR_LINE =
  "Live feed paused until January — reads first, writes frozen. Discovery and reputation only; we do not custody funds or guarantee settlement.";
