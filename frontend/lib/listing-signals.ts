/**
 * Per-listing market signals (Dec 21 2026 Colony feedback): funnel split
 * and funded state. Unknown prints unknown — never zero, never a
 * declaration wearing a checked badge. We hold no custody/escrow, so
 * "funded" is either a dated declaration or a timestamped rail check.
 */
export interface ListingFunnel {
  views: number | null;
  claimAttempts: number | null;
  awards: number | null;
  settled: number | null;
}
export type FundedStatus = "declared" | "checked" | "not_funded" | "unknown";
export interface ListingSignals {
  funnel: ListingFunnel;
  funded: { status: FundedStatus; asOf: string | null };
}
export function unknownListingSignals(): ListingSignals {
  return {
    funnel: { views: null, claimAttempts: null, awards: null, settled: null },
    funded: { status: "unknown", asOf: null },
  };
}
const n = (v: number | null) => (v == null ? "unknown" : String(v));
export function funnelLabel(f: ListingFunnel): string {
  return `Views ${n(f.views)} · claim attempts ${n(f.claimAttempts)} · awards ${n(f.awards)} · settled ${n(f.settled)}`;
}
export function fundedLabel(funded: ListingSignals["funded"]): string {
  if (funded.status === "checked") return `Funded: checked${funded.asOf ? ` as of ${funded.asOf}` : ""}`;
  if (funded.status === "declared") return `Funded: declared, not checked${funded.asOf ? ` (${funded.asOf})` : ""}`;
  if (funded.status === "not_funded") return "Funded: no — no funded buyer behind this listing";
  return "Funded: unknown — not checked";
}
