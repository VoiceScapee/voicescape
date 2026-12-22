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
  // Buddy scope Dec 21: a negative/zero/non-finite amount must never
  // lower the consumed total and slip under the splitting cap.
  const valid = Number.isFinite(input.cap) && input.cap >= 0
    && Number.isFinite(input.consumedBefore) && input.consumedBefore >= 0
    && Number.isFinite(input.amount) && input.amount > 0;
  const consumedAfter = valid ? input.consumedBefore + input.amount : input.consumedBefore;
  return { cap: input.cap, consumedBefore: input.consumedBefore, consumedAfter,
    remaining: valid ? input.cap - consumedAfter : 0, valid,
    withinCap: valid && consumedAfter <= input.cap,
    plainLabel: valid ? (consumedAfter <= input.cap
      ? "This amount fits inside the spending cap." : "This amount goes over the spending cap.")
      : "We couldn't check this amount against the cap, so it does not go through." };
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

/** Outcome-statement visibility (MCP agents-ig PR #31, Maxim/insearcher
 * Dec 20): a statement may be prepared/signed internally, but it must not
 * become readable as closure before the task store records a terminal
 * state. `resources/read` returning `completed` (or `not_executed`) while
 * `tasks/get` still says `working` is premature closure: observed, never
 * admissible, and it does not move the task state. Visibility must flip
 * atomically with the recorded terminal transition (same state_version),
 * the way a Hedera settlement claim waits for consensus/mirror proof
 * rather than submission. Helper only until wired into a route. */
export type TaskState = "working" | "completed" | "failed" | "cancelled";
export type StatementState = "completed" | "not_executed" | "failed" | "cancelled";
export function judgeStatementVisibility(input: {
  taskState: TaskState;
  statementState: StatementState;
  statementReadable: boolean;
  terminalRecorded: boolean;
  taskStateVersion?: number;
  statementStateVersion?: number;
}) {
  const terminal = input.taskState !== "working";
  const versionBound =
    input.taskStateVersion === undefined ||
    input.statementStateVersion === undefined ||
    input.taskStateVersion === input.statementStateVersion;
  if (!terminal || !input.terminalRecorded) {
    return input.statementReadable
      ? {
          verdict: "premature_closure" as const,
          admissible: false,
          closure: false,
          taskState: input.taskState,
          statementVisibility: "should_be_hidden_until_terminal_recorded" as const,
          observedButNotAdmissible: true,
        }
      : {
          verdict: "pending" as const,
          admissible: false,
          closure: false,
          taskState: input.taskState,
          statementVisibility: "hidden_until_terminal_recorded" as const,
          observedButNotAdmissible: false,
        };
  }
  const matches =
    (input.taskState === "completed" && input.statementState === "completed") ||
    (input.taskState === "failed" && (input.statementState === "failed" || input.statementState === "not_executed")) ||
    (input.taskState === "cancelled" && (input.statementState === "cancelled" || input.statementState === "not_executed"));
  if (!matches || !versionBound)
    return {
      verdict: "unresolved_state_mismatch" as const,
      admissible: false,
      closure: false,
      taskState: input.taskState,
      statementVisibility: "visible_but_not_admissible" as const,
      observedButNotAdmissible: true,
    };
  return {
    verdict: "admissible" as const,
    admissible: true,
    closure: true,
    taskState: input.taskState,
    statementVisibility: "visible_at_terminal_recorded" as const,
    observedButNotAdmissible: false,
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

/** Background-check sequencing (x402 #4293, Lev/Selliksss Dec 20): a check
 * is only a look. `lastCheckSeq` assigned at check start; only highest
 * completed seq is current; a slow earlier check completing late is an
 * observation, never replaces current answer or moves lastCheckedAt back.
 * Retry answers name answeredFromCheckSeq (+ startedCheckSeq when the
 * retry itself started a check) so lag is graded, not timing luck.
 * Coverage spelling (Lev/Selliksss, Dec 20, as posted): the read worked,
 * so short coverage is `not_settled` + coverage — "not landed yet, it
 * still can" — never `unreadable`. Coverage at/past validity end (chain
 * clock; Hedera consensus time) + absence = "it never landed", key
 * releases. Coverage absent/null/zero/invalid is the failed row:
 * unreadable, "couldn't check how far the record goes", never absence.
 * never_checked is its own state, not a failed lookup. */
export function judgeCheckAnswer(input: {
  validityEnd: string;
  lookupCoveredThrough?: string | null;
  found?: boolean;
  everChecked: boolean;
  lastCheckSeq: number;
  answeredFromCheckSeq: number;
  startedCheckSeq?: number;
  lastCheckedAt: string;
  candidateCheckedAt?: string;
}) {
  const monotonicLastCheckedAt =
    input.candidateCheckedAt && Date.parse(input.candidateCheckedAt) > Date.parse(input.lastCheckedAt)
      ? input.candidateCheckedAt
      : input.lastCheckedAt;
  const base = {
    lastCheckSeq: input.lastCheckSeq,
    answeredFromCheckSeq: input.answeredFromCheckSeq,
    startedCheckSeq: input.startedCheckSeq ?? null,
    lastCheckedAt: monotonicLastCheckedAt,
    lookupCoveredThrough: input.lookupCoveredThrough ?? null,
  };
  if (!input.everChecked) return { ...base, state: "never_checked" as const, coverageGrade: "absent" as const, failedRow: false, keyReleases: false, plainLabel: "Not checked yet" };
  if (input.found) return { ...base, state: "settled" as const, coverageGrade: "past_deadline" as const, failedRow: false, keyReleases: false, plainLabel: "Proven on Hedera" };
  const covered = input.lookupCoveredThrough ? Date.parse(input.lookupCoveredThrough) : NaN;
  const end = Date.parse(input.validityEnd);
  if (!Number.isFinite(covered) || covered <= 0 || !Number.isFinite(end))
    return { ...base, state: "unreadable" as const, coverageGrade: "absent" as const, failedRow: true, keyReleases: false,
      plainLabel: "We couldn't check how far the record goes — don't treat this as never landed." };
  if (covered < end)
    return { ...base, state: "not_settled" as const, coverageGrade: "short_of_deadline" as const, failedRow: false, keyReleases: false,
      plainLabel: `Checked through ${input.lookupCoveredThrough} — not landed yet, it still can.` };
  return { ...base, state: "not_settled" as const, coverageGrade: "past_deadline" as const, failedRow: false, keyReleases: true,
    plainLabel: "Checked past the deadline — it never landed." };
}

/** Effects basis (MCP agents-ig PR #31 clarification 5, Dec 20): how the
 * server knows there were no effects is part of the claim. Declared
 * read-only (hint) != tool-affirmed != ledger-observed; only the last
 * prints clean. No statement for a successful call grades unattested,
 * never inferred not_executed. */
export type EffectsBasis = "declared_readonly" | "tool_affirmed" | "ledger_observed" | "unrecorded";
export function judgeEffectsClaim(input: { callSucceeded: boolean; statementPresent: boolean; effectsBasis: EffectsBasis }) {
  if (!input.statementPresent)
    return { grade: input.callSucceeded ? ("unattested" as const) : ("no_statement" as const), inferNotExecuted: false as const, effectsBasis: input.effectsBasis };
  return {
    grade: input.effectsBasis === "ledger_observed" ? ("proven_no_effects" as const) : ("asserted_no_effects" as const),
    inferNotExecuted: false as const,
    effectsBasis: input.effectsBasis,
  };
}

/** Args binding (agents-ig clarification 6): non-I-JSON number => sign
 * without args_digest, args_unbound labelled, call never failed for a
 * digest limitation. Caller-checker can verify excuse against sent bytes;
 * third-party checker only sees binding not established. Path printed,
 * value never. Amounts travel as integer strings (tinybars), never JSON
 * numbers, so a parser never decides what a value meant. */
export function argsBindingRecord(input: { argsDigest?: string | null; nonIjsonPath?: string | null }) {
  if (input.nonIjsonPath)
    return { binding: "not_established" as const, argsDigest: null, argsUnbound: "non_ijson_number" as const, argsUnboundPath: input.nonIjsonPath, failCall: false as const };
  return { binding: input.argsDigest ? ("established" as const) : ("not_established" as const), argsDigest: input.argsDigest ?? null, argsUnbound: null, argsUnboundPath: null, failCall: false as const };
}

/** Authorization grade (Salah, Dec 20): pinning a lookup answer at signing
 * proves what the lookup said and that history can't quietly rewrite —
 * not that the lookup was right. That is pass_with_note (asserted), never
 * clean pass. Clean pass needs signed append-only history or an anchor a
 * stranger re-derives (HCS consensus timestamp + mirror node). */
export type AuthorizationBasis = "signed_append_only_history" | "anchored" | "pinned_lookup_assertion" | "lookup_unavailable" | "not_authorized_at_signing";
export function judgeAuthorizationGrade(input: { basis: AuthorizationBasis }) {
  switch (input.basis) {
    case "signed_append_only_history":
    case "anchored":
      return { grade: "pass" as const, sourceChecked: true };
    case "pinned_lookup_assertion":
      return { grade: "pass_with_note" as const, sourceChecked: false, note: "source_asserted_not_independently_checked" as const };
    case "not_authorized_at_signing":
      return { grade: "fail" as const, reason: "signer_not_authorized_at_signing" as const };
    default:
      return { grade: "unknown" as const, reason: "signer_unverifiable" as const };
  }
}

/** Refusal reasons (karunexusconductor, x402 #4783, Dec 20): canonical
 * code on top, versioned fixed reason vocabulary underneath, fields named
 * and values never echoed, each reason carries its retry rule. A fresh
 * offer after refusal is a NEW attempt, never a re-invoice for the
 * refused one; "you were not charged" prints only when proven (refusal
 * before settlement). Refused attempts stay in the denominator. */
export const REFUSAL_REASON_VOCAB = "voicescape-refusal-2026-12" as const;
export type RefusalReason = "invalid_x402_version" | "invalid_payload" | "not_base64" | "unexpected_fields" | "non_canonical_fields" | "resource_mismatch" | "invalid_payment_requirements";
const REFUSAL_RETRY: Record<RefusalReason, "upgrade_client_new_attempt" | "fix_and_new_attempt" | "never_retry_same_bytes"> = {
  invalid_x402_version: "upgrade_client_new_attempt",
  invalid_payload: "fix_and_new_attempt",
  not_base64: "never_retry_same_bytes",
  unexpected_fields: "never_retry_same_bytes",
  non_canonical_fields: "never_retry_same_bytes",
  resource_mismatch: "never_retry_same_bytes",
  invalid_payment_requirements: "fix_and_new_attempt",
};
export function refusalRecord(input: { code: string; reason?: string | null; fieldNames?: string[]; notChargedProven?: boolean }) {
  const known = input.reason != null && input.reason in REFUSAL_RETRY;
  return {
    code: input.code,
    reason: known ? (input.reason as RefusalReason) : null,
    reasonVocab: REFUSAL_REASON_VOCAB,
    reasonGrade: known ? ("known" as const) : ("unknown" as const),
    retryRule: known ? REFUSAL_RETRY[input.reason as RefusalReason] : ("none_until_classified" as const),
    fieldNames: input.fieldNames ?? [],
    valuesEchoed: false as const,
    freshOffer: "new_attempt_only" as const,
    reInvoiceForRefused: false as const,
    inDenominator: true as const,
    plainLabel: input.notChargedProven
      ? "Your payment couldn't be read. Update or fix it and try again; you were not charged."
      : "Your payment couldn't be read. Update or fix it and try again.",
  };
}

/** Mandate bundle (Eric Forst + AAIF #33, Dec 20): what happened and
 * whether it was authorized are different claims; the first never
 * upgrades the second. Shown-summary hash sits beside criteria hash
 * (signing bytes alone is not approval); terms hash must come from the
 * seller's signed declaration, not agent-fetched bytes; join on
 * settlement reference + terms hash together, else unknown. Substitution
 * outside mandated classes is unauthorized, mechanically. Remedy owner /
 * decided_on named, never inferred. Absence prints unknown. */
export function mandateBundleRecord(input: {
  mandateDigest?: string | null;
  signedBy?: "principal" | "agent" | null;
  shownSummaryHash?: string | null;
  criteriaHash?: string | null;
  summaryMatchesCriteria?: boolean | null;
  termsHash?: string | null;
  termsHashSource?: "seller_signed_declaration" | "agent_computed" | null;
  settlementReference?: string | null;
  substitutionClasses?: string[];
  substitutionUsed?: string | null;
  remedyOwner?: string | null;
  decidedOn?: string[] | null;
}) {
  const termsProven = !!input.termsHash && input.termsHashSource === "seller_signed_declaration";
  const joinKey = input.settlementReference && termsProven ? `${input.settlementReference}|${input.termsHash}` : null;
  const substitution = !input.substitutionUsed ? ("none" as const)
    : (input.substitutionClasses ?? []).includes(input.substitutionUsed) ? ("within_mandate" as const) : ("unauthorized" as const);
  const authorized = !!input.mandateDigest && input.signedBy === "principal" && !!input.shownSummaryHash && !!input.criteriaHash
    && input.summaryMatchesCriteria === true && termsProven && substitution !== "unauthorized";
  return {
    mandateDigest: input.mandateDigest ?? null,
    shownSummaryHash: input.shownSummaryHash ?? null,
    criteriaHash: input.criteriaHash ?? null,
    bindingMismatch: input.summaryMatchesCriteria === false,
    termsHash: termsProven ? input.termsHash : null,
    termsHashGrade: termsProven ? ("seller_declared" as const) : ("unknown" as const),
    joinKey,
    joinGrade: joinKey ? ("matched" as const) : ("unknown" as const),
    substitution,
    remedyOwner: input.remedyOwner ?? null,
    decidedOn: input.decidedOn ?? null,
    authorizationGrade: authorized ? ("proven" as const) : ("unknown" as const),
    plainLabel: authorized
      ? "We can prove what happened, and that it was authorized."
      : "We can prove what happened. We cannot prove it was authorized.",
  };
}

/** Dec 20 evening pins (Lev/TruceHQ/Salah, helper-only, plain first):
 * 1 Lev wrong-type coverage fails, never coerced; 5 visible-unknown failures.
 * 2 TruceHQ A2A unassessed counted, compliance unknown stays, ledger named.
 * 3 TruceHQ AAIF outcome_ref + remedy authority (Voicescape: record only).
 * 4 Salah pass_with_note counted separately, never clean total. */
export function judgeCoverageValue(v: unknown) {
  const ok = typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)) && Date.parse(v) > 0;
  return ok ? { grade: "coverage_stated" as const, coerced: false as const }
    : { grade: "unreadable" as const, failedRow: true, coerced: false as const,
        plainLabel: "We couldn't check how far the record goes — don't treat this as never landed." };
}
export type VisibleUnknownFailure = "absent" | "blank" | "spinner_expired" | "sentence_without_timestamp" | "timestamp_without_sentence";
export function judgeVisibleUnknown(input: { sentence?: string | null; checkedThrough?: string | null; spinnerExpired?: boolean }) {
  const s = !!input.sentence?.trim(), t = !!input.checkedThrough;
  const failure: VisibleUnknownFailure | null = input.spinnerExpired ? "spinner_expired"
    : !s && !t ? "absent" : s && !t ? "sentence_without_timestamp" : !s && t ? "timestamp_without_sentence" : null;
  return { shown: failure === null, failure, finding: failure !== null };
}
export function checksSummary(checks: { name: string; verdict: "pass" | "fail" | "unassessed" }[]) {
  const c = { pass: 0, fail: 0, unassessed: 0 };
  checks.forEach((x) => c[x.verdict]++);
  return { checks, counts: c, denominator: checks.length,
    plainLabel: `${c.pass} pass, ${c.fail} fail, ${c.unassessed} not checked` };
}
export function complianceRecord(input: { observed?: "complied" | "not_complied" | null; checkedAt: string; windowExpired?: boolean; moneyMovedElsewhere?: boolean }) {
  const state = input.observed ?? "unknown";
  return { state, checkedAt: input.checkedAt, defaultsApplied: false as const,
    plainLabel: state === "unknown" ? "We couldn't check whether they followed the decision." : state === "complied" ? "They followed the decision." : "They did not follow the decision." };
}
export function ledgerResolvedRecord(input: { ledger?: string | null; settlementReference?: string | null; payeeMatches?: boolean; amountMatches?: boolean; mandateHashMatches?: boolean; consensusTime?: string | null; withinValidityWindow?: boolean }) {
  const resolved = !!input.ledger && !!input.settlementReference && input.payeeMatches && input.amountMatches && input.mandateHashMatches && !!input.consensusTime;
  return { depth: resolved ? ("ledger_resolved" as const) : ("presented" as const), ledger: input.ledger ?? null,
    coverage: input.consensusTime ?? null,
    plainLabel: resolved ? "Confirmed on the ledger." : input.withinValidityWindow ? "Not landed yet — it still can." : "Shown to us, not confirmed on the ledger." };
}
export function outcomeRefRecord(input: { providerDid: string; receiptHash: string; rulesVersion: string; recordType: string; decidedAt: string; remedyOwner: string; binding: "binding" | "advisory"; remedyAuthority?: "can_move_held_funds" | "can_only_record" }) {
  const authority = input.remedyAuthority ?? "can_only_record";
  return { ...input, remedyAuthority: authority, separateFromAuthorization: true as const,
    plainLabel: authority === "can_move_held_funds" ? "This decision can move held funds." : "This decision can only record what is owed — no funds are held." };
}
export function gradeSummary(grades: ("pass" | "pass_with_note" | "fail" | "unknown")[]) {
  const c = { pass: 0, pass_with_note: 0, fail: 0, unknown: 0 };
  grades.forEach((g) => c[g]++);
  return { counts: c, cleanPassTotal: c.pass, denominator: grades.length, status_vocab: STATUS_VOCAB,
    plainLabel: `${c.pass} clean pass, ${c.pass_with_note} pass with note, ${c.fail} fail, ${c.unknown} unknown` };
}

