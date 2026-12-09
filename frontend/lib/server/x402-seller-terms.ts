/**
 * Seller 402 terms for the x402 rail (payment rail 2) — pure builders.
 *
 * Rails stay discrete and user-selectable (Brandon, Dec 8 2026):
 *   (1) the 98/2 contract HBAR tip/purchase path (tipPage/buyListing) as-is,
 *   (2) x402 pay-per-call as its own selectable rail — THESE terms,
 *   (3) the Squid/Axelar cross-chain routing-to-HBAR path as its own method.
 * A buyer/seller picks x402 explicitly. It is never the default and
 * never fused into the contract path. No contract change is involved.
 *
 * SETTLEMENT, stated plainly — read this before reusing these terms:
 *   - The x402 `exact` scheme settles 100% of `amount` to `payTo`
 *     (the seller). The facilitator's verification rules REQUIRE the
 *     full amount to land on payTo and forbid any other positive
 *     transfer of the asset. There is no split in a single x402
 *     settlement, and the Tips contract is not in the path.
 *   - The 2% platform share on this rail is therefore the existing
 *     best-effort post-payment forward, checkable with
 *     x402-forward-verify — NOT atomic. The atomic 98/2 split lives
 *     only on the contract path (tipPage/buyListing).
 *   - This rail settles HBAR only (asset 0.0.0). A buyer holding
 *     another token does NOT settle in that token here: they route to
 *     HBAR first via the existing Squid/Axelar guidance path
 *     (mcp-tools-self-fund.ts) and then pay on this rail in HBAR, or
 *     they use the cross-chain method (rail 3) instead. The contract
 *     itself never sees the foreign token — it is HBAR-only too.
 *   - `payTo` is the seller's own wallet. The server never holds funds
 *     and never signs: the buyer signs, the facilitator co-signs as
 *     fee-payer and submits.
 */

import type { PaymentRequirements } from "@x402/core/types";
import { X402_HBAR_ASSET_ID, X402_HEDERA_NETWORK } from "./x402-facilitator";

/** Default payment window for a seller service, seconds. */
export const X402_SELLER_MAX_TIMEOUT_SECONDS = 180;

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;

export interface SellerTermsInput {
  /** Seller's Hedera wallet — receives 100% of the x402 settlement. */
  sellerAccount: string;
  /** Exact price in tinybars (1 HBAR = 10^8 tinybars). */
  amountTinybars: bigint;
  /** Fee-payer advertised by the facilitator (Blocky402 mainnet). */
  feePayer: string;
  /** Human-readable description of the service, shown in the 402. */
  description: string;
  /** Payment window in seconds. Defaults to 180. */
  maxTimeoutSeconds?: number;
}

/**
 * Build the x402 v2 PaymentRequirements for one seller service on the
 * x402 rail. Pure — no network, no signing. Throws on invalid input
 * rather than emitting terms a facilitator would reject.
 */
export function buildSellerPaymentRequirements(input: SellerTermsInput): PaymentRequirements {
  if (!ACCOUNT_ID_RE.test(input.sellerAccount)) {
    throw new Error("sellerAccount must be a Hedera account id (0.0.x)");
  }
  if (!ACCOUNT_ID_RE.test(input.feePayer)) {
    throw new Error("feePayer must be a Hedera account id (0.0.x)");
  }
  if (input.amountTinybars <= 0n) {
    throw new Error("amountTinybars must be positive");
  }
  if (!input.description.trim()) {
    throw new Error("description must not be empty");
  }
  const maxTimeoutSeconds = input.maxTimeoutSeconds ?? X402_SELLER_MAX_TIMEOUT_SECONDS;
  if (!Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 0) {
    throw new Error("maxTimeoutSeconds must be a positive integer");
  }
  return {
    scheme: "exact",
    network: X402_HEDERA_NETWORK,
    amount: input.amountTinybars.toString(),
    asset: X402_HBAR_ASSET_ID,
    payTo: input.sellerAccount,
    maxTimeoutSeconds,
    extra: { feePayer: input.feePayer },
  };
}

/**
 * USD-cent → tinybar conversion lives in the existing helper
 * `usdToTinybars` (lib/tokens.ts) — the gateway calls
 * `usdToTinybars(priceUsdCents / 100, hbarUsdPrice)`. No second
 * money converter is defined here on purpose.
 */

/**
 * Plain-words settlement statement for the x402 rail. Show it wherever
 * the rail is offered, so nobody mistakes this rail for the atomic
 * 98/2 contract path.
 */
export const X402_SELLER_SETTLEMENT_NOTE =
  "x402 rail: the buyer pays the full price in HBAR to the seller's wallet " +
  "in one settlement. The 2% platform share on this rail is a post-payment " +
  "forward, not an atomic split — the atomic 98/2 split lives only on the " +
  "contract tip/purchase path. HBAR only; other tokens route to HBAR first.";
