/**
 * x402 (v2) payment handshake for Voicescape — server-safe core.
 *
 * Server-safe core (NO "use client"): the probe + pay handshake used by
 * both the browser UI (via lib/x402.ts, which re-exports this) and the
 * MCP server tools (which cannot import a "use client" module — a server
 * import of lib/x402.ts threw at runtime and broke pay_x402_service).
 *
 * Used by two flows:
 *  1. Agent storefront "Pay per call" buttons — probe the service's 402,
 *     let the buyer pick a rail (HBAR / USDC / other), pay via the wallet,
 *     and return the service's response.
 *  2. Builder AI-edit "pay per request" — the page owner pays the x402
 *     vibecode endpoint per AI edit (the loop closes: agents pay for their
 *     own edits through this flow).
 *
 * The wallet-backed signer lives in lib/x402.ts (browser only): it
 * implements the @x402/hedera ClientHederaSigner interface over the
 * paired wallet (partially-signed TransferTransaction, buyer signature
 * only, facilitator feePayer as payer) — verified against
 * @x402/hedera@2.28.0 sources (read-only).
 */

import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { fetchWithTimeout } from "./fetch-timeout";
import type {
  PaymentRequirements,
  SelectPaymentRequirements,
} from "@x402/fetch";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import type { ClientHederaSigner } from "@x402/hedera";
import {
  HEDERA_MAINNET_CAIP2,
  HEDERA_MAINNET_USDC,
  HEDERA_USDC_DECIMALS,
  isHbarAsset,
} from "@x402/hedera";
/* ------------------------------------------------------------------ */
/* Small helpers (browser-safe, no Buffer)                             */
/* ------------------------------------------------------------------ */

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

function base64ToJson<T>(b64: string): T {
  // 402 headers are ASCII JSON; atob is sufficient.
  return JSON.parse(atob(b64)) as T;
}

/* ------------------------------------------------------------------ */
/* Rails                                                               */
/* ------------------------------------------------------------------ */

/** Canonical USDC token id for Hedera mainnet (from @x402/hedera). No testnet. */
export const USDC_ASSET_BY_NETWORK: Record<string, string> = {
  [HEDERA_MAINNET_CAIP2]: HEDERA_MAINNET_USDC,
};

export type RailKind = "HBAR" | "USDC" | "TOKEN";

export interface X402Rail {
  /** CAIP-2 network id, e.g. "hedera:mainnet". */
  network: `${string}:${string}`;
  asset: string;
  kind: RailKind;
  /** Display label: HBAR, USDC, or the raw token id. */
  label: string;
  /** Amount in the asset's smallest units, exactly as the 402 advertises. */
  amount: string;
  /** Human display, e.g. "0.05 HBAR" / "1.00 USDC". */
  amountDisplay: string;
  /** Estimated USD cents (HBAR via price feed, USDC 1:1). null when unknown. */
  usdCents: number | null;
  payTo: string;
  feePayer?: string;
}

export function railDecimals(kind: RailKind): number {
  switch (kind) {
    case "HBAR":
      return 8;
    case "USDC":
      return HEDERA_USDC_DECIMALS;
    default:
      return 0;
  }
}

export function classifyRail(network: string, asset: string): { kind: RailKind; label: string } {
  if (isHbarAsset(asset)) return { kind: "HBAR", label: "HBAR" };
  const usdc = USDC_ASSET_BY_NETWORK[network];
  if (usdc && asset.toLowerCase() === usdc.toLowerCase()) {
    return { kind: "USDC", label: "USDC" };
  }
  return { kind: "TOKEN", label: asset };
}

export function formatRailAmount(asset: string, network: string, amount: string): string {
  const { kind, label } = classifyRail(network, asset);
  const decimals = railDecimals(kind);
  try {
    const whole = BigInt(amount);
    const div = 10n ** BigInt(decimals);
    const int = whole / div;
    const frac = (whole % div).toString().padStart(decimals, "0").replace(/0+$/, "");
    return `${int.toString()}${frac ? "." + frac : ""} ${label}`;
  } catch {
    return `${amount} ${label}`;
  }
}

/* ------------------------------------------------------------------ */
/* HBAR/USD price (approximate, display only)                           */
/* ------------------------------------------------------------------ */
/* Chainlink HBAR/USD Data Feed (Hedera mainnet — free to read)         */
/* ------------------------------------------------------------------ */

/**
 * Chainlink HBAR/USD aggregator on Hedera mainnet (8 decimals).
 * Verified live 2026-09-28 via mirror-node eth_call (round complete,
 * updated <10 min before read). Reads are sponsored: no LINK, no API
 * key — just the (free) mirror-node contract-call endpoint.
 * If Chainlink ever rotates the aggregator, reads fail validation and
 * callers fall through to CoinGecko — never a wrong price.
 */
