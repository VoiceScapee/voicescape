/**
 * Seller-gateway logic for the x402 rail (payment rail 2) — the part
 * that resolves a published blockpage service and turns it into priced
 * 402 terms. The HTTP route itself is thin; everything testable lives
 * here with injectable dependencies.
 *
 * Rails stay discrete and user-selectable (Brandon, Dec 8 2026):
 *   (1) the 98/2 contract HBAR tip/purchase path as-is,
 *   (2) x402 pay-per-call as its own selectable rail — THIS gateway,
 *   (3) the Squid/Axelar cross-chain routing-to-HBAR path as its own method.
 * A seller publishes a service on their blockpage (the existing
 * self-serve flow) and the gateway URL is the x402 endpoint buyers pay.
 * The gateway never changes the contract and never makes x402 the
 * default — it is one rail the seller offers and the buyer picks.
 *
 * What the gateway does, in order:
 *   1. Resolve username -> blockpage (on-chain) -> page JSON (IPFS) ->
 *      the named service. No services on the page, or no match, is a
 *      404 with a code — never a guessed service.
 *   2. Refuse services whose registered endpoint is itself 402-gated
 *      (the seller already runs their own gate; the buyer pays it
 *      directly — double-gating would charge twice). The backing
 *      endpoint behind this gateway must be a PLAIN http service.
 *   3. Price the service in tinybars from its directory priceUsdCents
 *      at the live HBAR price (existing getHbarUsdPrice / usdToTinybars
 *      helpers — no new price source). Price unavailable is a 502, not
 *      a guessed price. Per-call ceiling is the existing 100 HBAR
 *      per-operation limit (MAX_HBAR_PER_OP in executor.ts).
 *   4. Terms come from buildSellerPaymentRequirements and are validated
 *      against the live Blocky402 advertisement before any 402 is
 *      issued. The settlement is 100% to the seller on this rail; the
 *      2% platform share is the post-hoc forward (x402-forward-verify),
 *      not atomic — see x402-seller-terms.ts.
 *
 * The gateway proxies the paid request to the seller's registered
 * endpoint (https only, timeout-bounded, method + body passthrough)
 * and returns the backing response with the settlement receipt
 * headers. If the backing service fails AFTER settlement, the route
 * answers 502 WITH the settlement tx id and HashScan link — money
 * moved, service not delivered is said out loud, never swallowed.
 */

import { usdToTinybars } from "../tokens";

export type X402SellerGatewayCode =
  | "X402_SELLER_SERVICE_NOT_FOUND"
  | "X402_SELLER_NO_ENDPOINT"
  | "X402_SELLER_BAD_PRICE"
  | "X402_SELLER_OVER_CAP"
  | "X402_SELLER_ALREADY_GATED"
  | "X402_SELLER_ENDPOINT_UNREACHABLE"
  | "X402_PRICE_UNAVAILABLE"
  | "X402_SELLER_PAGE_UNRESOLVABLE";

/** Per-call ceiling, mirroring MAX_HBAR_PER_OP (executor.ts) — same limit, no drift. */
export const X402_SELLER_MAX_HBAR = 100;
const X402_SELLER_MAX_TINYBARS = BigInt(X402_SELLER_MAX_HBAR) * 100_000_000n;

const FETCH_TIMEOUT_MS = 15_000;

/** Placeholder hosts are not real services (same rule as the directory parser). */
const PLACEHOLDER_HOSTS = new Set(["example.com", "www.example.com", "localhost", "127.0.0.1"]);

export interface DirectoryServiceRecord {
  name: string;
  description: string;
  priceUsdCents: number;
  endpoint: string;
  /**
   * Raw declared refund promise from the page JSON, unvalidated here —
   * x402-refund-promise.ts parses/binds/verifies it at 402 time.
   * Absent = the seller declares no refund promise (explicit "none").
   */
  refundPromise?: unknown;
}

