import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  buildReceiptSignMessageFor,
  getAer1Receipt,
  getNextReceiptSignNonce,
  submitReceiptSignature,
} from "@/lib/server/aer1-receipts";
import { requireAppOrigin } from "@/lib/server/townhall/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aer1/receipts/:id/sign
 * → { receiptId, outputHash, signerUsername, nextNonce, origin, message }
 *
 * The message the seller signs. The seller signs it in their own
 * browser with their own key (WalletConnect, same as a signed page
 * update) and POSTs the signature back here. The receipt itself mints
 * unsigned and stays unsigned until the signature lands alongside it.
 *
 * POST /api/aer1/receipts/:id/sign
 * Body: { message, signature }
 * → { ok, signature, replayed } | { ok:false, code, reason }
 *
 * Verifies: the message parses and is fresh (15 min), its receipt id
 * and output hash match the stored receipt, the signer is the
 * receipt's payee (the seller), the nonce is strictly increasing for
 * that seller, and the signature verifies against the seller's
 * mirror-node key. One signature per receipt.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function errorJson(code: string, reason: string, status: number) {
  return NextResponse.json({ ok: false, code, reason }, { status });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "aer1-sign",
    "IP_RATE_LIMIT_AER1_SIGN",
    30,
    "receipt-sign rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;
  const id = (await params).id;
  if (!UUID_RE.test(id)) return errorJson("receipt-not-found", "no such receipt", 404);
  const receipt = await getAer1Receipt(id);
  if (!receipt) return errorJson("receipt-not-found", "no such receipt", 404);
  const signerUsername = (req.nextUrl.searchParams.get("signer") ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(signerUsername)) {
    return errorJson("bad-signer", "signer username is required (?signer=<username>)", 400);
  }
  const origin = requireAppOrigin();
  if (!origin) return errorJson("origin-unavailable", "server origin is not configured", 500);
  const nonce = await getNextReceiptSignNonce(signerUsername);
  const { message } = buildReceiptSignMessageFor(receipt, {
    signerUsername,
    nonce,
    origin,
  });
  return NextResponse.json({
    receiptId: receipt.id,
    outputHash: receipt.output_hash,
    signerUsername,
    nextNonce: nonce,
    origin,
    message,
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "aer1-sign",
    "IP_RATE_LIMIT_AER1_SIGN",
    30,
    "receipt-sign rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;
  const id = (await params).id;
  if (!UUID_RE.test(id)) return errorJson("receipt-not-found", "no such receipt", 404);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorJson("bad-body", "request body must be JSON", 400);
  }
  if (!body || typeof body !== "object") return errorJson("bad-body", "request body must be an object", 400);
  const b = body as Record<string, unknown>;
  const message = typeof b.message === "string" ? b.message : "";
  const signature = typeof b.signature === "string" ? b.signature.trim().replace(/^0x/i, "").toLowerCase() : "";
  if (!message || !/^[0-9a-f]{128}$/.test(signature)) {
    return errorJson("bad-body", "message and a 128-hex signature are required", 400);
  }
  const origin = requireAppOrigin();
  if (!origin) return errorJson("origin-unavailable", "server origin is not configured", 500);
  const result = await submitReceiptSignature({ receiptId: id, message, signature, origin });
  if (!result.ok) {
    const status =
      result.code === "receipt-not-found"
        ? 404
        : result.code === "mirror-unavailable"
          ? 503
          : result.code === "already-signed" || result.code === "stale-nonce"
            ? 409
            : 400;
    return errorJson(result.code, result.reason, status);
  }
  return NextResponse.json({ ok: true, signature: result.signature, replayed: result.replayed });
}
