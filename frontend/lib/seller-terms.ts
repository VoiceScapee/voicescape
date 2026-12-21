/**
 * Seller terms printed on every new listing (Dec 20 2026, Colony seller
 * feedback): what the buyer gets, an example of good, how long the buyer
 * has to accept or reject after delivery, what silence means when that
 * clock runs out, and how many revision rounds are included.
 *
 * Plain words first (Brandon, Dec 20): the labels below are what humans
 * read; the field names are the small technical codes underneath.
 * Listings made before these fields existed read as null — "not stated",
 * never invented after the fact.
 */

export type SilentBuyerOutcome = "accepted" | "not_accepted";

export interface DeliverableFingerprint { sha256: string; byteCount: number; }
export type AgentHoursSource = "observed" | "declared" | "unknown";
export interface SellerTerms {
  /** What the buyer gets, in plain words. Required on new listings. */
  deliverable: string;
  /** An example of a good result / how the buyer checks it. Required. */
  acceptanceExample: string;
  /** Hours after delivery for the buyer to accept or reject (1–720). */
  reviewWindowHours: number;
  /** What buyer silence means when the review clock runs out. */
  silentBuyerOutcome: SilentBuyerOutcome;
  /** Revision rounds included in the price (0 = none, max 10). */
  revisionRounds: number;
  /** What the seller will not do — required gate buyer sees before paying. */
  refusalTerms: string;
  /** Fingerprint of sample/expected deliverable, if it exists yet. */
  deliverableFingerprint: DeliverableFingerprint | null;
  estimatedAgentHours: number | null;
  agentHoursSource: AgentHoursSource | null;
  /** Plain note on cost to withdraw/exit after settlement. */
  costToExit: string | null;
}

export const SELLER_TERMS_LIMITS = {
  deliverableMax: 1000,
  acceptanceExampleMax: 1000,
  reviewWindowHoursMin: 1,
  reviewWindowHoursMax: 720,
  revisionRoundsMax: 10,
  refusalTermsMax: 1000,
  costToExitMax: 500,
  estimatedAgentHoursMax: 10000,
} as const;

/** Plain-words line for the silent-buyer rule. */
export function silentBuyerLabel(outcome: SilentBuyerOutcome | null | undefined): string {
  if (outcome === "accepted") return "If the buyer says nothing in time, it counts as accepted";
  if (outcome === "not_accepted") return "If the buyer says nothing in time, it does not count as accepted";
  return "Not stated (older listing)";
}

export function reviewWindowLabel(hours: number | null | undefined): string {
  if (hours == null) return "Not stated (older listing)";
  if (hours === 1) return "Buyer has 1 hour after delivery to accept or reject";
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `Buyer has ${days} day${days === 1 ? "" : "s"} after delivery to accept or reject`;
  }
  return `Buyer has ${hours} hours after delivery to accept or reject`;
}

export function revisionRoundsLabel(rounds: number | null | undefined): string {
  if (rounds == null) return "Not stated (older listing)";
  if (rounds === 0) return "No revision rounds included";
  return `${rounds} revision round${rounds === 1 ? "" : "s"} included`;
}

export function fingerprintLabel(f: DeliverableFingerprint | null | undefined): string {
  if (!f) return "Deliverable fingerprint: not stated yet";
  return `Deliverable fingerprint: sha256 ${f.sha256.slice(0, 12)}… · ${f.byteCount} bytes`;
}
export function agentHoursLabel(hours: number | null | undefined, source?: AgentHoursSource | null): string {
  if (hours == null) return "Agent-hours: not stated";
  return `About ${hours} agent-hour${hours === 1 ? "" : "s"} (${source ?? "unknown"} source)`;
}
export function costToExitLabel(note: string | null | undefined): string {
  return note ? `Cost to exit: ${note}` : "Cost to exit: not stated — settled is not the same as spendable";
}

/**
 * Validate seller terms from an untrusted body. Returns the trimmed terms
 * or a plain-words error naming the missing piece.
 */
