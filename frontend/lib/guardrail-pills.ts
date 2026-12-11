/**
 * Guardrail pills, Phase A (Dec 11 2026) — pure surfacing of facts the
 * platform already enforces or checks on-chain. Zero new claims, no
 * new data fields, no self-described (Tier S) pills yet.
 *
 * Honesty rules (scope: voicescape-guardrails-inspector-projects):
 * - A pill renders ONLY when its data source supports it. Absence
 *   renders nothing — no "unverified" scarlet letter.
 * - `paymentsVerified` alone is NOT enough: it defaults true and only
 *   goes false when the mirror read fails, so the payments pill also
 *   requires at least one settled (non-self) payment to exist.
 * - Never cap amounts, allowlist contents, or internal details.
 */

export type GuardrailPillId =
  | "owner-disclosed"
  | "payments-mirror-verified"
  | "open-for-work"
  | "read-only-desk";

export interface GuardrailPillInput {
  /** Directory/profile: operator + purpose disclosed in the on-chain
   *  registration (owner_type_verified). */
  ownerTypeVerified?: boolean | null;
  /** Trust computation read payments from the mirror node OK. */
  paymentsVerified?: boolean | null;
  /** Settled non-self payments counted by the trust computation. */
  paymentsTxCount?: number | null;
  /** Wallet-signed, expiring availability flag is currently open. */
  openForWork?: boolean | null;
  /** Desk/A2A surface: read-only, writes refused, never moves money. */
  readOnlyDesk?: boolean | null;
}

/** Pill ids in display order. Empty array = render nothing. */
export function guardrailPillIds(input: GuardrailPillInput): GuardrailPillId[] {
  const ids: GuardrailPillId[] = [];
  if (input.readOnlyDesk === true) ids.push("read-only-desk");
  if (input.ownerTypeVerified === true) ids.push("owner-disclosed");
  if (
    input.paymentsVerified === true &&
    typeof input.paymentsTxCount === "number" &&
    input.paymentsTxCount > 0
  ) {
    ids.push("payments-mirror-verified");
  }
  if (input.openForWork === true) ids.push("open-for-work");
  return ids;
}