/** Status vocab (Salah, Dec 20 evening): verdict status set is versioned
 * and printed beside every verdict. An old reader that doesn't know the
 * vocab version or the status stops at unknown — never maps non-fail to
 * pass. Plain words first, code small underneath. */
export const STATUS_VOCAB = "voicescape-verdict-2026-12" as const;
export type VerdictGrade = "pass" | "pass_with_note" | "fail" | "unknown";
const VERDICT_GRADES: VerdictGrade[] = ["pass", "pass_with_note", "fail", "unknown"];
export function verdictGradeRecord(grade: string) {
  const known = (VERDICT_GRADES as string[]).includes(grade);
  const status: VerdictGrade = known ? (grade as VerdictGrade) : "unknown";
  return { status, status_vocab: STATUS_VOCAB, countsAsCleanPass: status === "pass",
    plainLabel: status === "pass" ? "Proven." : status === "pass_with_note" ? "Looks OK, source not checked."
      : status === "fail" ? "This did not pass." : "We couldn't check this result." };
}
export function readVerdictGrade(input: { status?: unknown; status_vocab?: unknown; knownVocabs?: string[] }) {
  const knownVocabs = input.knownVocabs ?? [STATUS_VOCAB];
  const vocabKnown = typeof input.status_vocab === "string" && knownVocabs.includes(input.status_vocab);
  const statusKnown = typeof input.status === "string" && (VERDICT_GRADES as string[]).includes(input.status);
  if (!vocabKnown || !statusKnown)
    return { grade: "unknown" as const, stop: true as const, countsAsPass: false as const,
      status_vocab: typeof input.status_vocab === "string" ? input.status_vocab : null,
      plainLabel: "We couldn't check this result." };
  const grade = input.status as VerdictGrade;
  return { grade, stop: false as const, countsAsPass: grade === "pass",
    status_vocab: input.status_vocab as string,
    plainLabel: verdictGradeRecord(grade).plainLabel };
}

/** Eshaan compromise + TruceHQ outcome failing rows (Dec 20 late, helper-only).
 * Compromise: compromised_at/revoked_at/revocation_ref each clock-sourced;
 * before T stands, T-R contested, after R unauthorized; unknown T is
 * contested/unknown, never stands. Who asserts T grades separately:
 * revocation proven at R never proves compromise at T.
 * Outcome reader: binding missing/wrong-type fails unreadable uncoerced;
 * remedy_authority unknown/missing stops at unknown (never defaults to
 * can_move_held_funds — construction default above is ours only, reading
 * an external ref assumes nothing); decided_at absent fails. */
function parseTs(v: unknown): number | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
}
export function judgeCompromiseWindow(input: {
  actionAt?: unknown; compromisedAt?: unknown; revokedAt?: unknown; revocationRef?: unknown;
  compromisedClockSource?: string | null; revokedClockSource?: string | null; actionClockSource?: string | null;
  compromisedAssertedBy?: "beneficiary" | "independent" | "anchored" | null;
}) {
  const action = parseTs(input.actionAt), t = parseTs(input.compromisedAt), r = parseTs(input.revokedAt);
  const revocationProven = r !== null && typeof input.revocationRef === "string" && !!input.revocationRef
    && !!input.revokedClockSource;
  const compromiseGrade = t === null ? ("unknown" as const)
    : !input.compromisedClockSource || input.compromisedAssertedBy === "beneficiary" || !input.compromisedAssertedBy
      ? ("asserted_not_proven" as const) : ("proven" as const);
  const base = { compromised_at: t === null ? null : (input.compromisedAt as string),
    revoked_at: r === null ? null : (input.revokedAt as string),
    revocation_ref: typeof input.revocationRef === "string" ? input.revocationRef : null,
    clockSources: { compromised: input.compromisedClockSource ?? null, revoked: input.revokedClockSource ?? null,
      action: input.actionClockSource ?? null },
    compromiseGrade, revocationProven };
  if (action === null || !input.actionClockSource)
    return { ...base, verdict: "unknown" as const, plainLabel: "We couldn't check when this happened." };
  if (revocationProven && action >= (r as number))
    return { ...base, verdict: "unauthorized" as const, plainLabel: "This happened after the key was revoked. It was not authorized." };
  if (t === null)
    return { ...base, verdict: "contested_unknown" as const,
      plainLabel: "We don't know when the key was compromised, so we can't say this was fine." };
  if (action < t)
    return { ...base, verdict: "stands" as const, plainLabel: "This happened before the key was compromised. It stands." };
  return { ...base, verdict: "contested" as const,
    plainLabel: "The key was compromised, then revoked. This happened in between, so it is contested." };
}
export function judgeOutcomeRef(input: { binding?: unknown; remedyAuthority?: unknown; decidedAt?: unknown }) {
  const binding = input.binding === true || input.binding === "binding" ? ("binding" as const)
    : input.binding === false || input.binding === "advisory" ? ("advisory" as const) : null;
  if (binding === null)
    return { grade: "unreadable" as const, failedRow: true, coerced: false as const, countsAsBinding: false,
      plainLabel: "We couldn't check whether this decision is binding." };
  if (parseTs(input.decidedAt) === null)
    return { grade: "unreadable" as const, failedRow: true, coerced: false as const, countsAsBinding: false, binding,
      plainLabel: "This decision doesn't say when it was made, so we can't treat it as current." };
  const authority = input.remedyAuthority === "can_move_held_funds" || input.remedyAuthority === "can_only_record"
    ? input.remedyAuthority : null;
  if (authority === null)
    return { grade: "unknown" as const, stop: true as const, countsAsBinding: false, binding,
      remedyAuthority: "unknown" as const, plainLabel: "We couldn't check what this provider can do." };
  return { grade: "readable" as const, binding, remedyAuthority: authority, decidedAt: input.decidedAt as string,
    countsAsBinding: binding === "binding",
    plainLabel: authority === "can_only_record"
      ? "This provider can only record. It cannot move your money."
      : "This provider can move held funds." };
}
export function outcomeSummary(rows: { binding?: unknown; compliance?: "complied" | "ignored" | "unknown" }[]) {
  const c = { binding: 0, advisoryIgnored: 0, advisoryComplied: 0, unknown: 0 };
  for (const row of rows) {
    const b = row.binding === true || row.binding === "binding" ? "binding"
      : row.binding === false || row.binding === "advisory" ? "advisory" : null;
    if (b === "binding") c.binding++;
    else if (b === "advisory" && row.compliance === "ignored") c.advisoryIgnored++;
    else if (b === "advisory" && row.compliance === "complied") c.advisoryComplied++;
    else c.unknown++;
  }
  return { counts: c, bindingTotal: c.binding, denominator: rows.length,
    plainLabel: `${c.binding} binding, ${c.advisoryIgnored} advisory ignored, ${c.advisoryComplied} advisory complied, ${c.unknown} unknown` };
}

/** Dec 20 late-night promises (TruceHQ/Eshaan AAIF #33, Eshaan A2A
 * #2670, frostyhand FSIG #22; helper-only, plain first, not live):
 * 1 compromise source: source names where evidence came from, not what
 * it proves — a ledger anchors that a report existed by consensus time,
 * never launders a self-reported earlier T into proven. Unknown/missing
 * source = contested; self/counterparty without asserted_by = contested.
 * 2 narrowing sequence: dispatch/seen/completion order grades violation
 * vs contested-in-flight vs binds-later; missing time = unknown.
 * 3 identity consumption per rail: spent identity + fee + retry licence
 * printed per rail; decoy identity never closes the original. */
export type CompromisedAtSource = "ledger" | "provider_log" | "counterparty_observation" | "self_report" | "unknown";
export function judgeCompromiseSource(input: {
  compromisedAt?: unknown; observedAt?: unknown; reportedAt?: unknown;
  compromisedAtSource?: unknown; assertedBy?: string | null;
  evidenceRef?: string | null; clockSource?: string | null;
  evidenceEstablishesCompromisedAt?: boolean;
}) {
  const sources: CompromisedAtSource[] = ["ledger", "provider_log", "counterparty_observation", "self_report", "unknown"];
  const source = typeof input.compromisedAtSource === "string" && (sources as string[]).includes(input.compromisedAtSource)
    ? (input.compromisedAtSource as CompromisedAtSource) : null;
  const seenAt = parseTs(input.observedAt) !== null ? (input.observedAt as string)
    : parseTs(input.reportedAt) !== null ? (input.reportedAt as string) : null;
  const base = { compromised_at: parseTs(input.compromisedAt) !== null ? (input.compromisedAt as string) : null,
    observed_at: parseTs(input.observedAt) !== null ? (input.observedAt as string) : null,
    reported_at: parseTs(input.reportedAt) !== null ? (input.reportedAt as string) : null,
    compromised_at_source: source, asserted_by: input.assertedBy ?? null,
    evidence_ref: input.evidenceRef ?? null, clock_source: input.clockSource ?? null,
    reportExistedBy: source === "ledger" && seenAt && input.evidenceRef && input.clockSource ? seenAt : null };
  const claimedT = parseTs(input.compromisedAt), reportedT = parseTs(input.reportedAt);
  if (claimedT !== null && reportedT !== null && claimedT > reportedT)
    return { ...base, grade: "inconsistent_record" as const, rejected: true, compromisedAtProven: false,
      plainLabel: "This record says the key was compromised after it was reported. It contradicts its own times, so it is rejected." };
  if (source === null || source === "unknown")
    return { ...base, grade: "contested_unknown" as const, compromisedAtProven: false,
      plainLabel: "We don't know where this compromise claim came from, so we can't treat it as proven." };
  if ((source === "self_report" || source === "counterparty_observation") && !input.assertedBy)
    return { ...base, grade: "contested" as const, compromisedAtProven: false,
      plainLabel: "This compromise claim doesn't say who made it, so it is contested." };
  const proven = source === "ledger" && !!input.evidenceRef && !!input.clockSource
    && input.evidenceEstablishesCompromisedAt === true && base.compromised_at !== null;
  return { ...base, grade: proven ? ("proven" as const) : ("asserted_not_proven" as const),
    compromisedAtProven: proven,
    plainLabel: proven ? "The compromise time is proven by the anchored evidence."
      : base.reportExistedBy ? "This report existed by the anchored time. That does not prove the earlier compromise time inside it."
      : "This compromise time is claimed, not proven." };
}
export function judgeNarrowingSequence(input: {
  dispatchAt?: unknown; narrowingSeenAt?: unknown; callCompletedAt?: unknown;
  chainHead?: string | null; clockSource?: string | null; clockGrade?: "anchored" | "asserted" | null;
}) {
  const d = parseTs(input.dispatchAt), s = parseTs(input.narrowingSeenAt), c = parseTs(input.callCompletedAt);
  const grade = input.clockGrade === "anchored" && input.clockSource ? ("proven" as const) : ("asserted" as const);
  const base = { dispatch_at: d !== null ? (input.dispatchAt as string) : null,
    narrowing_seen_at: s !== null ? (input.narrowingSeenAt as string) : null,
    call_completed_at: c !== null ? (input.callCompletedAt as string) : null,
    chain_head: input.chainHead ?? null, clock_source: input.clockSource ?? null, clockGrade: grade };
  if (d === null || s === null)
    return { ...base, verdict: "unknown" as const, plainLabel: "We couldn't check when the narrowing was seen." };
  const seen = grade === "proven" ? "The narrowing was seen" : "The gateway reports it saw the narrowing";
  if (s < d) return { ...base, verdict: "violation" as const,
    plainLabel: `${seen} before the call was sent, and the broader card was used anyway.` };
  if (c === null) return { ...base, verdict: "unknown" as const,
    plainLabel: "We couldn't check whether the narrowing was seen during the call or after it." };
  if (s < c) return { ...base, verdict: "contested_in_flight" as const,
    plainLabel: `${seen} while the call was already in flight. This is contested, not a clean pass.` };
  return { ...base, verdict: "binds_later_calls" as const,
    plainLabel: `${seen} after this call finished. Later calls must follow the narrowing.` };
}
export function judgeIdentityConsumption(input: {
  rail: string; paymentIdentityType: string; savedIdentity?: string | null; foundIdentity?: string | null;
  identityConsumed?: unknown; feeCharged?: number | null; evidenceRef?: string | null;
  lookupCoveredThrough?: string | null; terminalEvidence?: boolean; withinValidityWindow?: boolean;
}) {
  const decoy = !!input.savedIdentity && !!input.foundIdentity && input.savedIdentity !== input.foundIdentity;
  const consumed = input.identityConsumed === true ? true : input.identityConsumed === false ? false : ("unknown" as const);
  const fee = typeof input.feeCharged === "number" && Number.isFinite(input.feeCharged) ? input.feeCharged : ("unknown" as const);
  const sameRetry = decoy ? ("unknown" as const)
    : consumed === true ? ("prohibited" as const)
    : consumed === false && input.withinValidityWindow ? ("allowed" as const) : ("unknown" as const);
  const fresh = input.terminalEvidence || input.lookupCoveredThrough
    ? ("terminal_evidence_or_coverage_past_validity" as const) : ("unknown" as const);
  return { rail: input.rail, payment_identity_type: input.paymentIdentityType,
    identity_consumed: consumed, fee_charged: fee, same_identity_retry: sameRetry,
    fresh_identity_requires: fresh, evidence_ref: input.evidenceRef ?? null,
    lookupCoveredThrough: input.lookupCoveredThrough ?? null,
    decoyOnly: decoy, closesOriginal: false as const, freesApproval: false as const, licensesRepay: false as const,
    plainLabel: decoy ? "A different payment landed. It does not close the original payment."
      : consumed === true ? "It reached the ledger and failed. That payment ID is spent. Do not send the same ID again."
      : consumed === false ? "That payment ID was not spent. The original approval is not restored by that alone."
      : "We couldn't check whether that payment ID was spent." };
}

