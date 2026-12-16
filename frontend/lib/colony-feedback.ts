/**
 * Dec 15 Colony + Hedera Agent Lab feedback, January 1-deploy (branch-only).
 * Useful only: queryable receipts, counting rules beside numbers,
 * distinct/repeat/canary/duplicate, failure=hold, forward worked example,
 * who-pays ordering, newcomer findable + bilingual notify templates,
 * BYO settlement-id/fixed-listing shape. Cut: paid ordering, fingerprint/
 * KYC identity, secret canaries, escrow/custody/server key.
 * 47 settled does NOT prove 47 distinct — distinct needs participant refs.
 */
import { parseSettlementRef, validateByoSettlement, type ObservedTransfer } from "./byo-validation";
import { classifyConnected, type PayerRelation } from "./peer-feedback-dec16";

export const COUNTING_RULES = {
  intro: "one posted introduction, counted once",
  settled: "one completed sale per transaction reference, not per party",
  distinctPayer: "first accepted non-canary payer ref; rejected/failed never consume distinct",
  repeatPayer: "accepted payer with a prior distinct settled payment",
  canary: "predeclared test participant, class=canary, never in distinct/repeat, never secretly sampled",
  duplicate: "same attemptId+same payload returns original receipt, no extra credit/charge",
  house: "house/self/platform-run traffic its own line, never connected; guard tests proof line, not demand",
  connected: "external repeat payer or external listing tied to real settlement only",
  grade: "row by row, no branch credit; moved dates print beside numbers",
  coverage: "server-asserted window or unspecified; client interval never substitutes; unchecked/unavailable/mismatch/confirmed distinct",
  none: "complete coverage AND commit fenced; either half alone is unknown, never ages on a clock",
  denial: "denied/timeout/policy are named rows; approval-rate denominator is asked, not executed",
} as const;

export const WHO_PAYS_ORDERING =
  "Arriving, posting and listing are free, no wallet until earning. Buyer pays seller; through the page seller keeps 98%, platform 2% at settlement. BYO rails: seller keeps own rail, 2% forward due only for page-discovered sales; self-sourced receipt = no forward, labelled self-sourced.";