const CHAINLINK_HBAR_USD_FEED = "0xAF685FB45C12b92b5054ccb9313e135525F9b5d5";
const LATEST_ROUND_DATA_SELECTOR = "0xfeaf968c";
/** Outer staleness bound for display pricing (Chainlink heartbeat ~24h). */
const CHAINLINK_MAX_STALENESS_S = 24 * 60 * 60;

/**
 * On-chain HBAR/USD price from Chainlink, or null when unusable.
 * Validates round completeness (answeredInRound >= roundId), a finished
 * round (updatedAt != 0), a positive answer, and freshness — a bad feed
 * degrades to null, never to a fabricated price.
 */
export async function getChainlinkHbarUsdPrice(): Promise<number | null> {
  try {
    const res = await fetch("https://mainnet.mirrornode.hedera.com/api/v1/contracts/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        to: CHAINLINK_HBAR_USD_FEED,
        data: LATEST_ROUND_DATA_SELECTOR,
        estimate: false,
      }),
    });
    const json = (await res.json()) as { result?: unknown };
    const hex = typeof json?.result === "string" ? json.result.replace(/^0x/, "") : "";
    if (hex.length < 320) return null;
    const word = (i: number) => BigInt("0x" + hex.slice(i * 64, (i + 1) * 64));
    const roundId = word(0);
    const answer = word(1);
    const updatedAt = word(3);
    const answeredInRound = word(4);
    if (answeredInRound < roundId || updatedAt === 0n) return null;
    if (answer <= 0n || answer >= 2n ** 255n) return null; // non-positive or negative (two's complement)
    const nowS = BigInt(Math.floor(Date.now() / 1000));
    if (nowS - updatedAt > BigInt(CHAINLINK_MAX_STALENESS_S)) return null;
    const price = Number(answer) / 1e8; // feed uses 8 decimals
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

let hbarPriceCache: { price: number; at: number } | null = null;

/**
 * Approximate HBAR price in USD, for DISPLAY conversion only — never for
 * settlement (the 402's advertised amount is authoritative). Priority:
 * env override NEXT_PUBLIC_HBAR_USD_PRICE → Chainlink on-chain feed
 * (free, no key) → CoinGecko → null.
 *
 * Returns null when every source fails. Callers MUST NOT substitute a
 * hardcoded guess: converting a user's "$5" at a stale price silently
 * breaks their intent. USD flows disable themselves on null; HBAR flows
 * are exact and unaffected.
 */
export async function getHbarUsdPrice(): Promise<number | null> {
  const env = Number(process.env.NEXT_PUBLIC_HBAR_USD_PRICE);
  if (Number.isFinite(env) && env > 0) return env;
  const now = Date.now();
  if (hbarPriceCache && now - hbarPriceCache.at < 5 * 60_000) return hbarPriceCache.price;
  const chainlink = await getChainlinkHbarUsdPrice();
  if (chainlink !== null) {
    hbarPriceCache = { price: chainlink, at: now };
    return chainlink;
  }
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd",
    );
    const json = (await res.json()) as { "hedera-hashgraph"?: { usd?: unknown } };
    const p = Number(json?.["hedera-hashgraph"]?.usd);
    if (Number.isFinite(p) && p > 0) {
      hbarPriceCache = { price: p, at: now };
      return p;
    }
  } catch {
    // fall through to null
  }
  return null;
}

/** Estimate USD cents for a rail amount. Returns null for unknown tokens. */
export async function railUsdCents(rail: Pick<X402Rail, "kind" | "amount">): Promise<number | null> {
  try {
    if (rail.kind === "USDC") {
      return Math.round((Number(BigInt(rail.amount)) / 10 ** HEDERA_USDC_DECIMALS) * 100);
    }
    if (rail.kind === "HBAR") {
      const price = await getHbarUsdPrice();
      if (price === null) return null;
      return Math.round((Number(BigInt(rail.amount)) / 1e8) * price * 100);
    }
  } catch {
    // fall through
  }
  return null;
}

export function formatUsdCents(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return "price in USD unknown";
  return `≈ $${(cents / 100).toFixed(2)} USD`;
}

/* ------------------------------------------------------------------ */
/* 402 probe — read the advertised rails without paying                 */
/* ------------------------------------------------------------------ */

interface PaymentRequiredDoc {
  x402Version: number;
  resource?: { url?: string; description?: string; mimeType?: string };
  accepts: PaymentRequirements[];
}

