import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { USERNAME_RE } from "@/lib/server/mcp-tools";
import { preflightBuy, preflightTip } from "@/lib/server/preflight";
import { defaultDeps, verifyBuySeller } from "@/lib/server/townhall/handlers";

export const runtime = "nodejs";

const EVM_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * POST /api/tips/preflight
 *
 * Public, read-only: policy check + mirror-node dry-run of the exact
 * tipPage / buyListing contract call, then the exact 98/2 quote.
 * Never signs or submits anything — the dry-run is a mirror-node
 * contracts/call simulation (read-only).
 *
 * Body: { kind: "tip", username, amount_hbar, from_evm_address? }
 *    or { kind: "buy", seller_evm, listing_ref, amount_hbar, from_evm_address? }
 * Buy is seller-bound: listing_ref must be a live listing id and
 * seller_evm must match its Registry-resolved owner (verifyBuySeller),
 * else PREFLIGHT_SELLER_MISMATCH — the contract alone does not bind.
 * amount_hbar is a decimal HBAR string (e.g. "1.5") or number.
 * from_evm_address is the payer's EVM address; without it the dry-run
 * is skipped (not faked) and the result still carries the policy
 * decision + quote.
 *
 * 200 → PreflightResult { ok, code, reason, policy, dryRun, quote }
 *        (ok:false is a normal outcome, not an error — see `code`).
 * 400 → malformed body / invalid username, seller, or amount.
 * 429 → per-IP rate limit.
 */

type PreflightBody = {
  kind?: unknown;
  username?: unknown;
  seller_evm?: unknown;
  listing_ref?: unknown;
  amount_hbar?: unknown;
  from_evm_address?: unknown;
};

/** Exact decimal HBAR → tinybars, or null when not a positive amount (≤8 decimals). */
function parseAmountHbar(v: unknown): bigint | null {
  const s =
    typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  const m = s.match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!m) return null;
  try {
    const tiny = BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0"));
    return tiny > 0n ? tiny : null;
  } catch {
    return null;
  }
}

function invalid(reason: string): NextResponse {
  return NextResponse.json(
    { ok: false, code: "PREFLIGHT_INVALID_INPUT", reason },
    { status: 400 },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "tips-preflight",
    "IP_RATE_LIMIT_TIPS_PREFLIGHT",
    30,
    "tips pre-flight rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;

  let body: PreflightBody;
  try {
    body = (await req.json()) as PreflightBody;
  } catch {
    return invalid("request body must be JSON");
  }
  if (!body || typeof body !== "object") return invalid("request body must be JSON");

  const amountTinybars = parseAmountHbar(body.amount_hbar);
  if (amountTinybars === null) {
    return invalid(`amount_hbar "${String(body.amount_hbar ?? "")}" is not a positive HBAR amount`);
  }

  const fromRaw = body.from_evm_address;
  const fromEvmAddress =
    fromRaw === undefined || fromRaw === null ? undefined : String(fromRaw).trim();
  if (fromEvmAddress !== undefined && !EVM_RE.test(fromEvmAddress)) {
    return invalid(`from_evm_address "${fromEvmAddress}" is not a 0x EVM address`);
  }

  if (body.kind === "tip") {
    const username = String(body.username ?? "").trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      return invalid(`username "${String(body.username ?? "")}" is not a valid blockpage username`);
    }
    const result = await preflightTip({ username, amountTinybars, fromEvmAddress });
    return NextResponse.json(result);
  }

  if (body.kind === "buy") {
    const sellerEvmAddress = String(body.seller_evm ?? "").trim();
    if (!EVM_RE.test(sellerEvmAddress)) {
      return invalid(`seller_evm "${sellerEvmAddress}" is not a 0x EVM address`);
    }
    const listingRef = String(body.listing_ref ?? "").trim();
    if (!listingRef) {
      return invalid("listing_ref is required");
    }
    const deps = defaultDeps();
    const verdict = await verifyBuySeller(deps, listingRef);
    const v = verdict.json as { verified?: boolean; sellerAddress?: string; reason?: string };
    if (!v.verified || !v.sellerAddress) {
      return NextResponse.json({
        ok: false,
        code: "PREFLIGHT_SELLER_MISMATCH",
        reason: v.reason ?? `listing "${listingRef}" seller could not be verified — do not sign`,
      });
    }
    // Same-account check so alias/long-zero forms of the owner both pass.
    const [callerId, ownerId] = await Promise.all([
      deps.mirror.resolveAccountId(sellerEvmAddress),
      deps.mirror.resolveAccountId(v.sellerAddress),
    ]).catch(() => [null, null] as const);
    const expectedSellerEvmAddress =
      callerId && ownerId && callerId === ownerId ? sellerEvmAddress : v.sellerAddress;
    const result = await preflightBuy({
      sellerEvmAddress,
      expectedSellerEvmAddress,
      listingRef,
      amountTinybars,
      fromEvmAddress,
    });
    return NextResponse.json(result);
  }

  return invalid('kind must be "tip" or "buy"');
}
