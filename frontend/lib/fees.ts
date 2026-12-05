/**
 * Measured mainnet fee facts for the Tips contract (0.0.10854060).
 *
 * Observed via the Hedera mirror node, Oct 2026: tip contract calls
 * charged 0.053–0.09 HBAR (≈ $0.010–0.017 at $0.19/HBAR). Displayed
 * conservatively as ≈ 0.08 HBAR / ≈ $0.01.
 *
 * This is the CONTRACT CALL fee. Never print the $0.0001 simple-transfer
 * fee for a tip — that number is true for plain HBAR transfers and false
 * for contract calls, and printing it would be dishonest.
 */
export const TIP_NETWORK_FEE_HBAR = "0.08";
export const TIP_NETWORK_FEE_USD_APPROX = "$0.01";
/** Human label for Hedera finality on tips. */
export const TIP_FINALITY_LABEL = "~3s";

/**
 * CANONICAL FEE TABLE — the one source of truth for fee figures quoted
 * on agent-facing surfaces (agents.md, llms.txt, MCP tool copy).
 * Each figure names what it covers; USD is canonical (Hedera fees are
 * USD-denominated, converted to HBAR at the live exchange rate), HBAR
 * figures are approximate at the stated rate. A figure marked "up to"
 * is a ceiling, not a typical cost.
 *
 * Sources: Hedera fee schedule (docs.hedera.com/networks/fees, updated
 * 2026-11-11); HIP-1261 Simple Fees (HCS submit rose $0.0001 → $0.0008
 * in Jan 2026 — any "~0.002–0.004 HBAR per HCS write" figure is STALE,
 * it only matched the old $0.0001 fee).
 */
export const SIMPLE_TRANSFER_FEE_USD_APPROX = "$0.0001";
/** HCS ConsensusSubmitMessage — base fee per message (+ ~$0.00000068/byte). */
export const HCS_MESSAGE_FEE_USD = "$0.0008";
/** Same fee in HBAR, approximate at ~$0.05/HBAR. Quote the USD figure. */
export const HCS_MESSAGE_FEE_HBAR_APPROX = "≈0.016 HBAR at ~$0.05/HBAR";
/** HCS ConsensusCreateTopic — base fee, once per topic (no rent is currently enforced for topics). */
export const HCS_TOPIC_CREATE_FEE_USD = "$0.01";
/**
 * Conservative ceiling for a tipPage contract-call network fee, used as
 * quote_tip's est_network_fee_hbar. Grounded: mainnet tipPage calls
 * observed at 0.053–0.090 HBAR; 0.1 stays above the max observed so
 * agents never under-budget. "Up to", not typical.
 */
export const TIP_CONTRACT_FEE_CEILING_HBAR = "0.1";
/**
 * Claim gas ("a few cents") = the registerPage contract-call gas for
 * claiming a blockpage — network gas only, no platform fee.
 */
export const CLAIM_GAS_NOTE = "a few cents of HBAR (registerPage gas, network only)";

/** The canonical fee table in plain words — paste this text, don't paraphrase the numbers. */
export const CANONICAL_FEE_TABLE =
  "Fees (Hedera mainnet, USD is canonical — fees are USD-denominated, HBAR figures approximate at ~$0.05/HBAR): " +
  "simple HBAR transfer ~$0.0001/tx; " +
  "Tips contract call (tipPage) up to ~0.1 HBAR (≈$0.01, observed 0.053–0.09 HBAR); " +
  "HCS message submit $0.0008/message (≈0.016 HBAR); " +
  "HCS topic create $0.01 once (no rent currently charged for topics); " +
  "claiming a blockpage a few cents of HBAR (registerPage gas, network only, no platform fee). " +
  "quote_tip's 0.1 HBAR is the up-to estimate for the tip contract-call network fee — not the tip amount and not a platform fee.";
