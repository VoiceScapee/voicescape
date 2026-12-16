/**
 * Blocky402 facilitator wiring for the x402 rail (payment rail 2).
 *
 * Two settlement rails (Brandon, Dec 11 2026):
 *   (1) Hedera contract HBAR tip/purchase (tipPage/buyListing), atomic 98/2,
 *   (2) x402 gateway pay-per-call — THIS module, seller 100% then honor-system
 *       2% forward labelled forwarded/unforwarded.
 * Squid is the separate funding route that tops up a wallet; it is not a
 * settlement rail and never pays a page directly.
 * No contract change is involved here — the contract is untouched.
 *
 * What Hedera provides (verified live Dec 8 2026, not assumed):
 *   - Blocky402 is a live, open x402 facilitator on Hedera mainnet.
 *     GET https://api.blocky402.com/supported returns 200 with
 *     kinds: [{ scheme: "exact", network: "hedera:mainnet",
 *     extra: { feePayer: "0.0.10571514" } }], extensions: ["bazaar"],
 *     signers: { "hedera:*": ["0.0.10571514"] }.
 *     Source: https://docs.hedera.com/solutions/ai/x402/facilitators
 *   - It exposes the standard facilitator endpoints GET /supported,
 *     POST /verify, POST /settle.
 *
 * Docs-vs-live discrepancy, stated plainly: Blocky402's own API reference
 * still says mainnet is "coming soon" and that mainnet needs an
 * `X-Api-Key` header (format `b402_<64 hex chars>`). The live
 * /supported endpoint answers WITHOUT a key today, but /verify and
 * /settle on mainnet are NOT proven from here and may 401 without one.
 * No key is stored in this repo. If Blocky402 issues one, it arrives via
 * the BLOCKY402_API_KEY env var (never committed) and is passed only as
 * the X-Api-Key header; without it, verify/settle failures surface as
 * X402_FACILITATOR_UNAUTHORIZED instead of being faked.
 *
 * What Hedera does NOT provide (verified, same pass):
 *   - No hosted seller service. Hedera ships the facilitator + the
 *     official client/server SDKs (@x402/core, @x402/hedera); the
 *     resource server runs on our own hosting (Vercel, $0 envelope).
 *   - No atomic 98/2 split over x402. The `exact` scheme's facilitator
 *     verification rules REQUIRE the full `amount` to land on `payTo`
 *     and forbid any other positive transfer of the asset
 *     (x402-foundation/x402 specs/schemes/exact/scheme_exact_hedera.md,
 *     verification rules 4–5). A single x402 settlement therefore pays
 *     the seller 100%. The 2% platform share on this rail is the
 *     existing best-effort post-payment forward, checkable with
 *     x402-forward-verify — NOT atomic. The atomic 98/2 split lives
 *     only on the contract path (tipPage/buyListing).
 *   - `transferExecutor` (which could one day carry a split via an
 *     executor contract) is experimental, testnet-only, opt-in per
 *     executor, and runs on an unreleased @x402/hedera build from
 *     x402 PR #4030 (open, unreviewed). Blocky402 mainnet does not
 *     advertise it: its /supported carries no assetTransferMethods.
 *     The unreleased build even forces `extra.splits` to [] or null.
 *     That is the precise ask to Hedera Labs (see the findings note),
 *     not something to build here.
 *
 * Mainnet only — there is no testnet path by design (Brandon's rule).
 * No server-held keys: the server never signs anything on this rail.
 * It only verifies/settles through the facilitator.
 */

import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentRequirements } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";

/** Blocky402 hosted facilitator, mainnet. Open access for /supported. */
export const BLOCKY402_MAINNET_URL = "https://api.blocky402.com";
/** Blocky402 hosted facilitator, testnet. Listed for reference only — never used. */
export const BLOCKY402_TESTNET_URL = "https://api.testnet.blocky402.com";
/** The only x402 network this rail settles on. */
export const X402_HEDERA_NETWORK = "hedera:mainnet";
/** HBAR asset id on the x402 rail. This rail settles HBAR only (v1). */
export const X402_HBAR_ASSET_ID = "0.0.0";
/** Fee-payer advertised by Blocky402 mainnet /supported, verified live Dec 8 2026. */
export const BLOCKY402_MAINNET_FEE_PAYER = "0.0.10571514";

