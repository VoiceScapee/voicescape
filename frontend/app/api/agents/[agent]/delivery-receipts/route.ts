import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { isValidUsername } from "@/lib/identity";
import { listDeliveryReceipts } from "@/lib/server/delivery-receipts";

export const runtime = "nodejs";

type Params = { params: Promise<{ agent: string }> };

/**
 * GET /api/agents/[agent]/delivery-receipts?limit=
 *
 * Public, newest-first confirmed delivery attestations for a seller's
 * blockpage. Each receipt is a step-2-verified HCS attestation linking
 * a Tips payment to a commitment hash of the delivered output — verify
 * it yourself on HashScan (both links are in the receipt). Never
 * fabricated: a seller with no confirmed attestations returns an empty
 * list, and the blockpage renders nothing at all.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const { agent } = await params;
  const username = agent.trim().toLowerCase();
  if (!isValidUsername(username)) {
    return NextResponse.json({ error: "invalid agent username" }, { status: 400 });
  }

  const gated = await ipGate(
    req,
    "delivery-receipts-read",
    "IP_RATE_LIMIT_DELIVERY_RECEIPTS_READ",
    300,
    "too many requests — try again later",
  );
  if (gated) return gated;

  const sp = new URL(req.url).searchParams;
  const limit = Number.parseInt(sp.get("limit") ?? "20", 10);
  let list;
  try {
    list = await listDeliveryReceipts(username, Number.isFinite(limit) ? limit : 20);
  } catch {
    return NextResponse.json({ error: "delivery receipts temporarily unavailable" }, { status: 503 });
  }
  return NextResponse.json(list);
}