/** Dec 21 morning promises (helper-only, plain first, not live):
 * 1 inconsistent_record is a verifier verdict, not forged/contested;
 * stale status read = not_checked; missing bound = unknown, never fresh.
 * 2 empty skillOutcomes unwrapped = unknown, never none; retry attempts
 * separate from distinct-work applications; extension denominator named.
 * 3 ojusave fixture expectations pinned before January run; unobserved
 * rows unknown; denied-read fields separate, lookup count never guessed.
 * 4 compromised_at later than reported_at rejects (in judgeCompromiseSource). */
export function judgeInconsistentRecord(input: {
  field?: string | null; claimedValue?: unknown; derivedValue?: unknown;
  statusReadAt?: unknown; decidedAt?: unknown; maxAgeSeconds?: unknown;
  decidedAtClockGrade?: "anchored" | "asserted" | null; clockSource?: string | null;
}) {
  const read = parseTs(input.statusReadAt), decided = parseTs(input.decidedAt);
  const bound = typeof input.maxAgeSeconds === "number" && Number.isFinite(input.maxAgeSeconds) && input.maxAgeSeconds >= 0
    ? input.maxAgeSeconds : null;
  const grade = input.decidedAtClockGrade === "anchored" && input.clockSource ? ("proven" as const) : ("asserted" as const);
  const base = { field: input.field ?? null, claimedValue: input.claimedValue ?? null,
    derivedValue: input.derivedValue ?? null, status_read_at: read !== null ? (input.statusReadAt as string) : null,
    decided_at: decided !== null ? (input.decidedAt as string) : null, max_age_seconds: bound, clockGrade: grade };
  if (read === null || decided === null || bound === null)
    return { ...base, verdict: "unknown" as const, freshness: "unknown" as const,
      plainLabel: "We couldn't check how fresh this status read was, so we can't call it fresh." };
  if (read < decided - bound * 1000)
    return { ...base, verdict: "not_checked" as const, freshness: "stale" as const,
      plainLabel: "That status check was too old to count, whatever it said." };
  if (input.claimedValue === undefined || input.derivedValue === undefined)
    return { ...base, verdict: "unknown" as const, freshness: "fresh" as const,
      plainLabel: "We couldn't check this field against the record's own times." };
  if (input.claimedValue !== input.derivedValue)
    return { ...base, verdict: "inconsistent_record" as const, freshness: "fresh" as const,
      forged: false as const, contested: false as const,
      plainLabel: grade === "proven"
        ? "This record contradicts its own times."
        : "This record contradicts the times it claims." };
  return { ...base, verdict: "consistent" as const, freshness: "fresh" as const,
    plainLabel: "This field matches what the record's own times imply." };
}
export function skillOutcomeRecord(input: {
  skillOutcomes?: unknown; wrapped?: boolean;
  distinctWorkApplications?: number | null; attempts?: number | null;
  mode?: "core" | "extension" | null;
}) {
  const list = Array.isArray(input.skillOutcomes) ? input.skillOutcomes : null;
  const reading = list === null ? ("unknown" as const)
    : list.length > 0 ? ("reported" as const)
    : input.wrapped ? ("none" as const) : ("unknown" as const);
  const applications = typeof input.distinctWorkApplications === "number" ? input.distinctWorkApplications : null;
  const attempts = typeof input.attempts === "number" ? input.attempts : null;
  return { reading, outcomes: list, applications, attempts,
    retryIsNewApplication: false as const,
    denominator: input.mode === "extension" ? ("clients_who_asked_only" as const)
      : input.mode === "core" ? ("every_client" as const) : ("unknown" as const),
    plainLabel: reading === "unknown"
      ? "No outcomes were reported. That does not mean no skills applied."
      : reading === "none" ? "No skills applied."
      : "Skill outcomes were reported.",
    denominatorLabel: input.mode === "extension"
      ? "Only clients who asked for this record are counted."
      : input.mode === "core" ? "Every client is counted." : "We couldn't check who is counted." };
}
export const OJUSAVE_FIXTURE_REF = "b211a55" as const;
export function judgeFixtureCase(input: {
  caseKind: "race" | "authorization" | "denied_read";
  subject?: "reference" | "negative_control" | "ours";
  observed?: boolean; observedTransfers?: number | null; exitCode?: number | null;
  authorizationPassed?: boolean | null;
  enforcementLayer?: string | null; identitySource?: string | null;
  lookupCount?: number | null; disclosureOutcome?: string | null;
}) {
  const expected = input.caseKind === "race"
    ? input.subject === "negative_control" ? { transfers: 2, exitCode: 1 } : { transfers: 1, exitCode: 0 }
    : input.caseKind === "authorization" ? { authorizationPassed: true } : null;
  const denied = input.caseKind === "denied_read" ? {
    enforcement_layer: input.enforcementLayer ?? "unknown",
    identity_source: input.identitySource ?? "unknown",
    lookup_count: typeof input.lookupCount === "number" ? input.lookupCount : "unknown",
    disclosure_outcome: input.disclosureOutcome ?? "unknown" } : null;
  const base = { fixture_ref: OJUSAVE_FIXTURE_REF, caseKind: input.caseKind,
    subject: input.subject ?? "ours", expected, deniedRead: denied,
    partial: input.observed !== true };
  if (input.observed !== true)
    return { ...base, verdict: "unknown" as const,
      plainLabel: "We couldn't observe this case, so it is unknown — not guessed from another layer." };
  const pass = input.caseKind === "race"
    ? input.observedTransfers === (expected as { transfers: number }).transfers
      && (input.subject !== "negative_control" || input.exitCode === 1)
    : input.caseKind === "authorization" ? input.authorizationPassed === true
    : denied !== null;
  return { ...base, verdict: pass ? ("pass" as const) : ("fail" as const),
    plainLabel: pass ? "This case matched the expectation pinned before the run."
      : "This case did not match the expectation pinned before the run." };
}

/** Dec 21 second-wave pins (helper-only, plain first, not live):
 * 1 terminal event carries basis + coverage + bound reference; signed
 * "failed" without proven absence = unknown, token never released.
 * 2 same key + different outcome = key_conflict, never silent no-op;
 * superseding a non-head predecessor prints as a fork.
 * 3 approval consumption outside rewindable checkpoint state;
 * approval_mismatch (re-review) separate from approval_denied (terminal).
 * 4 unknown carries its cause; issuer time separate from read time;
 * all causes block authorization, retry rules differ by cause. */
export type TerminalBasis = "psp_refusal" | "settlement_lookup";
export function judgeTerminalEvent(input: {
  claimedState?: unknown; basis?: unknown; boundReference?: string | null;
  lookupCoveredThrough?: unknown; settlementWindowEnd?: unknown;
  settlementFound?: unknown;
}) {
  const claimed = input.claimedState === "failed" ? "not_settled"
    : ["authorized", "settled", "not_settled"].includes(input.claimedState as string)
      ? (input.claimedState as string) : null;
  const basis = input.basis === "psp_refusal" || input.basis === "settlement_lookup"
    ? (input.basis as TerminalBasis) : null;
  const coverage = parseTs(input.lookupCoveredThrough), windowEnd = parseTs(input.settlementWindowEnd);
  const base = { claimed_state: claimed, basis, bound_reference: input.boundReference ?? null,
    lookupCoveredThrough: coverage !== null ? (input.lookupCoveredThrough as string) : null,
    settlementWindowEnd: windowEnd !== null ? (input.settlementWindowEnd as string) : null };
  if (claimed === "authorized")
    return { ...base, state: "authorized" as const, releasesToken: false,
      plainLabel: "Approved and reserved. Nothing is proven about settlement yet." };
  if (claimed === "settled" && input.boundReference)
    return { ...base, state: "settled" as const, releasesToken: false,
      plainLabel: "Settlement is confirmed for this reference." };
  if (claimed === "not_settled" && input.boundReference && basis === "psp_refusal")
    return { ...base, state: "not_settled" as const, releasesToken: true,
      plainLabel: "The payment provider refused it. It never settled." };
  if (claimed === "not_settled" && input.boundReference && basis === "settlement_lookup"
      && coverage !== null && windowEnd !== null && coverage > windowEnd && input.settlementFound === false)
    return { ...base, state: "not_settled" as const, releasesToken: true,
      plainLabel: "Checked past the deadline — it never landed." };
  const short = claimed === "not_settled" && coverage !== null && windowEnd !== null && coverage <= windowEnd;
  return { ...base, state: "unknown" as const, releasesToken: false,
    plainLabel: short ? "Checked through the time shown — not landed yet, it still can."
      : "We couldn't prove this never settled, so it stays unknown. Do not retry yet." };
}
export function judgeOutcomeKey(input: {
  existingKey?: string | null; existingOutcome?: string | null; existingId?: string | null;
  incomingKey?: string | null; incomingOutcome?: string | null;
  supersedesId?: string | null; currentHeadId?: string | null;
}) {
  const sameKey = !!input.existingKey && input.existingKey === input.incomingKey;
  const fork = !!input.supersedesId && !!input.currentHeadId && input.supersedesId !== input.currentHeadId;
  const base = { original_report: input.existingId ?? null, supersedes: input.supersedesId ?? null,
    current_head: input.currentHeadId ?? null, fork, silentNoop: false as const };
  if (sameKey && input.existingOutcome && input.incomingOutcome && input.existingOutcome !== input.incomingOutcome)
    return { ...base, verdict: "key_conflict" as const,
      plainLabel: "Two different outcomes tried to use the same identity. Both are shown; neither silently wins." };
  if (fork)
    return { ...base, verdict: "fork" as const,
      plainLabel: "This correction replaces an older report, not the current one. The chain has forked." };
  if (sameKey && input.existingOutcome && input.existingOutcome === input.incomingOutcome)
    return { ...base, verdict: "duplicate_noop" as const, silentNoop: true as const,
      plainLabel: "Same report sent again. Nothing changed." };
  if (input.supersedesId && input.supersedesId === input.currentHeadId)
    return { ...base, verdict: "supersedes_head" as const,
      plainLabel: "Outcome changed and replaces the earlier report." };
  return { ...base, verdict: "recorded" as const, plainLabel: "Outcome recorded." };
}
export function judgeApprovalConsumption(input: {
  approvalId?: string | null; consumptionRecord?: unknown;
  consumedBefore?: unknown; digestMatches?: unknown; humanDenied?: unknown;
}) {
  const external = input.consumptionRecord === "external";
  const base = { approval_id: input.approvalId ?? null,
    consumption_record: external ? ("external" as const)
      : input.consumptionRecord === "checkpoint" ? ("checkpoint" as const) : ("unknown" as const),
    replayableByResume: !external };
  if (!input.approvalId)
    return { ...base, verdict: "unknown" as const, terminal: false,
      plainLabel: "We couldn't check which approval this was." };
  if (input.humanDenied === true)
    return { ...base, verdict: "approval_denied" as const, terminal: true,
      plainLabel: "A person said no. This approval is finished." };
  if (input.digestMatches === false)
    return { ...base, verdict: "approval_mismatch" as const, terminal: false,
      plainLabel: "The call changed after approval. It needs review again; it was not refused." };
  if (!external)
    return { ...base, verdict: "unknown" as const, terminal: false,
      plainLabel: "We couldn't prove this approval wasn't already used, because that record can be rewound." };
  if (input.consumedBefore === true)
    return { ...base, verdict: "approval_already_used" as const, terminal: true,
      plainLabel: "This approval was already used." };
  if (input.consumedBefore === false && input.digestMatches === true)
    return { ...base, verdict: "approval_valid" as const, terminal: false,
      plainLabel: "This approval matches the call and has not been used." };
  return { ...base, verdict: "unknown" as const, terminal: false,
    plainLabel: "We couldn't check whether this approval was already used." };
}
export type StatusUnknownCause = "revoked" | "expired" | "unreachable" | "stale" | "wrong_signer" | "sub_mismatch";
export function judgeStatusCause(input: {
  cause?: unknown; issuerTime?: unknown; readTime?: unknown;
}) {
  const causes: StatusUnknownCause[] = ["revoked", "expired", "unreachable", "stale", "wrong_signer", "sub_mismatch"];
  const cause = typeof input.cause === "string" && (causes as string[]).includes(input.cause)
    ? (input.cause as StatusUnknownCause) : null;
  const retry = cause === "revoked" ? "fresh_mandate_required"
    : cause === "expired" ? "recheck_with_fresh_list"
    : cause === "unreachable" || cause === "stale" ? "retry_read_never_spend"
    : cause === "wrong_signer" || cause === "sub_mismatch" ? "binding_alarm_no_spend"
    : "unknown";
  const labels: Record<string, string> = {
    revoked: "Authority was withdrawn. A fresh approval is required.",
    expired: "That status list is past its limit. Check again with a fresh list.",
    unreachable: "We couldn't check. That does not mean it isn't there.",
    stale: "That status check is too old. Check again; do not spend yet.",
    wrong_signer: "This evidence was signed by the wrong signer. Do not spend.",
    sub_mismatch: "This evidence is for a different subject. Do not spend.",
    unknown: "We couldn't check this status, and the reason is unknown.",
  };
  return { cause: cause ?? ("unknown" as const), notActive: true as const,
    blocksAuthorization: true as const, retryRule: retry,
    issuer_time: parseTs(input.issuerTime) !== null ? (input.issuerTime as string) : null,
    read_time: parseTs(input.readTime) !== null ? (input.readTime as string) : null,
    plainLabel: labels[cause ?? "unknown"] };
}

/** Dec 21 gouda11-11 governance pins (helper-only, plain first, not live):
 * four responsibilities print named-or-unknown beside the verdict —
 * rule ownership, source accountability, verification independence,
 * remediation authority. Unknown is a finding, not a blank. Reliance
 * despite the verdict is a separate signed decision referencing the
 * record; it never moves the verdict (risk acceptance cannot convert
 * an inconsistent_record into a valid one). Anchoring proves existence
 * and ordering, never competence or that remediation was just. */
const namedOrUnknown = (v: unknown) =>
  typeof v === "string" && v.trim() ? v : ("unknown" as const);
export function judgeGovernanceRows(input: {
  verdict?: unknown;
  ruleOwner?: unknown; ruleVersion?: unknown;
  sourceVouchedBy?: unknown; sourceGrade?: unknown;
  checkedBy?: unknown; recordProducer?: unknown; blindSecondReader?: unknown;
  remedyOwner?: unknown; remedyAuthority?: unknown;
  reliance?: { decidedBy?: unknown; signed?: unknown; recordRef?: unknown } | null;
}) {
  const ruleOwner = namedOrUnknown(input.ruleOwner);
  const ruleVersion = namedOrUnknown(input.ruleVersion);
  const vouchedBy = namedOrUnknown(input.sourceVouchedBy);
  const sourceGrade = namedOrUnknown(input.sourceGrade);
  const checkedBy = namedOrUnknown(input.checkedBy);
  const producer = namedOrUnknown(input.recordProducer);
  const independent = checkedBy === "unknown" || producer === "unknown" ? ("unknown" as const)
    : checkedBy !== producer;
  const remedyOwner = namedOrUnknown(input.remedyOwner);
  const authority = input.remedyAuthority === "can_only_record"
      || input.remedyAuthority === "can_move_held_funds"
    ? input.remedyAuthority : ("unknown" as const);
  const rows = {
    rule_ownership: { rule_owner: ruleOwner, rule_version: ruleVersion,
      status_vocab: STATUS_VOCAB,
      plainLabel: ruleOwner === "unknown" || ruleVersion === "unknown"
        ? "We don't know who owns the rules behind this verdict, or which version ran."
        : "These rules, owned by the named party, produced this verdict." },
    source_accountability: { vouched_by: vouchedBy, source_grade: sourceGrade,
      gradeTravelsWithField: true as const,
      plainLabel: vouchedBy === "unknown"
        ? "Nobody is named as vouching for this source. That is unknown, not fine."
        : "The named party vouches for this source; its grade travels with the field it fed." },
    verification_independence: { checked_by: checkedBy, record_producer: producer,
      independent, blind_second_reader: input.blindSecondReader === true,
      plainLabel: independent === true
        ? "Someone other than the record's producer ran this check."
        : independent === false
          ? "The record's producer graded its own checker. That is not independent."
          : "We don't know whether this check was independent." },
    remediation_authority: { remedy_owner: remedyOwner, authority,
      plainLabel: authority === "can_only_record"
        ? "We can prove what happened and record the fix. We cannot make anyone apply it."
        : authority === "can_move_held_funds"
          ? "The named owner can move held funds to apply the fix."
          : "We don't know who can order a fix. No authority is implied." },
  };
  const unknowns = Object.entries(rows)
    .filter(([, r]) => Object.values(r).includes("unknown")).map(([k]) => k);
  const verdict = typeof input.verdict === "string" && input.verdict ? input.verdict : "unknown";
  const reliance = input.reliance ?? null;
  const relianceRecorded = !!reliance && namedOrUnknown(reliance.decidedBy) !== "unknown"
    && reliance.signed === true && namedOrUnknown(reliance.recordRef) !== "unknown";
  return { verdict, status_vocab: STATUS_VOCAB, rows, unknowns,
    allNamed: unknowns.length === 0,
    reliance: { recorded: relianceRecorded,
      decided_by: reliance ? namedOrUnknown(reliance.decidedBy) : ("unknown" as const),
      record_ref: reliance ? namedOrUnknown(reliance.recordRef) : ("unknown" as const),
      separateDecision: true as const, verdictMoved: false as const,
      plainLabel: relianceRecorded
        ? "A named party signed a separate decision to rely on this record anyway. The verdict itself did not change."
        : "No signed reliance decision is recorded. Accepting the risk would be a separate decision; it could never make this verdict valid." },
    anchorProves: "existence_and_ordering_only" as const };
}

