/**
 * Live community-pulse numbers for the landing page, read straight from the
 * official Hedera mainnet mirror node (proven Hedera-native path):
 *   - pages: successful contract results on the Voicescape Registry
 *     (0.0.10854058) whose calldata opens with the registerPage selector —
 *     i.e. blockpages registered on chain.
 *   - tips: successful contract results on the Tips contract
 *     (0.0.10854060) whose calldata opens with the tipPage selector —
 *     i.e. tips settled on chain (marketplace purchases and the contract's
 *     own deployment row are not tips and are excluded).
 */

export const MIRROR_BASE = "https://mainnet.mirrornode.hedera.com/api/v1";
export const REGISTRY_ID = "0.0.10854058";
export const TIPS_ID = "0.0.10854060";
export const PAGE_LIMIT = 100;
export const FETCH_TIMEOUT_MS = 10_000;

/**
 * keccak selector of registerPage(string,string,uint8,address,string).
 * Hard-coded (verified: keccak256("registerPage(string,string,uint8,address,string)")[0:4]
 * = 0xc02fdb27) — no hashing library needed at runtime. The test asserts the
 * constant equals 0xc02fdb27.
 */
export const REGISTER_PAGE_SELECTOR = "0xc02fdb27";

/**
 * keccak selector of tipPage(string).
 * Hard-coded (verified: keccak256("tipPage(string)")[0:4] = 0x8b0de5cb)
 * — no hashing library needed at runtime. The test asserts the constant
 * equals 0x8b0de5cb.
 */
export const TIPS_TIP_PAGE_SELECTOR = "0x8b0de5cb";

/**
 * keccak selector of buyListing(address,string) — the contract-path
 * marketplace purchase (badges, listings) on the Tips contract.
 * Hard-coded (verified: the selector the repo's own tx-proof layer names
 * for buyListing, frontend/lib/tx-proof.ts) — no hashing library needed
 * at runtime. The test asserts the constant equals 0x8e893f02.
 *
 * A buyListing call is a settled purchase, not a tip: it must never
 * enter the `tips` count (same exclusion the tipping-review layer
 * enforces), but it IS a settled payment on the direct rail, so the
 * payment-rails card counts it under "direct" alongside tipPage.
 */
export const BUY_LISTING_SELECTOR = "0x8e893f02";

/**
 * Treasury account — the 2% platform-fee recipient on every settled
 * payment (contract path splits it atomically; the x402 rail forwards
 * it after settlement). Public: the same id the x402 forward code
 * names (X402_TREASURY_ID in lib/server/x402-sales.ts).
 */
export const TREASURY_ID = "0.0.10424063";

interface MirrorResultRow {
  // The contract-results endpoint signals failure via a non-empty
  // error_message (revert data); successful calls carry "" or omit it.
  // (There is no `result: "SUCCESS"` field on this endpoint — that shape
  // belongs to /api/v1/transactions.)
  error_message?: string | null;
  function_parameters?: string | null;
}

interface MirrorResultsPage {
  results?: MirrorResultRow[];
  links?: { next?: string | null };
}

/**
 * Paginate the mirror node's contract-results list and count the successful
 * rows (optionally restricted to calls whose calldata opens with
 * `functionSelector`). fetch is injectable so tests can drive this with
 * fixture pages instead of the live mirror node.
 *
 * Throws on any transport or HTTP failure — the route handler turns that
 * into the fail-soft null payload.
 */
export async function countSuccessfulResults(
  fetchFn: typeof fetch,
  contractId: string,
  functionSelector: string | null,
): Promise<number> {
  let count = 0;
  let url: string | null =
    `${MIRROR_BASE}/contracts/${contractId}/results?limit=${PAGE_LIMIT}&order=asc`;
  const seen = new Set<string>();
  while (url) {
    if (seen.has(url)) break; // defensive: never loop on a bad `next`
    seen.add(url);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchFn(url, {
        headers: { accept: "application/json" },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`mirror node GET ${url}: HTTP ${res.status}`);
      const body = (await res.json()) as MirrorResultsPage;
      for (const row of body.results ?? []) {
        if (row.error_message) continue; // reverted/failed call — not a success
        if (functionSelector) {
          const params = (row.function_parameters ?? "").toLowerCase();
          if (!params.startsWith(functionSelector.toLowerCase())) continue;
        }
        count++;
      }
      const next = body.links?.next ?? null;
      // Mirror `next` links are relative (/api/v1/contracts/...); resolve
      // against the base to an absolute URL.
      url = next ? new URL(next, MIRROR_BASE).toString() : null;
    } finally {
      clearTimeout(timer);
    }
  }
  return count;
}
