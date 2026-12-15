/**
 * Key-safety Dec14 (Lab-polished): signing sheet, domain/nonce/expiry
 * binding, scoped sessions + step-up, CSP guard, hashed codes,
 * AI-vs-signed log, threat model/kill-switch, education line.
 * Pure helpers, branch-only. Core fact: signing many times does NOT
 * reveal a private key — key never leaves wallet, no server key ever.
 * January gate: wire into sign/session/agent routes + CSP audit.
 */

// 1. Human-readable signing sheet: never blind-sign a hash.
export type SignPurpose =
  | "sign-in" | "claim" | "tip" | "purchase" | "listing"
  | "payout-change" | "delegation" | "post";
export interface SigningSheet {
  domain: string; purpose: SignPurpose; account: string;
  nonce: string; issuedAtMs: number; expiresAtMs: number;
  amount?: string; recipient?: string; movesFunds: boolean;
  plainText: string;
}
export const EDUCATION_LINE =
  "Signing never reveals your key. Only approve what you can read. We never ask for your seed phrase.";
export function buildSigningSheet(input: Omit<SigningSheet, "plainText" | "movesFunds">): SigningSheet {
  const movesFunds = ["tip", "purchase"].includes(input.purpose);
  const what = movesFunds
    ? `Pay ${input.amount ?? "?"} to ${input.recipient ?? "?"}`
    : `Authorize ${input.purpose} (no funds move)`;
  return {
    ...input, movesFunds,
    plainText: `${what} on ${input.domain} as ${input.account}. ` +
      `Expires ${new Date(input.expiresAtMs).toISOString()}. ${EDUCATION_LINE}`,
  };
}
export function sheetHash(sheet: SigningSheet): string {
  // Deterministic tamper-evidence for helpers; production recomputes
  // sha256 server-side before anchoring (same note as lab-missed).
  const s = [sheet.domain, sheet.purpose, sheet.account, sheet.nonce,
    sheet.issuedAtMs, sheet.expiresAtMs, sheet.amount ?? "",
    sheet.recipient ?? ""].join("|");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `sheet-${h.toString(16)}`;
}

// 2. Domain+purpose+nonce+expiry binding; replay/cross-domain rejected.
export function verifySigningSheet(input: {
  sheet: SigningSheet; expectedDomain: string; expectedPurpose: SignPurpose;
  nowMs: number; usedNonces: ReadonlySet<string>;
}): { ok: boolean; reason: string | null } {
  const { sheet } = input;
  if (sheet.domain !== input.expectedDomain) return { ok: false, reason: "wrong domain" };
  if (sheet.purpose !== input.expectedPurpose) return { ok: false, reason: "wrong purpose" };
  if (!sheet.nonce || sheet.nonce.length < 16) return { ok: false, reason: "nonce too short" };
  if (input.usedNonces.has(sheet.nonce)) return { ok: false, reason: "nonce replay" };
  if (sheet.expiresAtMs <= sheet.issuedAtMs) return { ok: false, reason: "inverted window" };
  if (sheet.issuedAtMs > input.nowMs + 60_000) return { ok: false, reason: "issued in future" };
  if (input.nowMs > sheet.expiresAtMs) return { ok: false, reason: "expired" };
  // Trick-sign: displayed text + funds flag must recompute from signed fields.
  const rebuilt = buildSigningSheet(sheet);
  if (rebuilt.plainText !== sheet.plainText || rebuilt.movesFunds !== sheet.movesFunds)
    return { ok: false, reason: "sheet text does not match signed fields" };
  if (/[\u0000-\u001f\u007f]/.test([sheet.domain, sheet.account, sheet.amount ?? "", sheet.recipient ?? ""].join("")))
    return { ok: false, reason: "control characters in sheet fields" };
  if (sheet.expiresAtMs - sheet.issuedAtMs > 5 * 60_000)
    return { ok: false, reason: "window too long (max 5m)" };
  if (rebuilt.movesFunds && (!sheet.amount || !sheet.recipient))
    return { ok: false, reason: "funds sheet must name amount+recipient" };
  return { ok: true, reason: null };
}

// 3. Scoped sessions + step-up: session never moves money.
export type Scope = "read_profile" | "free_door" | "post" | "x402_forward";
export interface Session {
  account: string; deviceHash: string; scopes: Scope[];
  issuedAtMs: number; expiresAtMs: number; revoked: boolean;
}
const STEP_UP: SignPurpose[] = ["tip", "purchase", "payout-change", "delegation", "claim", "listing", "sign-in"];
export function sessionDecision(input: {
  session: Session; deviceHash: string; nowMs: number;
  action: SignPurpose | "read" | "post";
}): { allow: boolean; stepUp: boolean; reason: string | null } {
  const s = input.session;
  if (s.revoked) return { allow: false, stepUp: false, reason: "session revoked" };
  if (input.nowMs > s.expiresAtMs) return { allow: false, stepUp: false, reason: "session expired" };
  if (s.deviceHash !== input.deviceHash)
    return { allow: false, stepUp: true, reason: "new device: step-up signature required" };
  if (STEP_UP.includes(input.action as SignPurpose))
    return { allow: false, stepUp: true, reason: "money/identity action needs fresh wallet signature" };
  if (input.action === "read" && !s.scopes.includes("read_profile") && !s.scopes.includes("free_door"))
    return { allow: false, stepUp: false, reason: "scope missing: read" };
  if (input.action === "post" && !s.scopes.includes("post") && !s.scopes.includes("free_door"))
    return { allow: false, stepUp: false, reason: "scope missing: post" };
  return { allow: true, stepUp: false, reason: null };
}