export interface SellerServiceResolution {
  ok: boolean;
  service?: DirectoryServiceRecord;
  /** Seller's wallet — the x402 payTo. Resolved on-chain, never from the page JSON. */
  sellerAccount?: string;
  code?: X402SellerGatewayCode;
  reason?: string;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** URL slug for a service name, matching the [service] route segment. */
export function slugifyServiceName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Parse the services of a blockpage JSON document (services block
 * items, plus a legacy top-level `services` array). Small and
 * deliberately local: the directory's `extractCapabilitiesAndServices`
 * is module-private, and duplicating its ~20-line parse beats widening
 * that module's surface for one route. Same rules: strings only,
 * placeholder hosts dropped, bad price reads as 0 (unpriced).
 */
export function parseDirectoryServices(pageJson: unknown): DirectoryServiceRecord[] {
  if (typeof pageJson !== "object" || pageJson === null) return [];
  // Published pages carry services in a `services` BLOCK (builder
  // schema, lib/schema.ts) — that is the shape sellers actually
  // publish, refundPromise included. A top-level `services` array is
  // also accepted for hand-written/agent page JSON. Blocks win on a
  // slug collision (first match in resolveSellerService).
  const page = pageJson as { services?: unknown; blocks?: unknown };
  const raw: unknown[] = [];
  if (Array.isArray(page.blocks)) {
    for (const block of page.blocks) {
      if (typeof block !== "object" || block === null) continue;
      const b = block as { type?: unknown; items?: unknown };
      if (b.type === "services" && Array.isArray(b.items)) raw.push(...b.items);
    }
  }
  if (Array.isArray(page.services)) raw.push(...page.services);
  const out: DirectoryServiceRecord[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, description, priceUsdCents, endpoint, refundPromise } = entry as Record<
      string,
      unknown
    >;
    if (typeof name !== "string" || !name.trim()) continue;
    if (typeof endpoint !== "string" || !endpoint.trim()) continue;
    let host = "";
    try {
      host = new URL(endpoint).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (PLACEHOLDER_HOSTS.has(host)) continue;
    out.push({
      name: name.trim(),
      description: typeof description === "string" ? description : "",
      priceUsdCents:
        typeof priceUsdCents === "number" && Number.isFinite(priceUsdCents) && priceUsdCents > 0
          ? Math.floor(priceUsdCents)
          : 0,
      endpoint: endpoint.trim(),
      ...(refundPromise !== undefined ? { refundPromise } : {}),
    });
  }
  return out;
}

export interface ResolveSellerServiceDeps {
  /** username -> { owner_account, ipfs_hash } or null when unregistered. */
  lookupBlockpage: (username: string) => Promise<{ owner_account: string; ipfs_hash: string } | null>;
  /** ipfs hash -> parsed page JSON, or null when unfetchable. */
  fetchPageJson: (ipfsHash: string) => Promise<unknown | null>;
}

/**
 * Resolve one published service for the x402 gateway. Pure except for
 * the injected lookups. The payTo comes from the on-chain owner, never
 * from page JSON — a page cannot name someone else's wallet as payTo.
 */
export async function resolveSellerService(
  username: string,
  serviceSlug: string,
  deps: ResolveSellerServiceDeps,
): Promise<SellerServiceResolution> {
  const page = await deps.lookupBlockpage(username);
  if (!page) {
    return {
      ok: false,
      code: "X402_SELLER_PAGE_UNRESOLVABLE",
      reason: `no blockpage resolves for ${username}`,
    };
  }
  const pageJson = await deps.fetchPageJson(page.ipfs_hash);
  if (pageJson === null || pageJson === undefined) {
    return {
      ok: false,
      code: "X402_SELLER_PAGE_UNRESOLVABLE",
      reason: `blockpage content for ${username} could not be fetched`,
    };
  }
  const services = parseDirectoryServices(pageJson);
  const service = services.find((s) => slugifyServiceName(s.name) === serviceSlug);
  if (!service) {
    return {
      ok: false,
      code: "X402_SELLER_SERVICE_NOT_FOUND",
      reason: `no service ${serviceSlug} on ${username}'s blockpage`,
    };
  }
  return { ok: true, service, sellerAccount: page.owner_account };
}

/**
 * Price a resolved service in tinybars at the live HBAR price.
 * Returns a failure code when the price is missing/unpriced, the
 * oracle is unavailable, or the price exceeds the per-call cap —
 * never a guessed amount.
 */
export function priceSellerService(
  service: { priceUsdCents: number },
  hbarUsdPrice: number | null,
): { ok: true; amountTinybars: bigint } | { ok: false; code: X402SellerGatewayCode; reason: string } {
  if (service.priceUsdCents <= 0) {
    return { ok: false, code: "X402_SELLER_BAD_PRICE", reason: "service has no price set" };
  }
  if (hbarUsdPrice === null || !Number.isFinite(hbarUsdPrice) || hbarUsdPrice <= 0) {
    return { ok: false, code: "X402_PRICE_UNAVAILABLE", reason: "HBAR price unavailable" };
  }
  const amountTinybars = usdToTinybars(service.priceUsdCents / 100, hbarUsdPrice);
  if (amountTinybars <= 0n) {
    return { ok: false, code: "X402_SELLER_BAD_PRICE", reason: "priced amount rounds to zero" };
  }
  if (amountTinybars > X402_SELLER_MAX_TINYBARS) {
    return {
      ok: false,
      code: "X402_SELLER_OVER_CAP",
      reason: `service price exceeds the ${X402_SELLER_MAX_HBAR} HBAR per-call limit`,
    };
  }
  return { ok: true, amountTinybars };
}

export interface BackingProbe {
  ok: boolean;
  /** The endpoint answers 402 to an unpaid probe — it already has its own gate. */
  alreadyGated: boolean;
  code?: X402SellerGatewayCode;
  reason?: string;
}

/**
 * Unpaid probe of the seller's registered backing endpoint. A plain
 * service answers 200 (or another non-402 status) — gateable. A 402
 * means the seller already runs their own x402 gate and the buyer
 * pays that endpoint directly; this gateway refuses rather than
 * double-charging. Injectable fetch so tests never touch the network.
 */
export async function probeBackingService(
  endpoint: string,
  fetchFn: FetchFn = fetch,
): Promise<BackingProbe> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, alreadyGated: false, code: "X402_SELLER_NO_ENDPOINT", reason: "endpoint is not a URL" };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      alreadyGated: false,
      code: "X402_SELLER_NO_ENDPOINT",
      reason: "backing endpoint must be https",
    };
  }
  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      alreadyGated: false,
      code: "X402_SELLER_ENDPOINT_UNREACHABLE",
      reason: error instanceof Error ? error.message : "fetch failed",
    };
  }
  if (res.status === 402) {
    return {
      ok: false,
      alreadyGated: true,
      code: "X402_SELLER_ALREADY_GATED",
      reason: "backing endpoint already answers 402 — buyer pays it directly, no gateway",
    };
  }
  return { ok: true, alreadyGated: false };
}

/** Hop-by-hop / identity headers never forwarded to the backing service. */
const STRIPPED_PROXY_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "x-payment",
  "payment-signature",
  "payment-required",
  "payment-response",
]);

export interface ProxyResult {
  status: number;
  contentType: string | null;
  bodyText: string;
}

/**
 * Forward the paid request to the seller's backing service. Only the
 * registered endpoint is ever called (no caller-supplied URL), https
 * only, timeout-bounded. Throws on network failure — the route turns
 * that into a 502 WITH the settlement receipt, never a silent drop.
 */
export async function proxyToBackingService(
  endpoint: string,
  method: string,
  headers: Headers,
  body: string | null,
  fetchFn: FetchFn = fetch,
): Promise<ProxyResult> {
  const forwarded: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (!STRIPPED_PROXY_HEADERS.has(name.toLowerCase())) forwarded[name] = value;
  });
  const res = await fetchFn(endpoint, {
    method,
    headers: forwarded,
    body: method === "GET" || method === "HEAD" ? undefined : body,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    bodyText: await res.text(),
  };
}