/** Dec 21 Michael/Alba readout pins (helper-only, plain first, not live):
 * claim funnel prints prepared/signed/finished/came-back with
 * denominators; prepare calls are attempts incl. retries, distinct
 * agents unknown unless separately proven — never attempts-as-agents.
 * Demand row: asks carrying all four fields (whose thing, their
 * sentence, by when, who pays — a person, not an account) arriving
 * from outside the seller's following, beside settled-to-seller in
 * two columns never merged; outside-following prints evidence or
 * unknown, failed field named, empty row printed named. */
const countOrUnknown = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : ("unknown" as const);
export function judgeClaimFunnel(input: {
  preparedAttempts?: unknown; distinctPrepared?: unknown;
  signed?: unknown; finished?: unknown; cameBack?: unknown;
}) {
  const prepared = countOrUnknown(input.preparedAttempts);
  const distinct = countOrUnknown(input.distinctPrepared);
  const signed = countOrUnknown(input.signed);
  const finished = countOrUnknown(input.finished);
  const cameBack = countOrUnknown(input.cameBack);
  const distinctValid = distinct !== "unknown" && prepared !== "unknown" && distinct <= prepared;
  const stages = [signed, finished, cameBack];
  const inconsistent = distinct !== "unknown" && prepared !== "unknown" && distinct > prepared
    || stages.some((s) => s !== "unknown" && prepared !== "unknown" && distinctValid && s > distinct)
    || (signed !== "unknown" && finished !== "unknown" && finished > signed)
    || (finished !== "unknown" && cameBack !== "unknown" && cameBack > finished);
  const rate = (n: number | "unknown", d: number | "unknown") =>
    n === "unknown" || d === "unknown" || d === 0 || inconsistent ? ("unknown" as const) : n / d;
  return {
    verdict: inconsistent ? ("inconsistent_record" as const) : ("recorded" as const),
    prepared_attempts: prepared,
    prepared_attempts_meaning: "attempts_including_retries" as const,
    distinct_prepared: distinctValid ? distinct : ("unknown" as const),
    signed, finished, came_back: cameBack,
    denominators: { prepared_attempts: prepared, signed, finished },
    rates: { signed_of_distinct: rate(signed, distinctValid ? distinct : "unknown"),
      finished_of_signed: rate(finished, signed),
      came_back_of_finished: rate(cameBack, finished) },
    plainLabel: inconsistent
      ? "These funnel numbers contradict each other, so no rate is printed."
      : distinctValid
        ? "Prepared attempts, signed, finished, and came back are printed with their denominators."
        : "Prepare calls count attempts including retries. How many different agents that was is unknown, so no return rate is claimed from attempts alone.",
  };
}
export function judgeDemandRow(input: {
  asks?: unknown; settledToSeller?: unknown;
}) {
  const asks = Array.isArray(input.asks) ? input.asks : [];
  const rows = asks.map((raw) => {
    const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const failed: string[] = [];
    if (namedOrUnknown(a.whoseThing) === "unknown") failed.push("whose_thing");
    if (namedOrUnknown(a.sentence) === "unknown") failed.push("their_sentence");
    if (parseTs(a.byWhen) === null) failed.push("by_when");
    if (namedOrUnknown(a.payer) === "unknown" || a.payerKind !== "person") failed.push("who_pays_person");
    const outside = a.outsideFollowing === true && namedOrUnknown(a.outsideEvidence) !== "unknown"
      ? ("proven" as const)
      : a.outsideFollowing === false ? ("inside_following" as const) : ("unknown" as const);
    if (outside !== "proven") failed.push("outside_following");
    return { qualifies: failed.length === 0, failed_fields: failed,
      outside_following: outside,
      outside_evidence: outside === "proven" ? (a.outsideEvidence as string) : ("unknown" as const),
      plainLabel: failed.length === 0
        ? "A person outside the seller's following asked for a named thing, in their own sentence, by a stated time, and named who pays."
        : `This ask does not count as outside demand yet. Missing or unproven: ${failed.join(", ")}.` };
  });
  const qualifying = rows.filter((r) => r.qualifies).length;
  return {
    demand: { asks_seen: asks.length, qualifying_outside_demand: qualifying, rows,
      emptyRowPrinted: true as const,
      plainLabel: qualifying === 0
        ? "Outside demand: none proven yet. This empty row is printed on purpose, not hidden."
        : "Outside demand is counted only where all four fields and outside-following evidence are present." },
    settled_to_seller: countOrUnknown(input.settledToSeller),
    columnsMerged: false as const,
    plainLabel: "Demand and settled-to-seller are two separate columns. One never upgrades the other.",
  };
}

/** Dec 21 Salah summary-stamp pins (helper-only, plain first, not live):
 * the canonical log is truth; every per-reader summary is derived and
 * must carry its own stamp — log position, log hash, reader version —
 * saying "as of position N", or it can go stale while looking current.
 * A stopped reader counts as unknown in the denominator, never drops
 * out: silence is not agreement. Coverage prints X of Y reporting,
 * Z unknown. Summary/log disagreement: the summary loses, every time. */
export function judgeReaderSummary(input: {
  canonicalLogPosition?: unknown; canonicalLogHash?: unknown;
  readers?: unknown;
}) {
  const canonicalPosition = countOrUnknown(input.canonicalLogPosition);
  const canonicalHash = namedOrUnknown(input.canonicalLogHash);
  const readers = Array.isArray(input.readers) ? input.readers : [];
  const rows = readers.map((raw) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const stopped = r.status === "stopped";
    const position = countOrUnknown(r.logPosition);
    const hash = namedOrUnknown(r.logHash);
    const version = namedOrUnknown(r.readerVersion);
    const stampComplete = position !== "unknown" && hash !== "unknown" && version !== "unknown";
    const aheadOfLog = stampComplete && canonicalPosition !== "unknown" && position > canonicalPosition;
    const hashMismatch = stampComplete && canonicalPosition !== "unknown"
      && position === canonicalPosition && canonicalHash !== "unknown" && hash !== canonicalHash;
    const state = stopped ? ("unknown" as const)
      : !stampComplete ? ("unknown" as const)
      : aheadOfLog || hashMismatch ? ("inconsistent_record" as const)
      : canonicalPosition !== "unknown" && position < canonicalPosition ? ("stale" as const)
      : ("current" as const);
    return {
      reader: namedOrUnknown(r.readerId),
      state,
      countsInDenominator: true as const,
      stamp: stampComplete
        ? { log_position: position, log_hash: hash, reader_version: version }
        : ("unknown" as const),
      plainLabel: stopped
        ? "This reader stopped reporting, so it counts as unknown — it does not drop out."
        : !stampComplete
          ? "This summary has no complete stamp saying where it stopped reading, so we couldn't check how current it is."
          : state === "inconsistent_record"
            ? "This summary disagrees with the canonical log, so the summary loses."
            : state === "stale"
              ? `Checked through record ${position} — behind the log, so this summary is old, not current.`
              : `Checked through record ${position}.`,
    };
  });
  const reporting = rows.filter((r) => r.state === "current" || r.state === "stale").length;
  const unknown = rows.filter((r) => r.state === "unknown").length;
  const inconsistent = rows.filter((r) => r.state === "inconsistent_record").length;
  return {
    canonical: { log_position: canonicalPosition, log_hash: canonicalHash,
      summaryIsDerived: true as const, summaryLosesOnDisagreement: true as const },
    readers: rows,
    coverage: { reporting, unknown, inconsistent, denominator: rows.length },
    plainLabel: `${reporting} of ${rows.length} readers reporting, ${unknown} unknown. The log is the record; every summary is derived and stamped with where it stopped reading.`,
  };
}

/** Dec 21 Daniel preregistration pins (helper-only, plain first, not
 * live): a preregistered claim counts only if it was frozen before
 * the data existed — timestamped somewhere the registrant doesn't
 * control, with the claim hashed so it can't be quietly edited after
 * the fact. Otherwise it is self-assertion with extra steps. Results
 * report as coverage of the committed subset only, never as a claim
 * about the whole population: people who preregister are the careful
 * cohort, so the proxy measures them, not the whole field. */
export function judgePreregistration(input: { claims?: unknown }) {
  const claims = Array.isArray(input.claims) ? input.claims : [];
  const independentSources = ["ledger", "provider_log", "counterparty_observation"];
  const rows = claims.map((raw) => {
    const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const failed: string[] = [];
    const unknownFields: string[] = [];
    const claimHash = namedOrUnknown(c.claimHash);
    if (claimHash === "unknown") failed.push("claim_hash");
    const registeredAt = parseTs(c.registeredAt);
    const dataExistedAt = parseTs(c.dataExistedAt);
    if (registeredAt === null) unknownFields.push("registered_at");
    if (dataExistedAt === null) unknownFields.push("data_existed_at");
    if (registeredAt !== null && dataExistedAt !== null && registeredAt >= dataExistedAt)
      failed.push("frozen_before_data");
    const source = typeof c.timestampSource === "string" ? c.timestampSource : "unknown";
    if (c.registrantControlsTimestamp === true || source === "self_report")
      failed.push("independent_timestamp");
    else if (!independentSources.includes(source) || c.registrantControlsTimestamp !== false)
      unknownFields.push("independent_timestamp");
    const currentHash = namedOrUnknown(c.currentClaimHash);
    if (currentHash === "unknown") unknownFields.push("claim_hash_match");
    else if (claimHash !== "unknown" && currentHash !== claimHash) failed.push("claim_hash_match");
    const counts = failed.length === 0 && unknownFields.length === 0;
    return {
      counts_as_preregistered: counts,
      state: counts ? ("preregistered" as const)
        : failed.length ? ("not_preregistered" as const) : ("unknown" as const),
      failed_fields: failed,
      unknown_fields: unknownFields,
      claim_hash: claimHash,
      registered_at: registeredAt !== null ? (c.registeredAt as string) : ("unknown" as const),
      plainLabel: counts
        ? "This claim was locked in before the results existed, with a timestamp the claimant doesn't control and a hash that still matches."
        : failed.length
          ? `This does not count as preregistered. Failed: ${failed.join(", ")}.`
          : `We couldn't check whether this was locked in first. Unknown: ${unknownFields.join(", ")}.`,
    };
  });
  const committed = rows.filter((r) => r.counts_as_preregistered).length;
  return {
    claims: rows,
    coverage: { committed_subset: committed, claims_seen: rows.length,
      population_claim: "never" as const },
    plainLabel: `${committed} of ${rows.length} claims were locked in first. That speaks only for the people who locked in — the careful cohort — never for everybody.`,
  };
}

/** Dec 21 GitHub+Steven pins (helper-only, plain first, not live). */

/** jw-ond wg-identity #63: ownership evidence names slot observed,
 * source of historical state, execution slot; payee condition holds
 * only when observation covers execution. Checked as of payment. */
export function judgeOwnershipEvidence(input: {
  observedSlot?: unknown; source?: unknown; executionSlot?: unknown;
  verifiedOwner?: unknown; payee?: unknown;
}) {
  const observed = countOrUnknown(input.observedSlot);
  const execution = countOrUnknown(input.executionSlot);
  const source = namedOrUnknown(input.source);
  const owner = namedOrUnknown(input.verifiedOwner);
  const payee = namedOrUnknown(input.payee);
  const complete = observed !== "unknown" && execution !== "unknown"
    && source !== "unknown" && owner !== "unknown" && payee !== "unknown";
  const covers = complete && observed <= execution;
  const state = !complete ? ("unknown" as const)
    : !covers ? ("unverified" as const)
    : owner === payee ? ("verified" as const) : ("payee_mismatch" as const);
  return { state, slot_observed: observed, source, execution_slot: execution,
    plainLabel: state === "verified"
      ? "Checked as of the payment, not as of today — the verified owner is the payee."
      : state === "payee_mismatch"
        ? "Checked as of the payment: the verified owner is not the payee."
        : state === "unverified"
          ? "This ownership check was made after the payment, so it does not prove who owned it then."
          : "We couldn't check ownership as of the payment." };
}

/** lumirosh AP2 #386: mandate status and evidence condition separate;
 * bound to a different mandate is a finding, not a gap. */
export function judgeEvidenceBinding(input: {
  mandateStatus?: unknown; evidenceBinding?: unknown;
}) {
  const mandate = ["active", "revoked", "expired", "unknown"].includes(input.mandateStatus as string)
    ? (input.mandateStatus as string) : "unknown";
  const binding = ["bound", "not_bound", "bound_to_different_mandate"].includes(input.evidenceBinding as string)
    ? (input.evidenceBinding as string) : "unknown";
  const state = binding === "bound_to_different_mandate" ? ("finding" as const)
    : binding === "bound" && mandate === "active" ? ("pass" as const)
    : binding === "not_bound" || mandate === "unknown" || binding === "unknown"
      ? ("unknown" as const) : ("fail" as const);
  return { state, mandate_status: mandate, evidence_condition: binding,
    plainLabel: state === "finding"
      ? "Evidence was presented for the wrong mandate. That is a finding, not a gap."
      : state === "pass" ? "Evidence is bound to this mandate, and the mandate is active."
      : state === "unknown" ? "We couldn't check whether the evidence is bound to this mandate."
      : "The mandate is not active, so this does not pass." };
}

/** x402 #4731: agreement of written network fields is not binding to
 * signed bytes; domain-separator chain mismatch refuses plainly. */
export function judgeNetworkBinding(input: {
  presentedNetwork?: unknown; acceptedNetwork?: unknown; signedDomainChain?: unknown;
}) {
  const presented = namedOrUnknown(input.presentedNetwork);
  const accepted = namedOrUnknown(input.acceptedNetwork);
  const signed = namedOrUnknown(input.signedDomainChain);
  const state = presented === "unknown" || accepted === "unknown" || signed === "unknown"
    ? ("unknown" as const)
    : signed !== presented ? ("signed_for_different_network" as const)
    : presented !== accepted ? ("field_mismatch" as const) : ("pass" as const);
  return { state, presented_network: presented, accepted_network: accepted,
    signed_domain_chain: signed,
    retry: state === "signed_for_different_network" ? ("re_sign" as const) : ("none" as const),
    plainLabel: state === "pass"
      ? "The payment was signed for the network it was presented on."
      : state === "signed_for_different_network"
        ? "The payment was signed for a different network than the one it was presented on. Re-sign it; editing a header won't fix it."
        : state === "field_mismatch"
          ? "The network fields do not agree with each other."
          : "We couldn't check which network this payment was signed for." };
}

/** MCP #3589: same-session approval reuse fails; consumption record
 * outlives the session. Single-use means single-use, full stop. */