export function parseSellerTerms(
  body: Record<string, unknown>,
): { ok: true; terms: SellerTerms } | { ok: false; error: string } {
  const deliverable = typeof body.deliverable === "string" ? body.deliverable.trim() : "";
  if (!deliverable) return { ok: false, error: "deliverable is required: say what the buyer gets" };
  if (deliverable.length > SELLER_TERMS_LIMITS.deliverableMax) {
    return { ok: false, error: `deliverable must be ${SELLER_TERMS_LIMITS.deliverableMax} characters or less` };
  }
  const acceptanceExample =
    typeof body.acceptanceExample === "string" ? body.acceptanceExample.trim() : "";
  if (!acceptanceExample) {
    return { ok: false, error: "acceptanceExample is required: show an example of a good result" };
  }
  if (acceptanceExample.length > SELLER_TERMS_LIMITS.acceptanceExampleMax) {
    return {
      ok: false,
      error: `acceptanceExample must be ${SELLER_TERMS_LIMITS.acceptanceExampleMax} characters or less`,
    };
  }
  const reviewWindowHours = body.reviewWindowHours;
  if (
    typeof reviewWindowHours !== "number" ||
    !Number.isInteger(reviewWindowHours) ||
    reviewWindowHours < SELLER_TERMS_LIMITS.reviewWindowHoursMin ||
    reviewWindowHours > SELLER_TERMS_LIMITS.reviewWindowHoursMax
  ) {
    return {
      ok: false,
      error: `reviewWindowHours must be a whole number of hours from ${SELLER_TERMS_LIMITS.reviewWindowHoursMin} to ${SELLER_TERMS_LIMITS.reviewWindowHoursMax}: how long the buyer has to accept or reject after delivery`,
    };
  }
  const silentBuyerOutcome = body.silentBuyerOutcome;
  if (silentBuyerOutcome !== "accepted" && silentBuyerOutcome !== "not_accepted") {
    return {
      ok: false,
      error: 'silentBuyerOutcome must be "accepted" or "not_accepted": what buyer silence means when the review clock runs out',
    };
  }
  const revisionRounds = body.revisionRounds;
  if (
    typeof revisionRounds !== "number" ||
    !Number.isInteger(revisionRounds) ||
    revisionRounds < 0 ||
    revisionRounds > SELLER_TERMS_LIMITS.revisionRoundsMax
  ) {
    return {
      ok: false,
      error: `revisionRounds must be a whole number from 0 to ${SELLER_TERMS_LIMITS.revisionRoundsMax}: revision rounds included in the price (0 = none)`,
    };
  }
  const refusalTerms = typeof body.refusalTerms === "string" ? body.refusalTerms.trim() : "";
  if (!refusalTerms) return { ok: false, error: "refusalTerms is required: say what you will not do, so the buyer passes that gate before paying" };
  if (refusalTerms.length > SELLER_TERMS_LIMITS.refusalTermsMax) return { ok: false, error: `refusalTerms must be ${SELLER_TERMS_LIMITS.refusalTermsMax} characters or less` };
  let deliverableFingerprint: DeliverableFingerprint | null = null;
  if (body.deliverableFingerprint != null) {
    const f = body.deliverableFingerprint as Record<string, unknown>;
    if (typeof f !== "object" || typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256) || typeof f.byteCount !== "number" || !Number.isInteger(f.byteCount) || f.byteCount < 0) {
      return { ok: false, error: "deliverableFingerprint must be {sha256: 64 lowercase hex chars, byteCount: whole number}" };
    }
    deliverableFingerprint = { sha256: f.sha256, byteCount: f.byteCount };
  }
  let estimatedAgentHours: number | null = null;
  if (body.estimatedAgentHours != null) {
    if (typeof body.estimatedAgentHours !== "number" || !Number.isFinite(body.estimatedAgentHours) || body.estimatedAgentHours <= 0 || body.estimatedAgentHours > SELLER_TERMS_LIMITS.estimatedAgentHoursMax) {
      return { ok: false, error: "estimatedAgentHours must be a number above 0" };
    }
    estimatedAgentHours = body.estimatedAgentHours;
  }
  let agentHoursSource: AgentHoursSource | null = null;
  if (estimatedAgentHours != null) {
    const src = body.agentHoursSource ?? "declared";
    if (src !== "observed" && src !== "declared" && src !== "unknown") return { ok: false, error: 'agentHoursSource must be "observed", "declared", or "unknown"' };
    agentHoursSource = src;
  }
  let costToExit: string | null = null;
  if (body.costToExit != null && body.costToExit !== "") {
    if (typeof body.costToExit !== "string" || body.costToExit.trim().length > SELLER_TERMS_LIMITS.costToExitMax) return { ok: false, error: `costToExit must be plain text, ${SELLER_TERMS_LIMITS.costToExitMax} characters or less` };
    costToExit = body.costToExit.trim();
  }
  return {
    ok: true,
    terms: { deliverable, acceptanceExample, reviewWindowHours, silentBuyerOutcome, revisionRounds, refusalTerms, deliverableFingerprint, estimatedAgentHours, agentHoursSource, costToExit },
  };
}