const FETCH_TIMEOUT_MS = 10_000;
const FACILITATOR_TIMEOUT_MS = 15_000;

export type X402FacilitatorCode =
  | "X402_FACILITATOR_UNREACHABLE"
  | "X402_FACILITATOR_NETWORK_UNSUPPORTED"
  | "X402_FACILITATOR_FEEPAYER_MISSING"
  | "X402_FACILITATOR_UNAUTHORIZED"
  | "X402_TERMS_INVALID";

export interface FacilitatorSupported {
  kinds: Array<{
    scheme: string;
    network: string;
    x402Version: number;
    extra?: { feePayer?: string; assetTransferMethods?: string[]; executors?: string[] };
  }>;
  extensions: string[];
  signers: Record<string, string[]>;
}

export interface FacilitatorCheck {
  ok: boolean;
  /** Fee-payer the facilitator advertises for hedera:mainnet, when ok. */
  feePayer?: string;
  /** Extensions the facilitator advertises (e.g. ["bazaar"]), when ok. */
  extensions?: string[];
  code?: X402FacilitatorCode;
  reason?: string;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse a /supported payload defensively — never trust the shape blindly.
 * Returns null when the payload is not a well-formed supported response.
 */
export function parseFacilitatorSupported(value: unknown): FacilitatorSupported | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.kinds) || !Array.isArray(value.extensions)) return null;
  if (!isRecord(value.signers)) return null;
  const kinds: FacilitatorSupported["kinds"] = [];
  for (const kind of value.kinds) {
    if (!isRecord(kind)) return null;
    if (typeof kind.scheme !== "string" || typeof kind.network !== "string") return null;
    if (typeof kind.x402Version !== "number") return null;
    const extra = kind.extra;
    kinds.push({
      scheme: kind.scheme,
      network: kind.network,
      x402Version: kind.x402Version,
      ...(isRecord(extra)
        ? {
            extra: {
              ...(typeof extra.feePayer === "string" ? { feePayer: extra.feePayer } : {}),
              ...(Array.isArray(extra.assetTransferMethods)
                ? { assetTransferMethods: extra.assetTransferMethods.filter((m): m is string => typeof m === "string") }
                : {}),
              ...(Array.isArray(extra.executors)
                ? { executors: extra.executors.filter((e): e is string => typeof e === "string") }
                : {}),
            },
          }
        : {}),
    });
  }
  const signers: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(value.signers)) {
    if (!Array.isArray(list)) return null;
    signers[key] = list.filter((s): s is string => typeof s === "string");
  }
  return {
    kinds,
    extensions: value.extensions.filter((e): e is string => typeof e === "string"),
    signers,
  };
}

/**
 * The fee-payer the facilitator advertises for hedera:mainnet — from the
 * kind's extra.feePayer first, falling back to signers["hedera:*"][0].
 * Null when the facilitator does not advertise hedera:mainnet at all.
 */
export function extractHederaFeePayer(supported: FacilitatorSupported): string | null {
  const kind = supported.kinds.find(
    (k) => k.scheme === "exact" && k.network === X402_HEDERA_NETWORK,
  );
  if (kind?.extra?.feePayer) return kind.extra.feePayer;
  const signers = supported.signers["hedera:*"];
  if (signers && signers.length > 0) return signers[0];
  return null;
}

/** Does the facilitator advertise the exact/hedera:mainnet kind at all? */
export function supportsHederaMainnet(supported: FacilitatorSupported): boolean {
  return supported.kinds.some(
    (k) => k.scheme === "exact" && k.network === X402_HEDERA_NETWORK,
  );
}

/**
 * Live check against Blocky402 mainnet /supported. Read-only, no key
 * needed for this endpoint (verified live Dec 8 2026). Returns the
 * advertised fee-payer when hedera:mainnet is listed, else a failure
 * code — never a guessed fee-payer.
 */