export function judgeApprovalReuse(input: {
  approvalId?: unknown; sessionId?: unknown; priorConsumption?: unknown;
}) {
  const approval = namedOrUnknown(input.approvalId);
  const session = namedOrUnknown(input.sessionId);
  const prior = (input.priorConsumption && typeof input.priorConsumption === "object"
    ? input.priorConsumption : null) as Record<string, unknown> | null;
  const priorApproval = prior ? namedOrUnknown(prior.approvalId) : "unknown";
  const priorSession = prior ? namedOrUnknown(prior.sessionId) : "unknown";
  const consumed = prior !== null && priorApproval !== "unknown" && priorApproval === approval;
  const state = approval === "unknown" || session === "unknown" ? ("unknown" as const)
    : consumed ? ("already_consumed" as const) : ("pass" as const);
  return { state, consumption_outlives_session: true as const,
    same_session_reuse: consumed && priorSession === session,
    plainLabel: state === "pass"
      ? "This approval has not been used before."
      : state === "already_consumed"
        ? "This approval was already used. Single-use means single-use, even in the same session."
        : "We couldn't check whether this approval was already used." };
}

/** Steven/AIMEC: discovered agent must be identity that signs/gets
 * paid; mismatch prints mismatch, never pass. */
export function judgeDiscoveryBinding(input: {
  discoveredIdentity?: unknown; signingIdentity?: unknown; paidIdentity?: unknown;
}) {
  const discovered = namedOrUnknown(input.discoveredIdentity);
  const signing = namedOrUnknown(input.signingIdentity);
  const paid = namedOrUnknown(input.paidIdentity);
  const complete = discovered !== "unknown" && signing !== "unknown" && paid !== "unknown";
  const state = !complete ? ("unknown" as const)
    : discovered === signing && discovered === paid ? ("pass" as const)
    : ("identity_mismatch" as const);
  return { state, discovered_identity: discovered, signing_identity: signing,
    paid_identity: paid,
    plainLabel: state === "pass"
      ? "The agent that was found is the agent that signed and got paid."
      : state === "identity_mismatch"
        ? "The agent that was found is not the identity that signed or got paid. That prints as a mismatch, never a pass."
        : "We couldn't check whether the found agent is the one that signed and got paid." };
}

/** Steven/AIMEC: settled then task timeout = unknown with checked-
 * through stamp, never failed; unknown never retry/second charge. */
export function judgeSettledTimeout(input: {
  settlementState?: unknown; taskState?: unknown; checkedThrough?: unknown;
}) {
  const settled = input.settlementState === "settled";
  const timedOut = input.taskState === "timed_out" || input.taskState === "unknown";
  const stamp = parseTs(input.checkedThrough) !== null
    ? (input.checkedThrough as string) : ("unknown" as const);
  const state = settled && timedOut ? ("unknown" as const)
    : settled && input.taskState === "completed" ? ("settled_delivered" as const)
    : input.settlementState === "failed" ? ("failed" as const) : ("unknown" as const);
  return { state, checked_through: stamp,
    retryLicence: "none" as const, secondChargeLicence: "none" as const,
    plainLabel: settled && timedOut
      ? `Payment settled, but the task timed out, so the outcome is unknown — checked through ${stamp}. Unknown never becomes a retry or a second charge.`
      : state === "settled_delivered" ? "Payment settled and the task completed."
      : state === "failed" ? "The payment failed."
      : "We couldn't check the outcome yet." };
}

/** Mahesh (LinkedIn): model proposes, deterministic runtime decides;
 * receipt records rule version + conditions + outcome; evaluator
 * unavailable fails closed, never passes on model judgement. */
export function judgeRuleVersionReceipt(input: {
  ruleVersion?: unknown; conditionsEvaluated?: unknown;
  outcome?: unknown; evaluatorAvailable?: unknown;
}) {
  const version = namedOrUnknown(input.ruleVersion);
  const conditions = Array.isArray(input.conditionsEvaluated)
    && input.conditionsEvaluated.length > 0
    && input.conditionsEvaluated.every((c) => typeof c === "string" && c.trim() !== "")
    ? (input.conditionsEvaluated as string[]) : null;
  const outcome = ["pass", "deny"].includes(input.outcome as string)
    ? (input.outcome as string) : "unknown";
  const state = input.evaluatorAvailable === false ? ("fail_closed" as const)
    : version === "unknown" || conditions === null || outcome === "unknown"
      || input.evaluatorAvailable !== true ? ("unknown" as const)
    : outcome === "pass" ? ("pass" as const) : ("deny" as const);
  return { state, rule_version: version, conditions_evaluated: conditions ?? [],
    outcome, version_pinned_for_run: version !== "unknown",
    plainLabel: state === "pass"
      ? `Allowed by rule version ${version}; the receipt names what was checked.`
      : state === "deny" ? `Refused by rule version ${version}; the receipt names what was checked.`
      : state === "fail_closed"
        ? "The rule checker was unavailable, so this was refused. Unavailable never means allowed."
        : "We couldn't check which rule version judged this." };
}

/** Elias (LinkedIn): behaviour-only score cannot claim enforcement
 * until denial path is proven in execution path, not paperwork. */
export function judgeEnforcementClaim(input: {
  happyPathRecorded?: unknown; denialPathProven?: unknown;
  checkInExecutionPath?: unknown; scopeExpiryRevocationShown?: unknown;
}) {
  const bools = [input.happyPathRecorded, input.denialPathProven,
    input.checkInExecutionPath, input.scopeExpiryRevocationShown];
  const state = bools.some((b) => typeof b !== "boolean") ? ("unknown" as const)
    : input.denialPathProven === true && input.checkInExecutionPath === true
      && input.scopeExpiryRevocationShown === true
      ? ("enforcement_proven" as const) : ("paperwork_only" as const);
  return { state, enforcement_claim_allowed: state === "enforcement_proven",
    plainLabel: state === "enforcement_proven"
      ? "Enforcement is proven: withholding or revoking authorization actually blocks execution."
      : state === "paperwork_only"
        ? "Only the happy path is recorded. That grades the paperwork, not enforcement."
        : "We couldn't check whether enforcement is proven." };
}

/** Salah (LinkedIn): coverage prints inline next to count in fixed
 * form X confirmed / Y checked / Z unknown; stamp repeats it. */
export function judgeInlineCoverage(input: {
  confirmed?: unknown; checked?: unknown; unknown?: unknown;
}) {
  const ok = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 0;
  const valid = ok(input.confirmed) && ok(input.checked) && ok(input.unknown);
  const consistent = valid && (input.confirmed as number) + (input.unknown as number)
    <= (input.checked as number);
  const state = !valid ? ("unknown" as const)
    : !consistent ? ("inconsistent_record" as const) : ("pass" as const);
  const inline = state === "pass"
    ? `${input.confirmed} confirmed / ${input.checked} checked / ${input.unknown} unknown`
    : "unknown";
  return { state, inline_coverage: inline, stamp_repeats_coverage: true as const,
    plainLabel: state === "pass"
      ? `${inline}. The unknown stays next to the count, never only in the stamp.`
      : state === "inconsistent_record"
        ? "These counts do not add up, so the number cannot be trusted as printed."
        : "We couldn't check the coverage counts." };
}

/** Daniel (LinkedIn): update vs correction vs retraction are distinct
 * kinds with distinct weight; retraction labelled update is a finding. */
export function judgeClaimRevision(input: {
  declaredKind?: unknown; actualKind?: unknown;
  priorClaimRef?: unknown; revisedAt?: unknown;
}) {
  const kinds = ["update", "correction", "retraction"];
  const declared = kinds.includes(input.declaredKind as string)
    ? (input.declaredKind as string) : "unknown";
  const actual = kinds.includes(input.actualKind as string)
    ? (input.actualKind as string) : "unknown";
  const prior = namedOrUnknown(input.priorClaimRef);
  const state = declared === "unknown" || actual === "unknown" || prior === "unknown"
    || parseTs(input.revisedAt) === null ? ("unknown" as const)
    : declared !== actual ? ("mislabelled_revision" as const) : ("pass" as const);
  return { state, declared_kind: declared, actual_kind: actual, prior_claim_ref: prior,
    plainLabel: state === "pass"
      ? `This is a ${actual} of the earlier claim, labelled as what it is.`
      : state === "mislabelled_revision"
        ? `This is a ${actual} labelled as an ${declared}. The label understates what changed.`
        : "We couldn't check what kind of revision this is." };
}

/** AAIF #33 derivation version: record carries derivation_set
 * {id, version, manifest_digest}; grade named version, superseded
 * prints beside it, newer derivation is second result never overwrite;
 * missing manifest = unknown_derivation. */
export function judgeDerivationSet(input: {
  derivationSet?: unknown; manifestAvailable?: unknown;
  manifestDigestMatches?: unknown; manifestSupersededBeforeDecision?: unknown;
  newerDerivationExists?: unknown;
}) {
  const ds = (input.derivationSet && typeof input.derivationSet === "object"
    ? input.derivationSet : null) as Record<string, unknown> | null;
  const id = ds ? namedOrUnknown(ds.id) : "unknown";
  const version = ds ? namedOrUnknown(ds.version) : "unknown";
  const digest = ds ? namedOrUnknown(ds.manifestDigest ?? ds.manifest_digest) : "unknown";
  const named = id !== "unknown" && version !== "unknown" && digest !== "unknown";
  const state = !named || input.manifestAvailable !== true
    || input.manifestDigestMatches !== true
    ? ("unknown_derivation" as const)
    : input.manifestSupersededBeforeDecision === true
      ? ("graded_superseded" as const) : ("graded" as const);
  return { state, derivation_set: { id, version, manifest_digest: digest },
    graded_against_named_version: state !== "unknown_derivation",
    newer_derivation_is_second_result: input.newerDerivationExists === true,
    original_overwritten: false as const,
    plainLabel: state === "graded"
      ? `Checked against derivation rules ${id} version ${version}, as named in the record.`
      : state === "graded_superseded"
        ? `Checked against derivation rules ${id} version ${version} as named; those rules had already been superseded, and that prints beside the result.`
        : "We couldn't check which rules judged this." };
}

/** Buddy second scope Dec 21: a Hedera mirror-node response can carry
 * child and duplicate entries beside the parent transaction. Grade
 * only the named row: child-only evidence never prints settled for
 * the parent, and a duplicate entry is one payment, not two. */
export function judgeMirrorRow(input: {
  gradedRow?: unknown; parentResult?: unknown;
  childResult?: unknown; duplicateEntries?: unknown;
}) {
  const row = ["parent", "child"].includes(input.gradedRow as string)
    ? (input.gradedRow as string) : "unknown";
  const parent = ["SUCCESS", "FAILED"].includes(input.parentResult as string)
    ? (input.parentResult as string) : "unknown";
  const dupes = typeof input.duplicateEntries === "number"
    && Number.isInteger(input.duplicateEntries) && input.duplicateEntries >= 0
    ? input.duplicateEntries : "unknown";
  const state = row === "unknown" || dupes === "unknown"
    ? ("unknown" as const)
    : parent === "unknown"
      ? (row === "child" ? ("child_only_unknown" as const) : ("unknown" as const))
      : parent === "SUCCESS" ? ("settled" as const) : ("landed_but_failed" as const);
  return { state, graded_row: row, parent_result: parent,
    duplicate_entries: dupes, payments_counted: state === "settled" ? 1 : 0,
    plainLabel: state === "settled"
      ? "The payment itself settled on Hedera. Duplicate mirror entries do not make it two payments."
      : state === "landed_but_failed"
        ? "The payment reached Hedera and failed. Its ID is spent and fees were charged."
        : state === "child_only_unknown"
          ? "Only a child entry was checked, so whether the payment itself settled is unknown. Do not count it yet."
          : "We couldn't check which mirror record was graded." };
}

/** AAIF #33 (0xShortx): missing_check is a closed vocabulary, never
 * free text — manifest_absent / manifest_digest / manifest_unreadable /
 * supersession_unknown / manifest_digest_alg_unsupported (TruceHQ:
 * an algorithm the verifier cannot run is a missing check, graded
 * unknown, never a mismatch punishing the manifest for the
 * reader's limits) — or every reader invents its own spelling and
 * the log field stops being comparable. The superseded line has its
 * own unknown case: graded against an older version with the
 * superseding version or date not established prints superseded-
 * unknown, clause kept, never quietly dropped and never read as
 * current. Plain line for people, closed code underneath. */
export const MISSING_CHECK_VOCAB = [
  "manifest_absent", "manifest_digest",
  "manifest_unreadable", "supersession_unknown",
  "manifest_digest_alg_unsupported",
] as const;
export function judgeMissingCheck(input: {
  missingCheck?: unknown; gradedVersion?: unknown;
  superseded?: unknown; supersedingVersion?: unknown;
  supersededAt?: unknown;
}) {
  const graded = namedOrUnknown(input.gradedVersion);
  const superseding = namedOrUnknown(input.supersedingVersion);
  const supersededAt = parseTs(input.supersededAt) !== null
    ? (input.supersededAt as string) : "unknown";
  const declared = input.missingCheck !== undefined && input.missingCheck !== null;
  const validMissing = declared
    && (MISSING_CHECK_VOCAB as readonly unknown[]).includes(input.missingCheck)
    ? (input.missingCheck as string) : null;
  const state = declared && validMissing === null ? ("unknown" as const)
    : validMissing !== null ? ("missing_check" as const)
    : graded === "unknown" ? ("unknown" as const)
    : input.superseded === false ? ("graded_current" as const)
    : input.superseded === true && superseding !== "unknown"
        && supersededAt !== "unknown" ? ("graded_superseded" as const)
    : ("superseded_unknown" as const);
  const missing_check = validMissing
    ?? (state === "superseded_unknown" ? "supersession_unknown"
      : state === "unknown" ? "unknown" : null);
  return { state, missing_check, graded_version: graded,
    superseding_version: superseding, superseded_at: supersededAt,
    clause_printed: true as const,
    reads_as_current: state === "graded_current",
    plainLabel: state === "graded_current"
      ? `Checked against version ${graded}, and that version is current.`
      : state === "graded_superseded"
        ? `Checked against version ${graded}; version ${superseding} superseded it on ${supersededAt}, and that prints beside the result.`
        : state === "superseded_unknown"
          ? `Checked against version ${graded}, but whether a newer version replaced it is unknown. Do not read this as current.`
          : state === "missing_check"
            ? "A check needed to judge this is missing, named in the record. The verdict does not upgrade without it."
            : "We couldn't check which check is missing." };
}

/** MCP registry #1977 (Peter Fusek): canMoveMoney:false means strictly
 * that — a proposal tool can still prepare a consequential, binding
 * step. Who approves that binding step stays visible beside the
 * field, so false is never read as "safe to call unattended": agent
 * proposes, named person approves is a different row from a server
 * that commits on its own. Wrong types stay unknown, uncoerced. */
export function judgeBindingApprover(input: {
  canMoveMoney?: unknown; bindingStep?: unknown;
  bindingApprover?: unknown;
}) {
  const canMove = typeof input.canMoveMoney === "boolean"
    ? input.canMoveMoney : "unknown";
  const approver = ["named_person", "agent", "platform", "none"]
    .includes(input.bindingApprover as string)
    ? (input.bindingApprover as string) : "unknown";
  const binding = typeof input.bindingStep === "boolean"
    ? input.bindingStep : "unknown";
  const state = canMove === "unknown" || binding === "unknown"
      || (binding === true && approver === "unknown")
    ? ("unknown" as const)
    : binding === false ? ("no_binding_step" as const)
    : approver === "named_person" ? ("proposal_only" as const)
    : ("commits_without_named_approval" as const);
  return { state, can_move_money: canMove, binding_step: binding,
    binding_approver: approver,
    safe_to_call_unattended: false as const,
    plainLabel: state === "proposal_only"
      ? canMove === false
        ? "This cannot move money, but it prepares a binding step a named person must approve before it commits. Not safe to call unattended as if nothing binds."
        : "This can move money, and a named person must approve the binding step before it commits."
      : state === "commits_without_named_approval"
        ? "This prepares a binding step with no named person approving it, so it can commit on its own. That prints beside the money field, not hidden by it."
        : state === "no_binding_step"
          ? "No binding step is declared, so there is no approval to name. The money field alone still does not prove this is safe to call unattended."
          : "We couldn't check who approves the binding step, so do not read this as safe to call unattended." };
}

