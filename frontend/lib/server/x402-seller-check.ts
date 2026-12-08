/**
 * x402 seller self-check — read-only endpoint verification.
 *
 * Lets a seller prove their x402 endpoint works before listing it in the
 * directory ("self-reported — verify with a 402 first", agents-directory.ts):
 * probe the endpoint, validate it answers 402 with well-formed terms, and
 * report the result in the same shape as the buyer probe.
 *
 * Read-only: no payment, no signing, no key. The probe is one unpaid POST
 * (the x402 middleware 402s before the handler runs, so any body works).
 *
 * NOTE: this does NOT reuse probeX402 (lib/x402-core.ts) even though the
 * 402 parsing shape is the same — probeX402 hardcodes the global fetch
 * and runs live price lookups (Chainlink/CoinGecko) per rail, so it
 * cannot take an injected fetch and cannot run offline. This module
 * re-implements the (small) header-decode + rail-validation part with an
 * injectable fetchFn, and reuses only the pure helpers classifyRail /
 * formatRailAmount from x402-core.
 */

import { classifyRail, formatRailAmount } from "../x402-core";

export type X402SellerCheckCode =
  | "X402_SELLER_OK"
  | "X402_SELLER_NO_402"
  | "X402_SELLER_BAD_TERMS"
  | "X402_SELLER_UNREACHABLE";

export interface X402SellerCheck {
  ok: boolean;
  code: X402SellerCheckCode;
  reason: string;
  endpoint: string;
  terms: {
    network: string;
    asset: string;
    amount: string;
    amountDisplay: string;
    payTo: string;
    feePayer: string | null;
  } | null;
}

const ACCOUNT_ID_RE = /^0\.0\.\d{1,20}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function isValidPayTo(payTo: unknown): payTo is string {
  return (
    typeof payTo === "string" &&
    (ACCOUNT_ID_RE.test(payTo) || EVM_ADDRESS_RE.test(payTo))
  );
}

/** The first problem found with one advertised rail, or null if usable. */
function railProblem(rail: unknown, index: number): string | null {
  const prefix = `rail ${index}`;
  if (typeof rail !== "object" || rail === null) return `${prefix} is not an object`;
  const r = rail as Record<string, unknown>;
  if (typeof r.network !== "string" || r.network.length === 0) {
    return `${prefix} is missing network`;
  }
  if (typeof r.asset !== "string" || r.asset.length === 0) {
    return `${prefix} is missing asset`;
  }
  if (typeof r.amount !== "string" || r.amount.length === 0) {
    return `${prefix} is missing amount`;
  }
  try {
    if (BigInt(r.amount) <= 0n) return `${prefix} has a non-positive amount`;
  } catch {
    return `${prefix} has a non-numeric amount`;
  }
  if (!isValidPayTo(r.payTo)) {
    return `${prefix} is missing a valid payTo (expected a 0.0.x account id or 0x address)`;
  }
  return null;
}

function fail(
  endpoint: string,
  code: X402SellerCheckCode,
  reason: string,
): X402SellerCheck {
  return { ok: false, code, reason, endpoint, terms: null };
}

/**
 * Probe an x402 seller endpoint and validate its advertised terms.
 * fetchFn defaults to the global fetch; pass a mock in tests.
 */
export async function checkX402Seller(
  endpoint: string,
  fetchFn: typeof fetch = fetch,
): Promise<X402SellerCheck> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return fail(endpoint, "X402_SELLER_BAD_TERMS", "endpoint is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return fail(
      endpoint,
      "X402_SELLER_BAD_TERMS",
      `endpoint must be an http(s) URL, got ${url.protocol}`,
    );
  }

  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } catch (e) {
    return fail(
      endpoint,
      "X402_SELLER_UNREACHABLE",
      `could not reach the endpoint: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  if (res.status !== 402) {
    const text = await res.text().catch(() => "");
    return fail(
      endpoint,
      "X402_SELLER_NO_402",
      res.status === 200
        ? "This endpoint did not ask for payment (no 402) — it may be free."
        : `Expected a 402 Payment Required response, got ${res.status}. ${text.slice(0, 200)}`,
    );
  }

  const header = res.headers.get("PAYMENT-REQUIRED");
  if (!header) {
    return fail(
      endpoint,
      "X402_SELLER_BAD_TERMS",
      "402 response is missing the PAYMENT-REQUIRED header",
    );
  }
  let doc: { accepts?: unknown };
  try {
    doc = JSON.parse(Buffer.from(header, "base64").toString("utf-8")) as {
      accepts?: unknown;
    };
  } catch {
    return fail(
      endpoint,
      "X402_SELLER_BAD_TERMS",
      "Could not decode the PAYMENT-REQUIRED header",
    );
  }
  if (!Array.isArray(doc.accepts) || doc.accepts.length === 0) {
    return fail(
      endpoint,
      "X402_SELLER_BAD_TERMS",
      "The 402 response advertises no payment options",
    );
  }

  // Validate every rail; report the first usable one, preferring HBAR —
  // the same preference as the buyer side (prepareX402PaymentTool).
  const problems: string[] = [];
  const usable: { rail: Record<string, unknown>; index: number }[] = [];
  doc.accepts.forEach((rail, i) => {
    const problem = railProblem(rail, i);
    if (problem) problems.push(problem);
    else usable.push({ rail: rail as Record<string, unknown>, index: i });
  });
  if (usable.length === 0) {
    return fail(
      endpoint,
      "X402_SELLER_BAD_TERMS",
      `No usable payment rail: ${problems.join("; ")}`,
    );
  }
  const chosen =
    usable.find(
      ({ rail }) =>
        classifyRail(String(rail.network), String(rail.asset)).kind === "HBAR",
    ) ?? usable[0];
  const rail = chosen.rail;
  const network = String(rail.network);
  const asset = String(rail.asset);
  const amount = String(rail.amount);
  const payTo = String(rail.payTo);
  const feePayer =
    typeof (rail.extra as Record<string, unknown> | undefined)?.feePayer ===
    "string"
      ? String((rail.extra as Record<string, unknown>).feePayer)
      : null;

  return {
    ok: true,
    code: "X402_SELLER_OK",
    reason:
      problems.length > 0
        ? `Endpoint answers 402 with a usable ${classifyRail(network, asset).label} rail (${formatRailAmount(asset, network, amount)} to ${payTo}); ${problems.length} advertised rail(s) ignored: ${problems.join("; ")}`
        : `Endpoint answers 402 with a usable ${classifyRail(network, asset).label} rail (${formatRailAmount(asset, network, amount)} to ${payTo}).`,
    endpoint,
    terms: {
      network,
      asset,
      amount,
      amountDisplay: formatRailAmount(asset, network, amount),
      payTo,
      feePayer,
    },
  };
}