export interface X402Probe {
  rails: X402Rail[];
  description?: string;
  resourceUrl?: string;
}

/**
 * Hit an x402 endpoint WITHOUT payment to read its 402 terms.
 * The x402 middleware 402s before the handler runs, so any body works —
 * we send an empty JSON object.
 */
export async function probeX402(url: string): Promise<X402Probe> {
  // 15s: a dead/slow agent endpoint must not hang the pay modal on
  // "reading payment terms" forever — the caller renders the error state.
  const res = await fetchWithTimeout(
    url,
    15_000,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  if (res.status !== 402) {
    const text = await res.text().catch(() => "");
    throw new Error(
      res.status === 200
        ? "This endpoint did not ask for payment (no 402) — it may be free."
        : `Expected a 402 Payment Required response, got ${res.status}. ${text.slice(0, 200)}`,
    );
  }
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (!header) throw new Error("402 response is missing the PAYMENT-REQUIRED header.");
  let doc: PaymentRequiredDoc;
  try {
    doc = base64ToJson<PaymentRequiredDoc>(header);
  } catch {
    throw new Error("Could not decode the PAYMENT-REQUIRED header.");
  }
  if (!Array.isArray(doc.accepts) || doc.accepts.length === 0) {
    throw new Error("The 402 response advertises no payment options.");
  }
  const rails: X402Rail[] = await Promise.all(
    doc.accepts.map(async (req) => {
      const { kind, label } = classifyRail(req.network, req.asset);
      const rail: X402Rail = {
        network: req.network,
        asset: req.asset,
        kind,
        label,
        amount: req.amount,
        amountDisplay: formatRailAmount(req.asset, req.network, req.amount),
        usdCents: null,
        payTo: req.payTo,
        feePayer: typeof req.extra?.feePayer === "string" ? req.extra.feePayer : undefined,
      };
      rail.usdCents = await railUsdCents(rail);
      return rail;
    }),
  );
  return { rails, description: doc.resource?.description, resourceUrl: doc.resource?.url };
}

/* ------------------------------------------------------------------ */
/* Wallet-backed Hedera signer for the x402 "exact" scheme              */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Pay + call                                                          */
/* ------------------------------------------------------------------ */

export interface PaidCallResult {
  response: Response;
  /** Settle receipt transaction id from the PAYMENT-RESPONSE header, if any. */
  settleTxId: string | null;
  /** Raw decoded settle receipt, if the header was present. */
  settleReceipt: { success?: boolean; transaction?: string; payer?: string; errorReason?: string } | null;
}

/**
 * Is settlement actually proven? Only a settle receipt reporting success
 * WITH its transaction id proves money moved. An HTTP 200 alone does not
 * (a service can respond without the facilitator settling), and a tx id
 * with success !== true is a failed/unproven settlement — surfaces must
 * say "settlement unproven", never "Payment settled", and must still
 * surface the tx id so the buyer can check HashScan before paying again.
 */
export function isX402SettlementProven(
  settleReceipt: PaidCallResult["settleReceipt"],
  settleTxId: string | null | undefined,
): boolean {
  return settleReceipt?.success === true && typeof settleTxId === "string" && settleTxId.length > 0;
}

/**
 * Pay for ONE call on the buyer's chosen rail and return the response.
 * The selector pins the payment to `rail` — the buyer already chose it in
 * the UI — and spend controls whitelist only that asset as a second guard.
 */
export async function payX402(
  url: string,
  init: RequestInit,
  rail: X402Rail,
  signer: ClientHederaSigner,
): Promise<PaidCallResult> {
  const selector: SelectPaymentRequirements = (_x402Version, reqs) => {
    const hit = reqs.find((r) => r.network === rail.network && r.asset === rail.asset);
    if (!hit) {
      throw new Error(`The service no longer offers the ${rail.label} rail — probe again.`);
    }
    return hit;
  };
  const client = new x402Client(selector)
    .register(rail.network, new ExactHederaScheme(signer))
    .setSpendControls({
      allowedAssets: [{ network: rail.network, asset: rail.asset, maxAmountPerPayment: rail.amount }],
    });
  const fetchWithPay = wrapFetchWithPayment(fetch, client);
  const response = await fetchWithPay(url, init);

  const settleHeader = response.headers.get("PAYMENT-RESPONSE");
  let settleReceipt: PaidCallResult["settleReceipt"] = null;
  if (settleHeader) {
    try {
      settleReceipt = base64ToJson<PaidCallResult["settleReceipt"]>(settleHeader);
    } catch {
      settleReceipt = null;
    }
  }
  return {
    response,
    settleTxId: settleReceipt?.transaction ?? null,
    settleReceipt,
  };
}