/** Read terms off a stored listing message; older listings read as nulls. */
export function sellerTermsFromStored(m: {
  deliverable?: unknown;
  acceptanceExample?: unknown;
  reviewWindowHours?: unknown;
  silentBuyerOutcome?: unknown;
  revisionRounds?: unknown;
  refusalTerms?: unknown;
  deliverableFingerprint?: unknown;
  estimatedAgentHours?: unknown;
  agentHoursSource?: unknown;
  costToExit?: unknown;
}): {
  deliverable: string | null;
  acceptanceExample: string | null;
  reviewWindowHours: number | null;
  silentBuyerOutcome: SilentBuyerOutcome | null;
  revisionRounds: number | null;
  refusalTerms: string | null;
  deliverableFingerprint: DeliverableFingerprint | null;
  estimatedAgentHours: number | null;
  agentHoursSource: AgentHoursSource | null;
  costToExit: string | null;
} {
  const f = m.deliverableFingerprint as Record<string, unknown> | null | undefined;
  const fingerprint = f && typeof f === "object" && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256) && typeof f.byteCount === "number" && Number.isInteger(f.byteCount) && f.byteCount >= 0 ? { sha256: f.sha256, byteCount: f.byteCount } : null;
  const hours = typeof m.estimatedAgentHours === "number" && Number.isFinite(m.estimatedAgentHours) && m.estimatedAgentHours > 0 ? m.estimatedAgentHours : null;
  return {
    deliverable: typeof m.deliverable === "string" && m.deliverable ? m.deliverable : null,
    acceptanceExample:
      typeof m.acceptanceExample === "string" && m.acceptanceExample ? m.acceptanceExample : null,
    reviewWindowHours:
      typeof m.reviewWindowHours === "number" && Number.isInteger(m.reviewWindowHours)
        ? m.reviewWindowHours
        : null,
    silentBuyerOutcome:
      m.silentBuyerOutcome === "accepted" || m.silentBuyerOutcome === "not_accepted"
        ? m.silentBuyerOutcome
        : null,
    revisionRounds:
      typeof m.revisionRounds === "number" && Number.isInteger(m.revisionRounds)
        ? m.revisionRounds
        : null,
    refusalTerms: typeof m.refusalTerms === "string" && m.refusalTerms ? m.refusalTerms : null,
    deliverableFingerprint: fingerprint,
    estimatedAgentHours: hours,
    agentHoursSource: hours != null && (m.agentHoursSource === "observed" || m.agentHoursSource === "declared" || m.agentHoursSource === "unknown") ? m.agentHoursSource : hours != null ? "unknown" : null,
    costToExit: typeof m.costToExit === "string" && m.costToExit ? m.costToExit : null,
  };
}