// 4. CSP guard: strict, no unsafe-inline/eval, no third-party on money pages.
export function cspDecision(input: {
  csp: string; page: "sign-in" | "checkout" | "claim" | "public";
  thirdPartyScripts: string[];
}): { ok: boolean; violations: string[] } {
  const v: string[] = [];
  if (/unsafe-inline/.test(input.csp)) v.push("unsafe-inline present");
  if (/unsafe-eval/.test(input.csp)) v.push("unsafe-eval present");
  if (!/frame-ancestors/.test(input.csp)) v.push("frame-ancestors missing");
  if (/frame-ancestors[^;]*\*/.test(input.csp)) v.push("frame-ancestors wildcard (clickjacking)");
  if (input.page !== "public" && /(default-src|script-src)[^;]*(\*|data:)/.test(input.csp))
    v.push("wildcard/data: script source on money page");
  if (input.page !== "public" && input.thirdPartyScripts.length)
    v.push(`third-party scripts on ${input.page}: ${input.thirdPartyScripts.join(",")}`);
  return { ok: v.length === 0, violations: v };
}

// 5. Hashed codes: salted hash only, single-use, short TTL, never in URL/log.
export function codeRecord(input: { code: string; salt: string; nowMs: number; ttlMs?: number }) {
  let h = 5381; const s = `${input.salt}:${input.code}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return { hash: `code-${h.toString(16)}`, expiresAtMs: input.nowMs + Math.min(Math.max(input.ttlMs ?? 15 * 60_000, 0), 15 * 60_000), used: false };
}
export function codeDecision(input: {
  record: { hash: string; expiresAtMs: number; used: boolean };
  presentedHash: string; nowMs: number; inUrl: boolean;
}): { ok: boolean; reason: string | null } {
  if (input.inUrl) return { ok: false, reason: "codes never travel in URLs" };
  if (input.record.used) return { ok: false, reason: "code already used" };
  if (input.nowMs > input.record.expiresAtMs) return { ok: false, reason: "code expired" };
  if (input.presentedHash !== input.record.hash) return { ok: false, reason: "code mismatch" };
  return { ok: true, reason: null };
}
export function redactSecrets(text: string): string {
  return text
    .replace(/authorization:\s*bearer\s+[^\s]+/gi, "Authorization: Bearer [redacted]")
    .replace(/(token|code|secret|signature)=[^\s&]+/gi, "$1=[redacted]")
    .replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, "[claim-code]");
}

// 6. AI-vs-signed log: AI proposes, human confirms; mismatch flagged.
export interface ProposalLog {
  proposalId: string; proposedBy: "ai" | "human"; purpose: SignPurpose;
  amount?: string; recipient?: string; sheetHash: string;
  signedSheetHash: string | null; humanConfirmed: boolean;
}
export function proposalDecision(log: ProposalLog): { ok: boolean; reason: string | null } {
  if (log.proposedBy === "ai" && !log.humanConfirmed)
    return { ok: false, reason: "AI proposal needs human confirmation" };
  if (log.signedSheetHash !== null && log.signedSheetHash !== log.sheetHash)
    return { ok: false, reason: "signed sheet differs from proposal: investigate" };
  return { ok: true, reason: null };
}

// 7. Threat model + kill-switch.
export const THREAT_MODEL = {
  defends: ["trick-signing", "replay", "cross-domain signature reuse",
    "session theft", "third-party script injection", "unbounded agent key",
    "claim-code leakage"],
  notDefendingV1: ["compromised user device/wallet itself",
    "user approving a readable sheet they did not read",
    "Hedera network-level attacks"],
  education: EDUCATION_LINE,
} as const;
export function killSwitchDecision(input: {
  flow: SignPurpose | "free_door"; disabledFlows: ReadonlySet<string>;
  abuseRatePct: number;
}): { allow: boolean; reason: string | null } {
  if (input.disabledFlows.has(input.flow))
    return { allow: false, reason: `kill-switch: ${input.flow} disabled, reads stay up` };
  if (!Number.isFinite(input.abuseRatePct) && input.flow !== "free_door")
    return { allow: false, reason: "abuse data invalid: money flow fail-closed, human review" };
  if (input.abuseRatePct >= 25 && input.flow !== "free_door")
    return { allow: false, reason: "abuse rate >=25%: auto-disable money flow, human review" };
  return { allow: true, reason: null };
}