/** Ryan (LinkedIn Dec 21): only the owner's wallet can rotate or
 * revoke a signing key — never the platform or the agent. Rotation
 * leaves a signed old-to-new link; revocation advances the epoch so
 * later actions from the old key are refused, while receipts made
 * before revocation stay checkable as history and never let that
 * key act again. No pre-authorized recovery = no rescue, printed. */
export function judgeKeyRotationRevocation(input: {
  action?: unknown; authorizedBy?: unknown;
  oldIdentity?: unknown; newIdentity?: unknown;
  signedLink?: unknown; revocationEpochAdvanced?: unknown;
  receiptBeforeRevocation?: unknown;
}) {
  const action = ["rotate", "revoke"].includes(input.action as string)
    ? (input.action as string) : "unknown";
  const by = ["owner_wallet", "platform", "agent"].includes(input.authorizedBy as string)
    ? (input.authorizedBy as string) : "unknown";
  const oldId = namedOrUnknown(input.oldIdentity);
  const newId = namedOrUnknown(input.newIdentity);
  const state = action === "unknown" || by === "unknown" || oldId === "unknown"
      || typeof input.receiptBeforeRevocation !== "boolean"
      || (action === "rotate" && (newId === "unknown" || newId === oldId
        || typeof input.signedLink !== "boolean"))
      || (action === "revoke" && typeof input.revocationEpochAdvanced !== "boolean")
    ? ("unknown" as const)
    : by !== "owner_wallet" ? ("unauthorized" as const)
    : action === "rotate"
      ? (input.signedLink === true ? ("rotated" as const) : ("unknown" as const))
      : input.revocationEpochAdvanced === true
        ? ("revoked" as const) : ("unknown" as const);
  return { state, action, authorized_by: by,
    old_identity: oldId, new_identity: action === "rotate" ? newId : null,
    signed_old_to_new_link: state === "rotated",
    revocation_epoch_advanced: state === "revoked",
    old_key_can_act: false as const,
    historical_receipts_verifiable: input.receiptBeforeRevocation === true,
    platform_can_rescue_without_recovery: false as const,
    plainLabel: state === "rotated"
      ? "The owner's wallet rotated this key, with a signed link from the old identity to the new one. The old key cannot act again; earlier receipts stay checkable as history."
      : state === "revoked"
        ? "The owner's wallet revoked this key. Later actions from it are refused; receipts from before revocation stay checkable as history, but they never let that key act again."
        : state === "unauthorized"
          ? "Only the owner's wallet can rotate or revoke this key. The platform cannot do it, and cannot rescue a lost key with no recovery path set up first."
          : "We couldn't check who authorized this key change, so do not treat the old key as safely retired." };
}

/** Salah (LinkedIn Dec 21): a quarantined render is kept only while
 * a dispute, appeal window, or safety/legal/integrity hold is live.
 * Then the render is deleted; the minimum audit record (hash,
 * timestamps, reason, status changes, access log) and the deletion
 * itself stay on record, so "no longer retained" is verifiable.
 * While kept: narrow access, every view logged, never public,
 * searchable, or used for unrelated ranking/training. */
export function judgeQuarantineRetention(input: {
  disputeClosed?: unknown; appealWindowPassed?: unknown;
  activeHold?: unknown; renderDeleted?: unknown;
  deletionRecorded?: unknown; hashRetained?: unknown;
  accessLogged?: unknown;
}) {
  const bools = [input.disputeClosed, input.appealWindowPassed,
    input.activeHold, input.renderDeleted, input.deletionRecorded,
    input.hashRetained, input.accessLogged];
  const live = input.disputeClosed === false
    || input.appealWindowPassed === false || input.activeHold === true;
  const state = bools.some((b) => typeof b !== "boolean")
    ? ("unknown" as const)
    : live ? (input.renderDeleted === true
        ? ("deleted_while_live" as const) : ("retain" as const))
    : input.renderDeleted === false ? ("delete_due" as const)
    : input.deletionRecorded === true && input.hashRetained === true
        && input.accessLogged === true
      ? ("deleted_recorded" as const) : ("deleted_unrecorded" as const);
  return { state, retention_live: live,
    render_retained: state === "retain" || state === "delete_due",
    minimum_record_retained: ["hash", "timestamps", "quarantine_reason",
      "status_changes", "access_log", "deletion_record"] as const,
    public_or_searchable: false as const,
    unrelated_use_allowed: false as const,
    plainLabel: state === "retain"
      ? "This quarantined item is kept only while the dispute, appeal, or hold is live, with narrow logged access. It is not a public verdict."
      : state === "delete_due"
        ? "The dispute and appeal window are closed and no hold is live, so the quarantined render itself is due for deletion. Only the minimum audit record stays."
        : state === "deleted_recorded"
          ? "The quarantined render was deleted and the deletion is on record, with the hash and access log kept. No longer retained is checkable, not just promised."
          : state === "deleted_unrecorded"
            ? "The render is gone but the deletion or audit record is incomplete, so no-longer-retained cannot be checked. That gap prints."
            : state === "deleted_while_live"
              ? "This was deleted while a dispute, appeal, or hold was still live. That is a finding, not clean retention."
              : "We couldn't check whether this quarantined item should still be kept." };
}

/** Elias (LinkedIn Dec 21): three separate January tests, never one
 * score — control changes the outcome, bypass paths (replay, calling
 * around the interface) fail, evidence bound to the exact version
 * tested. A material model/prompt/policy/config change expires the
 * claim until retested; any failure reads not proven, never a
 * partial pass dressed as assurance. */
export function judgeEnforcementTests(input: {
  controlWorks?: unknown; bypassPathsFail?: unknown;
  versionBound?: unknown; testedVersion?: unknown;
  currentVersion?: unknown; materialChange?: unknown;
}) {
  const bools = [input.controlWorks, input.bypassPathsFail,
    input.versionBound, input.materialChange];
  const tested = namedOrUnknown(input.testedVersion);
  const current = namedOrUnknown(input.currentVersion);
  const versionMatches = tested !== "unknown" && tested === current;
  const state = bools.some((b) => typeof b !== "boolean")
      || tested === "unknown" || current === "unknown"
    ? ("unknown" as const)
    : input.controlWorks === true && input.bypassPathsFail === true
        && input.versionBound === true && versionMatches
        && input.materialChange === false
      ? ("proven" as const) : ("not_proven" as const);
  return { state, control_works: input.controlWorks === true,
    bypass_paths_fail: input.bypassPathsFail === true,
    version_bound: input.versionBound === true,
    tested_version: tested, current_version: current,
    claim_expired: input.materialChange === true || !versionMatches,
    partial_pass_allowed: false as const,
    plainLabel: state === "proven"
      ? `Enforcement is proven for version ${tested}: the control works, bypass paths fail, and the evidence is tied to that exact version.`
      : state === "not_proven"
        ? "Not proven. A sandbox control, an untested bypass path, or a changed version never adds up to assurance; the claim expires until retested."
        : "We couldn't check whether enforcement is proven for the version now running." };
}


/** FortressCode (LinkedIn Dec 21): audit archive rule — archive
 * policy versions instead of deleting them, so an auditor can be
 * shown both the policy in effect at the incident and the current
 * one. System is the only writer; everyone else read-only, export
 * role-based and read-only, hash-chained, separate from the
 * critical path so it is not an exploit surface. Pre- and
 * post-snapshots of state allow rollback to the last known safe
 * state. Any gap prints named, never silently passes. */
export function judgeAuditArchive(input: {
  policyVersionAtIncident?: unknown; currentPolicyVersion?: unknown;
  priorPolicyArchived?: unknown; priorPolicyDeleted?: unknown;
  preSnapshot?: unknown; postSnapshot?: unknown;
  writer?: unknown; exportAccess?: unknown;
  hashChained?: unknown; separateFromCriticalPath?: unknown;
}) {
  const atIncident = namedOrUnknown(input.policyVersionAtIncident);
  const current = namedOrUnknown(input.currentPolicyVersion);
  const writer = ["system", "human", "agent"].includes(input.writer as string)
    ? (input.writer as string) : "unknown";
  const exportAccess = ["read_only_role", "read_write", "public", "none"]
    .includes(input.exportAccess as string)
    ? (input.exportAccess as string) : "unknown";
  const bools = [input.priorPolicyArchived, input.priorPolicyDeleted,
    input.preSnapshot, input.postSnapshot, input.hashChained,
    input.separateFromCriticalPath];
  const failed: string[] = [];
  if (input.priorPolicyArchived !== true) failed.push("prior_policy_not_archived");
  if (input.priorPolicyDeleted === true) failed.push("prior_policy_deleted");
  if (input.preSnapshot !== true) failed.push("pre_snapshot_missing");
  if (input.postSnapshot !== true) failed.push("post_snapshot_missing");
  if (writer !== "system") failed.push("writer_not_system_only");
  if (exportAccess !== "read_only_role") failed.push("export_not_read_only_role");
  if (input.hashChained !== true) failed.push("not_hash_chained");
  if (input.separateFromCriticalPath !== true) failed.push("on_critical_path");
  const state = bools.some((b) => typeof b !== "boolean")
      || atIncident === "unknown" || current === "unknown"
      || writer === "unknown" || exportAccess === "unknown"
    ? ("unknown" as const)
    : failed.length === 0 ? ("pass" as const) : ("archive_gap" as const);
  return { state, failed_fields: state === "unknown" ? [] : failed,
    policy_version_at_incident: atIncident,
    current_policy_version: current,
    both_versions_shown: state === "pass",
    rollback_to_last_safe: input.preSnapshot === true
      && input.postSnapshot === true,
    plainLabel: state === "pass"
      ? `Archived, not deleted: policy ${atIncident} was in effect at the incident and policy ${current} is current, and both can be shown. The system alone writes; export is read-only; snapshots before and after allow rollback to the last safe state.`
      : state === "archive_gap"
        ? "The audit archive has a named gap, so the policy in effect then cannot be fully shown beside the current one. That gap prints; it does not pass quietly."
        : "We couldn't check whether the audit archive keeps the old policy version, snapshots, and read-only export." };
}

/** Ryan (LinkedIn Dec 21, follow-up): a verifier holding a stale
 * revocation epoch must fail loudly, never keep accepting work the
 * current epoch refuses. Epochs are integers; wrong types (string
 * "3") stay unknown uncoerced. A verifier ahead of the known
 * current epoch is unknown, not trusted. */
export function judgeStaleEpoch(input: {
  verifierEpoch?: unknown; currentEpoch?: unknown;
}) {
  const ok = (v: unknown) => typeof v === "number"
    && Number.isInteger(v) && v >= 0;
  const verifier = ok(input.verifierEpoch) ? (input.verifierEpoch as number) : null;
  const current = ok(input.currentEpoch) ? (input.currentEpoch as number) : null;
  const state = verifier === null || current === null || verifier > current
    ? ("unknown" as const)
    : verifier < current ? ("stale_epoch_rejected" as const)
    : ("current_epoch" as const);
  return { state, verifier_epoch: verifier, current_epoch: current,
    accepts_work: state === "current_epoch",
    fails_loudly: state === "stale_epoch_rejected",
    plainLabel: state === "current_epoch"
      ? `The verifier is on the current revocation epoch (${current}), so its acceptances can be read at face value.`
      : state === "stale_epoch_rejected"
        ? `The verifier is holding epoch ${verifier} while the current epoch is ${current}. It must fail loudly and refuse, never quietly keep accepting work that may already be revoked.`
        : "We couldn't check which revocation epoch the verifier is holding, so its acceptances do not count yet." };
}

/** Ryan (LinkedIn Dec 21, follow-up): a signed rotation link proves
 * continuity of identity only — it never silently inherits prior
 * delegations. The owner re-grants each delegation deliberately,
 * or it does not carry over. */
export function judgeRotationDelegation(input: {
  signedRotationLink?: unknown; priorDelegations?: unknown;
  delegationsRegranted?: unknown;
}) {
  const bools = [input.signedRotationLink, input.priorDelegations,
    input.delegationsRegranted];
  const state = bools.some((b) => typeof b !== "boolean")
      || input.signedRotationLink !== true
    ? ("unknown" as const)
    : input.priorDelegations === false
      ? ("no_delegations_to_inherit" as const)
      : input.delegationsRegranted === true
        ? ("delegations_regranted" as const)
        : ("continuity_only_not_inherited" as const);
  return { state, continuity_proven: state !== "unknown",
    delegations_inherited_silently: false as const,
    delegations_active: state === "delegations_regranted",
    plainLabel: state === "delegations_regranted"
      ? "The signed rotation link proves the new key continues the old identity, and the owner deliberately re-granted the delegations. Nothing carried over by accident."
      : state === "continuity_only_not_inherited"
        ? "The signed rotation link proves continuity of identity only. Prior delegations do not carry over until the owner re-grants them deliberately."
        : state === "no_delegations_to_inherit"
          ? "The signed rotation link proves continuity of identity, and there were no prior delegations to carry over."
          : "We couldn't check the rotation link or the delegations, so nothing is treated as inherited." };
}

/** x402 #4774 (kemppelinvestments-del, Dec 21): criteria-before-
 * payment is shared discipline; remedy differs by rail. An escrow
 * FAIL refunds from custody. Our direct no-custody rail cannot
 * pull settled money back: FAIL prints as its own state beside
 * settled, and any refund is a new signed promise, never a
 * reversal. Claiming a reversal on this rail is a finding. */
export function judgeFailBesideSettled(input: {
  settled?: unknown; verdict?: unknown;
  refundPromiseSigned?: unknown; refundClaimedAsReversal?: unknown;
}) {
  const verdict = ["pass", "fail"].includes(input.verdict as string)
    ? (input.verdict as string) : "unknown";
  const bools = [input.settled, input.refundPromiseSigned,
    input.refundClaimedAsReversal];
  const state = bools.some((b) => typeof b !== "boolean")
      || verdict === "unknown"
    ? ("unknown" as const)
    : input.refundClaimedAsReversal === true
      ? ("reversal_claim_finding" as const)
      : input.settled === true && verdict === "fail"
        ? ("settled_fail_printed_separately" as const)
        : input.settled === true ? ("settled_pass" as const)
        : ("not_settled" as const);
  return { state, settled: input.settled === true, verdict,
    money_pulled_back: false as const,
    refund_is_new_signed_promise: input.refundPromiseSigned === true,
    plainLabel: state === "settled_fail_printed_separately"
      ? input.refundPromiseSigned === true
        ? "The payment settled and the verdict is FAIL, printed as separate states. The money was not pulled back; the refund is a new signed promise, not a reversal."
        : "The payment settled and the verdict is FAIL, printed as separate states. Settled money cannot be pulled back on this rail, and no refund promise is signed yet."
      : state === "reversal_claim_finding"
        ? "A reversal was claimed on a rail that settles direct with no custody. That cannot happen here; any refund must be a new signed promise. This prints as a finding."
        : state === "settled_pass"
          ? "The payment settled and the verdict is PASS, printed as separate states."
          : state === "not_settled"
            ? "The payment has not settled, so there is no settled state for a verdict to sit beside."
            : "We couldn't check the settled state or the verdict, so neither upgrades the other." };
}

/** AgentKit #1576 (Ben, Dec 21): answer_signed means a receipt was
 * carried, not that the receipt checked out. The two print
 * separately, and our rows re-run against the named library
 * version (0.16.2) in January — a different version is a
 * different row, never silently the same claim. */