export async function checkBlocky402Mainnet(
  fetchFn: FetchFn = fetch,
  url: string = BLOCKY402_MAINNET_URL,
): Promise<FacilitatorCheck> {
  let res: Response;
  try {
    res = await fetchFn(`${url}/supported`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    return {
      ok: false,
      code: "X402_FACILITATOR_UNREACHABLE",
      reason: error instanceof Error ? error.message : "fetch failed",
    };
  }
  if (res.status === 401) {
    return {
      ok: false,
      code: "X402_FACILITATOR_UNAUTHORIZED",
      reason: "facilitator requires an API key for this endpoint",
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      code: "X402_FACILITATOR_UNREACHABLE",
      reason: `facilitator answered HTTP ${res.status}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = (await res.json()) as unknown;
  } catch {
    return {
      ok: false,
      code: "X402_FACILITATOR_UNREACHABLE",
      reason: "facilitator answered non-JSON",
    };
  }
  const supported = parseFacilitatorSupported(parsed);
  if (!supported || !supportsHederaMainnet(supported)) {
    return {
      ok: false,
      code: "X402_FACILITATOR_NETWORK_UNSUPPORTED",
      reason: "facilitator does not advertise exact/hedera:mainnet",
    };
  }
  const feePayer = extractHederaFeePayer(supported);
  if (!feePayer) {
    return {
      ok: false,
      code: "X402_FACILITATOR_FEEPAYER_MISSING",
      reason: "facilitator advertises hedera:mainnet but no fee-payer",
    };
  }
  return { ok: true, feePayer, extensions: supported.extensions };
}

/**
 * HTTP facilitator client pointed at Blocky402 mainnet. An API key, when
 * supplied (BLOCKY402_API_KEY env, never committed), is sent only as the
 * X-Api-Key header the facilitator's own docs name. No key is required
 * for /supported; /verify and /settle may 401 without one — that failure
 * surfaces from the facilitator, it is not hidden here.
 */
export function createBlocky402Facilitator(apiKey?: string): FacilitatorClient {
  const key = apiKey ?? process.env.BLOCKY402_API_KEY ?? undefined;
  return new HTTPFacilitatorClient({
    url: BLOCKY402_MAINNET_URL,
    timeoutMs: FACILITATOR_TIMEOUT_MS,
    ...(key
      ? {
          createAuthHeaders: async () => {
            const headers = { "X-Api-Key": key };
            return { verify: headers, settle: headers, supported: headers };
          },
        }
      : {}),
  });
}

/**
 * The x402 resource server for the seller gateway: Blocky402 mainnet
 * facilitator + the official Hedera exact scheme. The server never holds
 * funds and never signs — it verifies and settles through the facilitator.
 */
export function createSellerResourceServer(
  facilitator: FacilitatorClient = createBlocky402Facilitator(),
): x402ResourceServer {
  return new x402ResourceServer(facilitator).register("hedera:*", new ExactHederaScheme());
}

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;

/**
 * Validate seller 402 terms against the live facilitator advertisement.
 * Pure — no network. Checks the rail invariants: exact scheme,
 * hedera:mainnet, HBAR only, positive integer amount, 0.0.x payTo, and
 * the fee-payer exactly matching what the facilitator advertises.
 */
export function validateSellerTerms(
  requirements: PaymentRequirements,
  advertisedFeePayer: string,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (requirements.scheme !== "exact") errors.push("scheme must be exact");
  if (requirements.network !== X402_HEDERA_NETWORK) {
    errors.push(`network must be ${X402_HEDERA_NETWORK}`);
  }
  if (requirements.asset !== X402_HBAR_ASSET_ID) {
    errors.push("asset must be HBAR (0.0.0) on this rail");
  }
  if (!/^\d+$/.test(requirements.amount) || BigInt(requirements.amount) <= 0n) {
    errors.push("amount must be a positive integer number of tinybars");
  }
  if (!ACCOUNT_ID_RE.test(requirements.payTo)) {
    errors.push("payTo must be a Hedera account id (0.0.x)");
  }
  if (requirements.maxTimeoutSeconds <= 0) {
    errors.push("maxTimeoutSeconds must be positive");
  }
  const feePayer = (requirements.extra as { feePayer?: unknown } | undefined)?.feePayer;
  if (feePayer !== advertisedFeePayer) {
    errors.push("extra.feePayer must match the facilitator's advertised fee-payer");
  }
  return { ok: errors.length === 0, errors };
}