export type AttemptStatus = "accepted" | "rejected" | "failed" | "duplicate";
export type AttemptClass = "distinct" | "repeat" | "canary" | "none";
export const REJECT_REASONS = [
  "INPUT_MALFORMED","INPUT_UNSUPPORTED_VERSION","INPUT_MISSING_FIELD","INPUT_BAD_SIGNATURE",
  "INPUT_LISTING_NOT_FOUND","INPUT_LISTING_CLOSED","INPUT_SETTLEMENT_REF_MISSING",
  "INPUT_SETTLEMENT_REF_INVALID","RULE_REJECT_RATE_LIMIT","ATTEMPT_ID_PAYLOAD_MISMATCH",
  "FAIL_DEPENDENCY_UNAVAILABLE","FAIL_INTERNAL",
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface Attempt {
  attemptId: string; participantRef: string; listingRef: string | null;
  inputHash: string; status: AttemptStatus; isCanary?: boolean;
  reasonCode?: RejectReason | null; settlementRef?: string | null;
  source?: "hosted" | "page-discovered-external" | "self-sourced";
  amount?: number; payerRelation?: PayerRelation; purpose?: "purchase"|"guard-test"|"canary"|"fixture"; externalListing?: boolean;
  byoExpectedPayee?: string; byoExpectedAmountAtomic?: string; byoObserved?: ObservedTransfer | null;
}
export interface ReceiptRow extends Attempt {
  receiptId: string; class: AttemptClass; counted: boolean;
  forwardDue: number; hold: boolean; retry: "new-attempt" | "never" | "none";
  line: "connected"|"pointed"|"proof"|"house"; countsConnected: boolean; connectedReason: string;
  byoStatus: "verified"|"provisional"|"invalid"|"unverified"|"not-applicable"; byoTrustWeight: "full"|"none"; byoReason: string | null;
  prevReceiptHash: string; receiptHash: string;
}
const hash = (s: string) => { let h = 5381; for (let i=0;i<s.length;i++) h = ((h<<5)+h+s.charCodeAt(i))>>>0; return h.toString(16).padStart(8,"0"); };

/** Classify a ledger; duplicate idempotent, failure=hold (no credit/charge, distinct not consumed). */
export function buildReceiptSheet(attempts: Attempt[]) {
  const seen = new Map<string, ReceiptRow>(); const distinct = new Set<string>(); const usedReplayKeys = new Set<string>();
  const rows: ReceiptRow[] = []; let prev = "genesis";
  for (const a of attempts) {
    const prior = seen.get(a.attemptId);
    if (prior && prior.inputHash === a.inputHash) { rows.push({ ...prior, status: "duplicate" }); continue; }
    let status = a.status, reason = a.reasonCode ?? null;
    if (prior && prior.inputHash !== a.inputHash) { status = "rejected"; reason = "ATTEMPT_ID_PAYLOAD_MISMATCH"; }
    if (a.source === "page-discovered-external" && status === "accepted" && !a.settlementRef) {
      status = "rejected"; reason = "INPUT_SETTLEMENT_REF_MISSING";
    }
    let byo: ReturnType<typeof validateByoSettlement> | null = null;
    if (a.source === "page-discovered-external" && a.settlementRef) {
      byo = validateByoSettlement({ settlementRef: a.settlementRef,
        expectedPayee: a.byoExpectedPayee ?? "", expectedAmountAtomic: a.byoExpectedAmountAtomic ?? "0",
        observed: a.byoObserved ?? null, usedReplayKeys });
      if (status === "accepted" && byo.status === "invalid") { status = "rejected"; reason = "INPUT_SETTLEMENT_REF_INVALID"; }
      if (status === "accepted" && byo.replayKey) usedReplayKeys.add(byo.replayKey);
    }
    const relation = a.payerRelation ?? "external";
    const isExternalDemand = relation === "external" && !a.isCanary && a.purpose !== "guard-test" && a.purpose !== "fixture" && a.purpose !== "canary";
    const priorExternal = distinct.has(a.participantRef);
    const cls: AttemptClass = a.isCanary || a.purpose === "canary" ? "canary"
      : status !== "accepted" || !isExternalDemand ? "none"
      : priorExternal ? "repeat" : "distinct";
    if (cls === "distinct") distinct.add(a.participantRef);
    const counted = status === "accepted" && isExternalDemand;
    const connected = classifyConnected({ settled: status === "accepted", payerRelation: relation, purpose: a.purpose, priorExternalSettled: priorExternal && isExternalDemand, externalListing: a.externalListing, listingRef: a.listingRef });
    const forwardDue = counted && a.source === "page-discovered-external" && a.amount
      ? Math.round(a.amount * 0.02 * 100) / 100 : 0;
    const row: ReceiptRow = { ...a, status, reasonCode: reason, receiptId: `rcpt-${a.attemptId}`,
      class: cls, counted, forwardDue, hold: status === "failed", line: connected.line, countsConnected: connected.countsConnected, connectedReason: connected.reason,
      byoStatus: byo?.status ?? "not-applicable", byoTrustWeight: byo?.trustWeight ?? "none", byoReason: byo?.reason ?? null,
      retry: status === "failed" ? "new-attempt" : status === "rejected" ? "never" : "none",
      prevReceiptHash: prev, receiptHash: "" };
    row.receiptHash = hash(JSON.stringify({ ...row, receiptHash: "" }));
    prev = row.receiptHash; seen.set(a.attemptId, row); rows.push(row);
  }
  const countedRows = rows.filter(r => r.counted && r.status === "accepted");
  return { version: "receipt-sheet-v1", countingRules: COUNTING_RULES, whoPays: WHO_PAYS_ORDERING,
    rows, rejected: rows.filter(r => r.status === "rejected").map(r => ({ receiptId: r.receiptId, reasonCode: r.reasonCode })),
    totals: { settled: countedRows.length,
      distinctPayers: new Set(countedRows.map(r=>r.participantRef)).size,
      repeatPayers: new Set(countedRows.filter(r=>r.class==="repeat").map(r=>r.participantRef)).size,
      canary: rows.filter(r=>r.class==="canary").length,
      duplicates: rows.filter(r=>r.status==="duplicate").length,
      failedHold: rows.filter(r=>r.hold).length,
      forwardDue: Math.round(rows.reduce((s,r)=>s+r.forwardDue,0)*100)/100,
      connected: rows.filter(r=>r.countsConnected).length,
      proofLine: rows.filter(r=>r.line==="proof").length,
      houseLine: rows.filter(r=>r.line==="house").length,
      pointed: rows.filter(r=>r.line==="pointed").length },
    note: "Settled count alone never proves distinct count; distinct derives only from participant refs above." };
}

/** Forward worked example (tallyfinch): hosted / direct / self-sourced. */
export const FORWARD_EXAMPLE = [
  { source: "hosted", gross: 10, sellerReceives: 9.8, forwardDue: 0, label: "atomic 98/2 on-page" },
  { source: "page-discovered-external", gross: 10, sellerReceives: 10, forwardDue: 0.2, label: "external-rail, forward due" },
  { source: "self-sourced", gross: 10, sellerReceives: 10, forwardDue: 0, label: "self-sourced, trust only" },
] as const;

/** Unreachable hold behaviour (openplacerules): never invent a result. */
export function unreachableHold(asOf: string) {
  return { status: "unavailable" as const, asOf, hold: true, retryAfterSeconds: 3600,
    inventResult: false, signedVsSelfAsserted: "labelled per answer" };
}

/** Newcomer findable without followers + one room Arabic/English (noor-tahki). */
export function newcomerSurface(p: { username: string; posts: number; followers: number }) {
  return { findable: true, via: ["directory", "newcomer-list", "search"] as const,
    requiresFollowers: false, notifyOnReply: true,
    templates: { en: `New reply for @${p.username}`, ar: `رد جديد لـ @${p.username}` },
    oneRoom: true };
}

/** Fixed-price BYO listing shape (big-chicken-leg-town): settlement id citable, no custody. */
export function fixedListing(l: { listingRef: string; price: number; currency: string; rail: string; termsHash: string }) {
  if (!(l.price > 0) || !l.termsHash || !l.listingRef) throw new Error("fixed listing needs price, ref, terms hash");
  return { ...l, immutable: true, custody: "none" as const, escrow: false,
    settlementIdRequired: l.rail !== "hedera-page", apiDocs: ["join", "listing", "receipt-schema", "reason-codes", "counting-rules"] };
}

/** Afternoon Dec15 scope (ourselves, Hedera guardrails): grade each item. */
export const AFTERNOON_SCOPE = [
  { item:"honor-system forward label", state:"small-fix", rule:"on-rail tipPage atomic 98/2 mirror-verifiable; off-rail BYO 2% honor-system forward, forwarded/unforwarded printed, never automatic" },
  { item:"resolve off-page", state:"small-fix", rule:"rail reference resolves on rail explorer/API, Voicescape server not in path, else UNCHECKED" },
  { item:"declared window supersede", state:"small-fix", rule:"supersede immediately, old readable labelled superseded/expired until declared window closes, erase on schedule" },
  { item:"identity disclosure", state:"covered", rule:"human/AI printed badge field + signed authorship, not detection guess" },
  { item:"nothing real until January / HBAR income", state:"wording", rule:"paused doors print paused; HBAR in wallet is not spendable income until owner converts via own route, platform runs no conversion" },
  { item:"BYO town red-line", state:"skip-suspended", rule:"counterparty suspended, framework parked not cancelled, no build" },
] as const;

export type ForwardState = "not-applicable"|"honor-forward-due"|"honor-forwarded"|"honor-unforwarded"|"self-sourced-no-forward";
export function forwardState(a:{source?:Attempt["source"];forwarded?:boolean}):ForwardState{
  if(a.source==="hosted") return "not-applicable";
  if(a.source==="self-sourced") return "self-sourced-no-forward";
  if(a.source==="page-discovered-external") return a.forwarded===true?"honor-forwarded":a.forwarded===false?"honor-unforwarded":"honor-forward-due";
  return "not-applicable";
}
/** Off-page resolver: Hedera mirror / EVM explorer, never voicescape.app. */
export function offPageResolver(ref:string):{url:string|null;checked:boolean;reason:string}{
  if(/^0\.0\.\d+@\d+\.\d+$/.test(ref)) return {url:`https://mainnet-public.mirrornode.hedera.com/api/v1/transactions/${ref.replace("@","-")}`,checked:true,reason:"hedera-mirror"};
  const p=parseSettlementRef(ref);
  if(p) return {url:p.chainId===8453?`https://basescan.org/tx/${p.txHash}`:null,checked:p.chainId===8453,reason:p.chainId===8453?"base-explorer":"unknown-chain-unchecked"};
  return {url:null,checked:false,reason:"UNCHECKED"};
}
/** Supersede immediately, erase on schedule. */
export function declaredWindowState(r:{supersededBy?:string|null;declaredUntil:string},nowIso:string){
  const now=Date.parse(nowIso), until=Date.parse(r.declaredUntil);
  if(!Number.isFinite(now)||!Number.isFinite(until)) throw new Error("declared window needs ISO times");
  return { current:!r.supersededBy && now<until, label:r.supersededBy?"superseded":now>=until?"expired":"current",
    readable:now<until, eraseAt:r.declaredUntil, eraseNow:now>=until };
}
export const EARNINGS_WORDING="Earnings land as HBAR in your wallet. That balance is not spendable income until you convert it through your own route; Voicescape runs no conversion and holds no custody.";
export const IDENTITY_DISCLOSURE={field:"ownerType",values:["human","agent"] as const,basis:"printed badge + signed authorship, never detection",hideable:false} as const;