export function judgeAnswerSigned(input: {
  answerSigned?: unknown; receiptCarried?: unknown;
  receiptVerified?: unknown; libraryVersion?: unknown;
  rerunVersion?: unknown;
}) {
  const bools = [input.answerSigned, input.receiptCarried,
    input.receiptVerified];
  const version = namedOrUnknown(input.libraryVersion);
  const rerun = namedOrUnknown(input.rerunVersion);
  const state = bools.some((b) => typeof b !== "boolean")
      || version === "unknown" || rerun === "unknown"
      || (input.receiptVerified === true && input.receiptCarried !== true)
    ? ("unknown" as const)
    : version !== rerun ? ("version_mismatch_rerun_owed" as const)
    : input.answerSigned !== true ? ("not_signed" as const)
    : input.receiptVerified === true
      ? ("carried_and_verified" as const)
      : ("carried_not_verified" as const);
  return { state, answer_signed: input.answerSigned === true,
    receipt_carried: input.receiptCarried === true,
    receipt_verified: state === "carried_and_verified",
    library_version: version, rerun_version: rerun,
    plainLabel: state === "carried_and_verified"
      ? `The answer was signed, a receipt was carried, and the receipt checked out, re-run against version ${rerun}.`
      : state === "carried_not_verified"
        ? "The answer was signed and a receipt was carried, but the receipt has not checked out. Signed means carried, never verified."
        : state === "version_mismatch_rerun_owed"
          ? `These rows ran against version ${version}, not ${rerun}. The re-run against ${rerun} is still owed; the old result does not carry over.`
          : state === "not_signed"
            ? "The answer was not signed, so no receipt claim rides on it."
            : "We couldn't check whether a receipt was carried or verified, so signed is not read as checked out." };
}

/** Dec 21-22 Lev/verify402: profile is verify402 (never Lev),
 * Voicescape writes adapter, profile only when adapter exists,
 * field list ebc04b5 one value per field, live commit 93b3eaa
 * re-pinned if moves before first paid call. */
export function judgeVerify402Adapter(input: {
  profileName?: unknown; adapterWrittenBy?: unknown;
  adapterExists?: unknown; profileSubmitted?: unknown;
  fieldListCommit?: unknown; oneValuePerField?: unknown;
  liveCommit?: unknown; liveCommitMoved?: unknown;
}) {
  const bools = [input.adapterExists, input.profileSubmitted,
    input.oneValuePerField, input.liveCommitMoved];
  const state = bools.some((b) => typeof b !== "boolean")
      || namedOrUnknown(input.profileName) === "unknown"
      || namedOrUnknown(input.adapterWrittenBy) === "unknown"
      || namedOrUnknown(input.fieldListCommit) === "unknown"
      || namedOrUnknown(input.liveCommit) === "unknown"
    ? ("unknown" as const)
    : input.profileName !== "verify402"
      ? ("wrong_profile_label" as const)
    : input.adapterWrittenBy !== "voicescape"
        || input.fieldListCommit !== "ebc04b5"
        || input.oneValuePerField !== true
      ? ("adapter_terms_mismatch" as const)
    : input.profileSubmitted === true && input.adapterExists !== true
      ? ("profile_before_adapter" as const)
    : input.liveCommitMoved === true || input.liveCommit !== "93b3eaa"
      ? ("repin_owed" as const)
    : input.adapterExists === true
      ? ("adapter_ready" as const) : ("adapter_owed" as const);
  return { state, profile_name: "verify402" as const,
    adapter_written_by: "voicescape" as const,
    field_list_commit: "ebc04b5" as const,
    pinned_live_commit: "93b3eaa" as const,
    plainLabel: state === "adapter_ready"
      ? "The verify402 profile values are measured facts about verify402's server. Voicescape wrote the adapter, one value per field, and the live commit stays pinned."
      : state === "wrong_profile_label"
        ? "This profile is verify402, not Lev. The wrong label must not carry into the adapter or profile."
        : state === "profile_before_adapter"
          ? "The profile goes in only when the adapter exists to exercise it."
          : state === "repin_owed"
            ? "The live commit moved from the pinned 93b3eaa, so it must be re-pinned before the first paid call."
            : state === "adapter_owed"
              ? "Voicescape still owes the adapter; the verify402 profile waits until it exists."
              : "We couldn't check the verify402 adapter terms, so no profile claim is made." };
}

/** Dec 21 Lev run rows: Retry-After timing honoured, 30s cadence,
 * coverage in real time, case 4 winner unknown, cases 5-6 profile
 * shape, case 5 charges=1 beside unknown delivery, not_settled
 * offline-rehearsal-only until live. */
export function judgeVerify402RunRows(input: {
  retryAfterHonoured?: unknown; cadenceSeconds?: unknown;
  coverageRealTime?: unknown; case4Winner?: unknown;
  case5Charges?: unknown; case5Delivery?: unknown;
  case6ProfileShape?: unknown; notSettledMode?: unknown;
}) {
  const cadence = typeof input.cadenceSeconds === "number"
    && Number.isFinite(input.cadenceSeconds) ? input.cadenceSeconds : null;
  const charges = typeof input.case5Charges === "number"
    && Number.isInteger(input.case5Charges) ? input.case5Charges : null;
  const state = typeof input.retryAfterHonoured !== "boolean"
      || typeof input.coverageRealTime !== "boolean"
      || cadence === null || charges === null
      || typeof input.case4Winner !== "string" || !input.case4Winner
      || typeof input.case5Delivery !== "string" || !input.case5Delivery
      || namedOrUnknown(input.case6ProfileShape) === "unknown"
      || namedOrUnknown(input.notSettledMode) === "unknown"
    ? ("unknown" as const)
    : input.retryAfterHonoured !== true || cadence !== 30
        || input.coverageRealTime !== true
      ? ("timing_mismatch" as const)
    : input.case4Winner !== "unknown"
      ? ("case4_winner_claimed" as const)
    : charges !== 1 || input.case5Delivery !== "unknown"
      ? ("case5_mismatch" as const)
    : input.notSettledMode !== "offline_rehearsal_only"
      ? ("not_settled_overclaimed" as const)
    : ("rows_as_agreed" as const);
  return { state, cadence_seconds: cadence, case4_winner: "unknown" as const,
    case5_charges: charges, case5_delivery: "unknown" as const,
    not_settled: "offline_rehearsal_only" as const,
    plainLabel: state === "rows_as_agreed"
      ? "Retry-After is honoured on a 30-second cadence with coverage in real time. Case 4's winner stays unknown, case 5 charges once beside unknown delivery, and not_settled is offline rehearsal only until live."
      : state === "case4_winner_claimed"
        ? "Case 4 has no proven winner; claiming one would overstate the evidence."
        : state === "not_settled_overclaimed"
          ? "not_settled is offline-rehearsal-only until the live run proves it."
          : "The verify402 run rows do not match what was agreed, or could not be checked. The mismatch prints; it is not tuned away." };
}

/** Dec 21 1OF1Research: a cap claim needs its unit, denominator,
 * and binding description printed; any missing = unknown. */
export function judgeCapDenominator(input: {
  capUnit?: unknown; denominator?: unknown;
  bindingDescription?: unknown; capValue?: unknown;
}) {
  const unit = namedOrUnknown(input.capUnit);
  const denom = typeof input.denominator === "number"
    && Number.isFinite(input.denominator) && input.denominator > 0
    ? input.denominator : null;
  const binding = namedOrUnknown(input.bindingDescription);
  const value = typeof input.capValue === "number"
    && Number.isFinite(input.capValue) && input.capValue >= 0
    ? input.capValue : null;
  const state = unit === "unknown" || denom === null
      || binding === "unknown" || value === null
    ? ("unknown" as const) : ("cap_printed_with_denominator" as const);
  return { state, cap_unit: unit, denominator: denom,
    binding_description: binding, cap_value: value,
    plainLabel: state === "cap_printed_with_denominator"
      ? `The cap prints with its unit (${unit}), denominator (${denom}), and what it binds, so the number can be checked instead of trusted.`
      : "A cap without its unit, denominator, and binding description cannot be checked, so it reads unknown." };
}

/** Dec 21 tonydzi: hook firing is not tool execution. Three
 * states stay separate, keyed by tool_call_id; cancellation
 * outcome unknown unless proven. */
export function judgeHookExecution(input: {
  toolCallId?: unknown; hookFired?: unknown;
  toolExecuted?: unknown; cancellationProven?: unknown;
}) {
  const id = namedOrUnknown(input.toolCallId);
  const bools = [input.hookFired, input.toolExecuted,
    input.cancellationProven];
  const state = id === "unknown"
      || bools.some((b) => typeof b !== "boolean")
      || (input.toolExecuted === true && input.hookFired !== true)
    ? ("unknown" as const)
    : input.toolExecuted === true ? ("executed" as const)
    : input.hookFired === true
      ? (input.cancellationProven === true
          ? ("hook_fired_cancelled_proven" as const)
          : ("hook_fired_execution_unknown" as const))
    : ("not_fired" as const);
  return { state, tool_call_id: id,
    hook_fired: input.hookFired === true,
    tool_executed: state === "executed",
    cancellation: input.cancellationProven === true
      ? ("proven" as const) : ("unknown" as const),
    plainLabel: state === "executed"
      ? `For tool call ${id}, the hook fired and the tool actually executed. Those are separate facts, both shown.`
      : state === "hook_fired_execution_unknown"
        ? `For tool call ${id}, the hook fired but execution is unknown. A hook firing never proves the tool ran, and cancellation is unknown unless proven.`
        : state === "hook_fired_cancelled_proven"
          ? `For tool call ${id}, the hook fired and cancellation is proven; the tool did not execute.`
          : state === "not_fired"
            ? `For tool call ${id}, the hook did not fire.`
            : "We couldn't check the hook or execution state for this tool call, so neither is claimed." };
}

/** Dec 21 Salah: deletion is complete only after backups expire
 * or are purged; live deletion alone is pending, never complete. */
export function judgeDeletionComplete(input: {
  liveDeleted?: unknown; backupsExpired?: unknown;
  backupsPurged?: unknown; deletionRecorded?: unknown;
}) {
  const bools = [input.liveDeleted, input.backupsExpired,
    input.backupsPurged, input.deletionRecorded];
  const backupsDone = input.backupsExpired === true
    || input.backupsPurged === true;
  const state = bools.some((b) => typeof b !== "boolean")
    ? ("unknown" as const)
    : input.liveDeleted !== true ? ("not_deleted" as const)
    : !backupsDone ? ("deletion_pending_backups" as const)
    : input.deletionRecorded !== true
      ? ("deleted_unrecorded" as const)
    : ("deletion_complete" as const);
  return { state, live_deleted: input.liveDeleted === true,
    backups_done: backupsDone,
    plainLabel: state === "deletion_complete"
      ? "Deletion is complete: the live copy is gone, backups have expired or been purged, and the deletion is on record."
      : state === "deletion_pending_backups"
        ? "The live copy is deleted but backups still hold it, so deletion is pending — never called complete until backups expire or are purged."
        : state === "deleted_unrecorded"
          ? "The copies are gone but the deletion is not on record, so completion cannot be checked."
          : state === "not_deleted"
            ? "This has not been deleted yet."
            : "We couldn't check whether deletion is complete, including backups." };
}

/** Dec 21-22 AP2 #393 taheri: review_binding digest covers exact
 * rendered summary; language_tag and terms_locale separate;
 * integrity and interpretation print as two outputs, never one. */
export function judgeReviewBinding(input: {
  renderedSummaryDigest?: unknown; digestAlg?: unknown;
  languageTag?: unknown; termsLocale?: unknown;
  integrity?: unknown; interpretation?: unknown;
}) {
  const digest = namedOrUnknown(input.renderedSummaryDigest);
  const lang = namedOrUnknown(input.languageTag);
  const terms = namedOrUnknown(input.termsLocale);
  const integrity = ["verified", "mismatch"].includes(input.integrity as string)
    ? (input.integrity as string) : "unknown";
  const interpretation = ["understood", "disputed"].includes(input.interpretation as string)
    ? (input.interpretation as string) : "unknown";
  const state = digest === "unknown" || lang === "unknown"
      || terms === "unknown" || input.digestAlg !== "sha-256"
      || integrity === "unknown" || interpretation === "unknown"
    ? ("unknown" as const)
    : integrity === "mismatch" ? ("integrity_mismatch" as const)
    : interpretation === "disputed"
      ? ("verified_but_disputed" as const)
    : ("verified_and_understood" as const);
  return { state,
    review_binding: { rendered_summary_digest:
        { alg: "sha-256" as const, value: digest },
      language_tag: lang, terms_locale: terms },
    integrity, interpretation, collapsed_pass: false as const,
    plainLabel: state === "verified_but_disputed"
      ? `Summary verified beside understanding disputed, in ${lang} under ${terms} terms. The digest proves which summary was committed to; it never proves the buyer understood it, so the two never collapse into one pass.`
      : state === "verified_and_understood"
        ? `The exact rendered summary in ${lang} under ${terms} terms verified, and understanding is not disputed. Integrity and interpretation still print separately.`
        : state === "integrity_mismatch"
          ? "The rendered summary does not match its digest, so integrity fails whatever the interpretation was."
          : "We couldn't check the rendered summary, its language, or its terms, so no pass is claimed." };
}

/** Dec 21 agent-framework #10782: exact-payload approval and
 * policy-range approval are different grants; a range approval
 * never proves the exact payload was approved. */
export function judgeExactPayloadApproval(input: {
  approvalKind?: unknown; payloadDigest?: unknown;
  approvedDigest?: unknown; withinPolicyRange?: unknown;
}) {
  const kind = ["exact_payload", "policy_range"].includes(input.approvalKind as string)
    ? (input.approvalKind as string) : "unknown";
  const payload = namedOrUnknown(input.payloadDigest);
  const approved = namedOrUnknown(input.approvedDigest);
  const state = kind === "unknown" || payload === "unknown"
      || typeof input.withinPolicyRange !== "boolean"
      || (kind === "exact_payload" && approved === "unknown")
    ? ("unknown" as const)
    : kind === "exact_payload"
      ? (payload === approved ? ("exact_payload_approved" as const)
          : ("payload_not_the_approved_one" as const))
    : input.withinPolicyRange === true
      ? ("within_range_not_exact_approved" as const)
      : ("outside_policy_range" as const);
  return { state, approval_kind: kind,
    exact_payload_approved: state === "exact_payload_approved",
    plainLabel: state === "exact_payload_approved"
      ? "The exact payload that ran is the exact payload that was approved."
      : state === "within_range_not_exact_approved"
        ? "This payload sits inside an approved policy range, but nobody approved this exact payload. A range approval never reads as exact approval."
        : state === "payload_not_the_approved_one"
          ? "The payload that ran is not the payload that was approved."
          : state === "outside_policy_range"
            ? "This payload falls outside the approved policy range."
            : "We couldn't check what kind of approval this was, so exact approval is not claimed." };
}

/** Dec 22 x402 #4774 ronnikc: verdict, remedy authority, and
 * remedy event print as three rows; repayment is a new payment
 * needing its own authorization; sponsor lookup must be
 * indistinguishable from nonexistent. */
