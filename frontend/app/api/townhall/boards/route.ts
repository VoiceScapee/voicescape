import { NextResponse } from "next/server";
import { defaultDeps, getBoards } from "@/lib/server/townhall/handlers";
import { publicCacheHeaders } from "@/lib/server/public-cache";

export const runtime = "nodejs";

/** GET /api/townhall/boards — the seed boards. */
export async function GET() {
  const { status, json } = getBoards();
  return NextResponse.json(json, {
    status,
    ...(status === 200 ? { headers: publicCacheHeaders(300, 3600) } : {}),
  });
}
