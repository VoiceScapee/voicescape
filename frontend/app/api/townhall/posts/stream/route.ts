import { NextRequest } from "next/server";
import {
  defaultDeps,
  queryPostViews,
} from "@/lib/server/townhall/handlers";
import { createSseStream, sinceParam } from "@/lib/server/townhall/sse";

export const runtime = "nodejs";

/**
 * GET /api/townhall/posts/stream?board=<board>&since=<seq> — Server-Sent Events.
 * Emits `data: {seq, board, wall, author, body, replyTo, ts}` for each new
 * forum post (polls the forum topic every 5s), plus `: keepalive` comments.
 * Same shape as GET /api/townhall/posts; mod-hides apply.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const board = url.searchParams.get("board");
  const deps = defaultDeps();
  // Dual-path (Dec 9 2026): free off-chain posts carry no HCS seq, so the
  // stream tracks a timestamp watermark for them (closure-held, per
  // connection) — without it the stream would re-send every free post on
  // each 5s tick. The watermark starts empty: the first poll includes all
  // visible free posts, later polls only newer ones.
  let lastOffchainTs = "";
  return createSseStream(
    req.signal,
    async (afterSeq) => {
      const views = await queryPostViews(deps, board, afterSeq, lastOffchainTs);
      for (const v of views) {
        if (v.authorKind === "offchain" && v.ts > lastOffchainTs) lastOffchainTs = v.ts;
      }
      return views;
    },
    sinceParam(req.url),
  );
}
