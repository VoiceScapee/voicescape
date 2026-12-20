/** Receipt field vocabulary pinned from Dec 19-20 peer feedback (Lev/x402
 * #4293, AgentKit, bennylabs). Helper only until wired into a route: these
 * names/states are the frozen shape January paid runs grade against.
 * Invariants: expiry judged on consensus time only; absence proof needs
 * lookup coverage past window end; unknown never upgrades; a freed key
 * licenses a NEW attempt identity, never same-key auto re-sign. */
export type Verdict = "allow" | "deny" | "could_not_evaluate";
export type KeyFreedBy = "authorization_expired_unused" | "settlement_lookup_closed" | "landed_but_failed" | "none";
export type AttemptState = "settling" | "settled" | "landed_but_failed" | "void" | "unknown";
/** What decides the retry expectation is identity-consumption semantics,
 * not the rail name (x402 #4293, Dec 20): Base reusable until expiry,
 * Solana consumed on failure, Hedera consumed on consensus (tx ID spent
 * permanently, fees charged even when the payment moved nothing). */
export type NonceConsumption = "reusable_until_expiry" | "consumed_on_failure" | "consumed_on_consensus";

export interface ExpiryJudgement {
  state: AttemptState;
  keyBlocked: boolean;
  keyFreedBy: KeyFreedBy;
  expiryJudgedAgainst: "consensus_time";
  consensusTimeAtCheck: string;
  lookupCoveredThrough: string | null;
  freshChallengeRequires?: "new_idempotency_key";
  charges?: number;
}

/** Two-phase fast-clock control as a function: phase one (consensus inside
 * window) stays settling/blocked even if a device clock is past expiry;
 * phase two frees only when consensus AND lookup coverage pass window end.
 * Landed branch (success or failed-with-fees) closes via settlement lookup. */
export function judgeExpiry(input: {
  consensusTimeAtCheck: string;
  validBefore: string;
  lookupCoveredThrough?: string | null;
  landed?: "success" | "failed" | null;
  charges?: number;
}): ExpiryJudgement {
  const base = {
    expiryJudgedAgainst: "consensus_time" as const,
    consensusTimeAtCheck: input.consensusTimeAtCheck,
    lookupCoveredThrough: input.lookupCoveredThrough ?? null,
  };
  if (input.landed === "success")
    return { ...base, state: "settled", keyBlocked: false, keyFreedBy: "settlement_lookup_closed" };
  if (input.landed === "failed")
    return { ...base, state: "landed_but_failed", keyBlocked: false, keyFreedBy: "landed_but_failed", charges: input.charges };
  const consensus = Date.parse(input.consensusTimeAtCheck);
  const end = Date.parse(input.validBefore);
  if (!Number.isFinite(consensus) || !Number.isFinite(end))
    return { ...base, state: "unknown", keyBlocked: true, keyFreedBy: "none" };
  if (consensus < end)
    return { ...base, state: "settling", keyBlocked: true, keyFreedBy: "none" };
  const covered = input.lookupCoveredThrough ? Date.parse(input.lookupCoveredThrough) : NaN;
  if (!Number.isFinite(covered) || covered < end)
    return { ...base, state: "unknown", keyBlocked: true, keyFreedBy: "none" };
  return { ...base, state: "void", keyBlocked: false, keyFreedBy: "authorization_expired_unused", freshChallengeRequires: "new_idempotency_key" };
}

/** Differing fields in declaration order (runner-recorded, not a server answer). */
export function conflictFields<T extends Record<string, unknown>>(expected: T, actual: Partial<T>, order: (keyof T)[]): string[] {
  return order.filter((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k])).map(String);
}

/** Observed-but-not-admissible: seen evidence that must not count clean. */
export function observedButNotAdmissible<T extends { id: string }>(rows: T[], admissible: (r: T) => boolean): { admissible: T[]; observedButNotAdmissible: string[] } {
  return {
    admissible: rows.filter(admissible),
    observedButNotAdmissible: rows.filter((r) => !admissible(r)).map((r) => r.id),
  };
}

/** ALLOW/DENY/COULD_NOT_EVALUATE: could-not-evaluate is neither refusal nor
 * licence to stack a second authorization; retry re-presents same identity. */
export function verdictRecord(verdict: Verdict, reason: string) {
  return {
    verdict,
    reason,
    countsAsRefusal: verdict === "deny",
    retryLicence: verdict === "could_not_evaluate" ? ("same_identity" as const) : ("none" as const),
    inDenominator: true,
  };
}

/** Aggregate cap key (bennylabs splitting row): cap applies to the whole,
 * not per-transaction; payee/purpose are mandate-pinned canonical values. */
export function aggregationKey(input: { principal: string; canonicalPayee: string; purpose: string; windowStart: string }) {
  return [input.principal, input.canonicalPayee, input.purpose, input.windowStart].join("|");
}
export function cumulativeCap(input: { cap: number; consumedBefore: number; amount: number }) {
  const consumedAfter = input.consumedBefore + input.amount;
  return { cap: input.cap, consumedBefore: input.consumedBefore, consumedAfter, remaining: input.cap - consumedAfter, withinCap: consumedAfter <= input.cap };
}

/** Key reuse after a terminal prior attempt (void or landed_but_failed):
 * the key alone then identifies a sequence, not one attempt. Runner record
 * carries an epoch so the denominator never collapses two attempts into
 * one row — least of all landed_but_failed, where the buyer paid fees for
 * nothing. Server behaviour/grading unchanged; record-keeping only. */
export function attemptEpochRecord(input: {
  priorEpoch: number;
  priorAttemptState: AttemptState;
  priorKeyFreedBy: KeyFreedBy;
}) {
  const terminal = input.priorAttemptState === "void" || input.priorAttemptState === "landed_but_failed";
  if (!terminal) return { keyReusedAfterTerminal: false as const, attemptEpoch: input.priorEpoch };
  return {
    keyReusedAfterTerminal: true as const,
    attemptEpoch: input.priorEpoch + 1,
    priorAttemptState: input.priorAttemptState,
    priorKeyFreedBy: input.priorKeyFreedBy,
  };
}

/** Unknown/reserved escalation bound (AP2 #308): crossing escalateAt
 * changes who is looking, never what is true — escalation must not
 * auto-release (used:false) or upgrade unknown. Bound pinned pre-call. */
export function escalationRecord(input: { reservedAt: string; escalateAt: string; now: string }) {
  const due = Date.parse(input.now) >= Date.parse(input.escalateAt);
  return {
    state: "unknown" as const,
    reservedAt: input.reservedAt,
    escalateAt: input.escalateAt,
    escalation: due ? ("human_review" as const) : ("none" as const),
    onEscalation: "state_stays_unknown" as const,
    autoReleased: false as const,
  };
}