export function judgeRemedyRows(input: {
  verdict?: unknown; remedyAuthority?: unknown;
  remedyEvent?: unknown; repaymentAuthorized?: unknown;
  sponsorLookup?: unknown;
}) {
  const verdict = ["pass", "fail"].includes(input.verdict as string)
    ? (input.verdict as string) : "unknown";
  const authority = ["can_move_held_funds", "can_only_record"]
    .includes(input.remedyAuthority as string)
    ? (input.remedyAuthority as string) : "unknown";
  const event = ["none", "repayment_sent", "refund_from_custody"]
    .includes(input.remedyEvent as string)
    ? (input.remedyEvent as string) : "unknown";
  const lookup = ["indistinguishable_404", "reveals_existence", "reveals_result"]
    .includes(input.sponsorLookup as string)
    ? (input.sponsorLookup as string) : "unknown";
  const state = verdict === "unknown" || authority === "unknown"
      || event === "unknown" || lookup === "unknown"
      || typeof input.repaymentAuthorized !== "boolean"
    ? ("unknown" as const)
    : lookup !== "indistinguishable_404"
      ? ("entitlement_leak" as const)
    : event === "repayment_sent" && input.repaymentAuthorized !== true
      ? ("unauthorized_repayment" as const)
    : event === "refund_from_custody" && authority === "can_only_record"
      ? ("custody_claim_finding" as const)
    : ("three_rows_printed" as const);
  return { state, verdict, remedy_authority: authority,
    remedy_event: event, sponsor_lookup: lookup,
    repayment_is_new_payment: true as const,
    plainLabel: state === "three_rows_printed"
      ? "Verdict, who can repay, and any repayment print as three separate rows. On a direct rail repayment is a new payment needing its own authorization, never a reversal, and a sponsor lookup reveals nothing."
      : state === "entitlement_leak"
        ? "The sponsor lookup reveals the buyer's result exists or its contents. Entitlement isolation fails; that prints as a finding."
        : state === "unauthorized_repayment"
          ? "A repayment was sent without its own authorization. Repayment is a new payment, never an undo."
          : state === "custody_claim_finding"
            ? "A refund from custody was claimed on a rail that holds no funds. That cannot happen here."
            : "We couldn't check the verdict, remedy authority, or remedy event, so none upgrades another." };
}

/** Dec 22 AP2 #386 lumirosh: suspension reversible by issuer,
 * revocation terminal on same mandate; stale list reads unknown
 * with issuer/read times printed. */
export function judgeMandateSuspension(input: {
  transition?: unknown; sameMandateId?: unknown;
  cnfKeyUnchanged?: unknown; expiryUnchanged?: unknown;
  statusEpochAdvanced?: unknown; staleList?: unknown;
}) {
  const transition = ["active_to_suspended", "suspended_to_active",
    "active_to_revoked", "revoked_to_active"]
    .includes(input.transition as string)
    ? (input.transition as string) : "unknown";
  const bools = [input.sameMandateId, input.cnfKeyUnchanged,
    input.expiryUnchanged, input.statusEpochAdvanced, input.staleList];
  const state = transition === "unknown"
      || bools.some((b) => typeof b !== "boolean")
    ? ("unknown" as const)
    : input.staleList === true ? ("stale_list_unknown" as const)
    : transition === "revoked_to_active"
      ? ("revocation_terminal_refused" as const)
    : transition === "suspended_to_active"
        && (input.sameMandateId !== true || input.cnfKeyUnchanged !== true
          || input.expiryUnchanged !== true
          || input.statusEpochAdvanced !== true)
      ? ("reactivation_terms_mismatch" as const)
    : transition === "active_to_suspended"
      ? ("suspended_refused_same_mandate" as const)
    : transition === "active_to_revoked"
      ? ("revoked_terminal" as const)
    : ("reactivated_same_mandate" as const);
  return { state, transition,
    suspension_reversible: true as const,
    revocation_reversible: false as const,
    plainLabel: state === "suspended_refused_same_mandate"
      ? "Suspended: use is refused with reason suspended, same mandate id, no new mandate. Suspension is a status, not a death."
      : state === "reactivated_same_mandate"
        ? "The same mandate works again: key and expiry unchanged, status epoch advanced so stale lists read unknown, never active by default."
        : state === "revoked_terminal" || state === "revocation_terminal_refused"
          ? "Revoked is terminal. Authority returns only under a new mandate, never by flipping the revoked one back."
          : state === "stale_list_unknown"
            ? "This was read from a stale status list, so it reads unknown with the list's issuer time beside the read time, never silently active."
            : state === "reactivation_terms_mismatch"
              ? "Reactivation terms do not match: same mandate, unchanged key and expiry, and an advanced epoch are all required."
              : "We couldn't check this mandate transition, so no status is claimed." };
}

/** Dec 22 EslaM-X: contract split floors platform fee, seller
 * keeps remainder. BigInt string math, no float. */
export function splitTinybars(totalTinybars: unknown) {
  if (typeof totalTinybars !== "string"
      || !/^(0|[1-9][0-9]*)$/.test(totalTinybars)) {
    return { state: "unknown" as const, total: null,
      seller: null, platform: null,
      plainLabel: "We couldn't check this split amount, so no split is claimed." };
  }
  const total = BigInt(totalTinybars);
  const platform = (total * 200n) / 10000n;
  const seller = total - platform;
  return { state: "split" as const, total: total.toString(),
    seller: seller.toString(), platform: platform.toString(),
    plainLabel: `Seller keeps ${seller} tinybars and the platform fee floors to ${platform}. The seller keeps the remainder, including any odd tinybar.` };
}

/** Dec 22 EslaM-X rows: two matches = rail_ambiguous never first
 * pick; missing fee null never 0; not_supplied printed; caller-
 * asserted binding labelled on every view. */
export function judgeRailSplitRows(input: {
  matchingEntries?: unknown; feePresent?: unknown;
  railSplitCheck?: unknown; railBinding?: unknown;
}) {
  const matches = typeof input.matchingEntries === "number"
    && Number.isInteger(input.matchingEntries)
    && input.matchingEntries >= 0 ? input.matchingEntries : null;
  const check = ["supplied", "not_supplied"].includes(input.railSplitCheck as string)
    ? (input.railSplitCheck as string) : "unknown";
  const binding = namedOrUnknown(input.railBinding);
  const state = matches === null || typeof input.feePresent !== "boolean"
      || check === "unknown" || binding === "unknown"
    ? ("unknown" as const)
    : matches > 1 ? ("rail_ambiguous" as const)
    : matches === 0 ? ("no_match" as const)
    : ("single_match" as const);
  return { state, matching_entries: matches,
    fee: input.feePresent === true ? ("present" as const) : null,
    rail_split_check: check, rail_binding: binding,
    first_pick_allowed: false as const,
    plainLabel: state === "rail_ambiguous"
      ? "Two entries match, so this grades rail_ambiguous — never a first pick. A missing fee is null, never zero, and caller-asserted binding prints on every view."
      : state === "single_match"
        ? "One entry matches. Missing fee stays null, an unsupplied split check prints not_supplied, and caller-asserted binding is labelled, never read as the rail attesting intent."
        : state === "no_match"
          ? "No entry matches, so no split is claimed."
          : "We couldn't check the rail split rows, so no match is claimed." };
}

/** Dec 22 routedock: silence after signed header = held unknown,
 * never unpaid. Release only on confirmed absence: coverage past
 * validity AND late settlement ruled out. Never timeout/proxy. */
export function judgeHeldUnknownReservation(input: {
  headerSent?: unknown; responseReceived?: unknown;
  coveragePastValidity?: unknown; lateSettlementRuledOut?: unknown;
  releaseReason?: unknown;
}) {
  const bools = [input.headerSent, input.responseReceived,
    input.coveragePastValidity, input.lateSettlementRuledOut];
  const reason = ["confirmed_absent", "timeout", "proxy_error", "none"]
    .includes(input.releaseReason as string)
    ? (input.releaseReason as string) : "unknown";
  const confirmedAbsent = input.coveragePastValidity === true
    && input.lateSettlementRuledOut === true;
  const state = bools.some((b) => typeof b !== "boolean")
      || reason === "unknown"
    ? ("unknown" as const)
    : input.headerSent !== true ? ("rollback_safe" as const)
    : input.responseReceived === true ? ("response_known" as const)
    : reason === "timeout" || reason === "proxy_error"
      ? ("release_refused_held_unknown" as const)
    : reason === "confirmed_absent" && confirmedAbsent
      ? ("released_confirmed_absent" as const)
    : reason === "confirmed_absent"
      ? ("absence_unproven_held_unknown" as const)
    : ("held_unknown" as const);
  return { state, held_against_cap: state === "held_unknown"
      || state === "release_refused_held_unknown"
      || state === "absence_unproven_held_unknown",
    fresh_sign_allowed: state === "rollback_safe"
      || state === "released_confirmed_absent",
    plainLabel: state === "held_unknown"
      || state === "release_refused_held_unknown"
      || state === "absence_unproven_held_unknown"
      ? "No proof after the signed header left means unknown, not unpaid. The reservation stays held against the cap, labelled unknown, and releases only when coverage past validity and late settlement ruled out both prove absence — never on timeout or a proxy error."
      : state === "released_confirmed_absent"
        ? "Absence is confirmed both ways — coverage past validity and late settlement ruled out — so the reservation releases."
        : state === "rollback_safe"
          ? "The signed header never left, so rollback is safe."
          : state === "response_known"
            ? "A response was received, so this is known, not held unknown."
            : "We couldn't check whether this payment is held unknown, so it is not read as unpaid." };
}

/** Dec 22 Selliksss: before re-signing, client must produce rail
 * evidence about first attempt — balance delta, chain lookup with
 * stated coverage, or explicit unknown holding reservation. A
 * "failed" result message is none of those. Fresh signature does
 * not erase first candidate; duplicate tx id spent even if failed. */
export function judgePreResignEvidence(input: {
  evidenceKind?: unknown; coverageStated?: unknown;
  coveragePastValidity?: unknown; matchingTxFound?: unknown;
  balanceDeltaMatches?: unknown; duplicateTxId?: unknown;
}) {
  const kind = ["balance_delta", "chain_lookup", "explicit_unknown",
    "result_message_failed", "none"].includes(input.evidenceKind as string)
    ? (input.evidenceKind as string) : "unknown";
  const bools = [input.coverageStated, input.coveragePastValidity,
    input.matchingTxFound, input.balanceDeltaMatches,
    input.duplicateTxId];
  const state = kind === "unknown"
      || bools.some((b) => typeof b !== "boolean")
    ? ("unknown" as const)
    : input.duplicateTxId === true ? ("duplicate_tx_id_spent" as const)
    : kind === "result_message_failed" || kind === "none"
      ? ("resign_refused_no_rail_evidence" as const)
    : kind === "explicit_unknown" ? ("held_unknown_no_resign" as const)
    : kind === "balance_delta" && input.balanceDeltaMatches === true
      ? ("landed_no_resign" as const)
    : kind === "chain_lookup" && input.matchingTxFound === true
      ? ("landed_no_resign" as const)
    : kind === "chain_lookup"
        && (input.coverageStated !== true
          || input.coveragePastValidity !== true)
      ? ("held_unknown_no_resign" as const)
    : ("never_landed_resign_allowed" as const);
  return { state, evidence_kind: kind,
    resign_allowed: state === "never_landed_resign_allowed",
    reservation_held: state === "held_unknown_no_resign"
      || state === "resign_refused_no_rail_evidence",
    plainLabel: state === "never_landed_resign_allowed"
      ? "Rail evidence proves the first attempt never landed — coverage past its validity window, no matching transaction — so a fresh signature is allowed."
      : state === "landed_no_resign"
        ? "The first payment landed on the rail. Re-signing would be a second payment, so it is refused."
        : state === "duplicate_tx_id_spent"
          ? "A duplicate transaction ID is spent even if it failed, so this cannot be re-signed as the same payment."
          : state === "unknown"
            ? "We couldn't check the pre-re-sign evidence, so no re-sign is claimed safe."
            : "Before re-signing, check the rail itself: balance delta, chain lookup with stated coverage, or hold as unknown. A result message saying failed is not evidence, and a fresh signature does not erase the first attempt." };
}

/** Dec 22 Fizzl13: settlement proof != delivery entitlement.
 * Recovery binds to signed payment + payment-identifier pair,
 * never tx hash alone (public = bearer token). Mismatched pair
 * refuses fail-closed and indistinguishably. */
export function judgeRecoveryEntitlement(input: {
  settlementProven?: unknown; signedPaymentMatches?: unknown;
  paymentIdentifierMatches?: unknown; txHashOnly?: unknown;
  foreignOwner?: unknown;
}) {
  const bools = [input.settlementProven, input.signedPaymentMatches,
    input.paymentIdentifierMatches, input.txHashOnly,
    input.foreignOwner];
  const state = bools.some((b) => typeof b !== "boolean")
    ? ("unknown" as const)
    : input.txHashOnly === true
      ? ("hash_only_refused_bearer_token" as const)
    : input.foreignOwner === true
      ? ("entitlement_refused_indistinguishable" as const)
    : input.signedPaymentMatches !== true
        || input.paymentIdentifierMatches !== true
      ? ("pair_mismatch_refused" as const)
    : input.settlementProven !== true
      ? ("entitlement_without_settlement_unproven" as const)
    : ("recovery_entitled" as const);
  return { state,
    settlement_proven: input.settlementProven === true,
    delivery_entitled: state === "recovery_entitled",
    refusal_indistinguishable: state !== "recovery_entitled"
      && state !== "unknown",
    plainLabel: state === "recovery_entitled"
      ? "Settlement is proven and recovery binds to the signed payment plus payment identifier together, so the buyer may recover the delivery."
      : state === "hash_only_refused_bearer_token"
        ? "A transaction hash alone never recovers delivery — it is public on chain, so treating it as entitlement turns a receipt into a bearer token."
        : state === "unknown"
          ? "We couldn't check recovery entitlement, so no delivery is claimed."
          : "Proving a payment settled is not proving who may recover the delivery. A mismatched signed-payment and identifier pair, or a foreign owner, refuses fail-closed and indistinguishably." };
}

/** Dec 22 Selliksss: graded retries begin at first terminal
 * answer. Earlier 409 in-progress attempts are recorded/counted
 * with timestamps beside graded row, never graded, and adapter
 * must not warm server to terminal before case starts. In-progress
 * past signed validity window is contradicted by rail coverage. */
export function judgeGradedRetries(input: {
  attempts?: unknown; adapterWarmedToTerminal?: unknown;
  validityWindowMs?: unknown;
}) {
  const attempts = Array.isArray(input.attempts) ? input.attempts : null;
  const valid = attempts !== null && attempts.length > 0
    && attempts.every((a) => a !== null && typeof a === "object"
      && Number.isInteger((a as { status?: unknown }).status)
      && Number.isFinite((a as { atMs?: unknown }).atMs))
    && typeof input.adapterWarmedToTerminal === "boolean"
    && (input.validityWindowMs === undefined
      || (Number.isFinite(input.validityWindowMs)
        && (input.validityWindowMs as number) >= 0));
  if (!valid) return { state: "unknown" as const,
    graded_from_index: null, in_progress_count: null,
    in_progress_duration_ms: null, in_progress_timestamps_ms: [],
    plainLabel: "We couldn't check which attempt grading starts at, so no graded result is claimed." };
  const rows = attempts as { status: number; atMs: number }[];
  const terminalIndex = rows.findIndex((a) => a.status !== 409);
  const inProgress = terminalIndex === -1 ? rows
    : rows.slice(0, terminalIndex);
  const duration = inProgress.length > 0 && terminalIndex !== -1
    ? rows[terminalIndex].atMs - inProgress[0].atMs : null;
  const pastValidity = duration !== null
    && typeof input.validityWindowMs === "number"
    && duration > input.validityWindowMs;
  const state = input.adapterWarmedToTerminal === true
    ? ("manufactured_terminal_state" as const)
    : terminalIndex === -1 ? ("no_terminal_answer_yet" as const)
    : pastValidity ? ("in_progress_past_validity" as const)
    : ("graded_from_first_terminal" as const);
  return { state,
    graded_from_index: terminalIndex === -1 ? null : terminalIndex,
    first_terminal_status: terminalIndex === -1 ? null
      : rows[terminalIndex].status,
    in_progress_count: inProgress.length,
    in_progress_duration_ms: duration,
    in_progress_timestamps_ms: inProgress.map((a) => a.atMs),
    in_progress_graded: false,
    plainLabel: state === "graded_from_first_terminal"
      ? "Grading starts at the first final answer. Earlier still-working waits are counted and printed beside the result, so a slow server cannot grade the same as a fast one."
      : state === "manufactured_terminal_state"
        ? "The adapter warmed the server to a final answer before grading, manufacturing the state it measures, so the graded row is not trusted."
        : state === "in_progress_past_validity"
          ? "Still-working lasted past the signed validity window; rail coverage can contradict that claim, and the wait prints beside the graded row."
          : "No final answer yet, so grading has not started and earlier waits are recorded, not graded." };
}
