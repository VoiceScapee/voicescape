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
}

export const SELLER_TERMS_LIMITS = {
  deliverableMax: 1000,
  acceptanceExampleMax: 1000,
  reviewWindowHoursMin: 1,
  reviewWindowHoursMax: 720,
  revisionRoundsMax: 10,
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
  return {
    ok: true,
    terms: { deliverable, acceptanceExample, reviewWindowHours, silentBuyerOutcome, revisionRounds },
  };
}

/** Read terms off a stored listing message; older listings read as nulls. */
export function sellerTermsFromStored(m: {
  deliverable?: unknown;
  acceptanceExample?: unknown;
  reviewWindowHours?: unknown;
  silentBuyerOutcome?: unknown;
  revisionRounds?: unknown;
}): {
  deliverable: string | null;
  acceptanceExample: string | null;
  reviewWindowHours: number | null;
  silentBuyerOutcome: SilentBuyerOutcome | null;
  revisionRounds: number | null;
} {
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
  };
}
