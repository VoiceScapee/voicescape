import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  answerDeskMessage,
  buildStreamEvents,
  handleDeskA2A,
  isStreamMethod,
} from "@/lib/a2a/desk";

/**
 * POST /intros/api/a2a — A2A JSON-RPC 2.0 endpoint for the Ask Voicescape
 * help desk (the hub coordinator on /intros).
 *
 * Spec: A2A Protocol v1.0.1 (Linux Foundation), §5.3 method mapping.
 * Accepts both v1.0 PascalCase methods (SendMessage, SendStreamingMessage,
 * GetTask, ListTasks, CancelTask) and the legacy v0.3 wire names
 * (message/send, message/stream, tasks/get, tasks/list, tasks/cancel).
 *
 * This endpoint is READ-ONLY and deterministic: it answers desk questions
 * from live Hedera mainnet mirror-node reads, the site's own public APIs,
 * and Agent Atlas's public check API — no LLM, no key, no chain writes,
 * no money movement. Tips, claims, and intros need the visitor's wallet
 * and confirmation in the browser chat at /intros; this endpoint refuses
 * them plainly. See lib/a2a/desk.ts.
 *
 * Guardrails: per-IP flood gate (its own bucket so desk traffic never
 * starves danny's /api/a2a endpoint). Tasks live in the bounded in-memory
 * store shared with /api/a2a — best-effort on serverless, documented as
 * such in lib/a2a/desk.ts.
 */
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const gated = await ipGate(
    req,
    "a2a-desk",
    "IP_RATE_LIMIT_A2A_DESK",
    60,
    "too many desk A2A requests from this network — try again later",
  );
  if (gated) return gated;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 200 },
    );
  }

  const deps = { origin: new URL(req.url).origin };

  // Streaming form: answer synchronously, then emit the A2A §6.2 SSE
  // event sequence (task/working → artifact update → status/completed).
  if (isStreamMethod(body)) {
    const params = ((body as { params?: Record<string, unknown> }).params ?? {}) as Record<
      string,
      unknown
    >;
    const task = await answerDeskMessage(params, deps);
    const events = buildStreamEvents(task);
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of events) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  return NextResponse.json(await handleDeskA2A(body, deps));
}

export async function GET() {
  return NextResponse.json(
    {
      error:
        "A2A JSON-RPC lives at POST /intros/api/a2a — discover the desk at /intros/.well-known/agent-card.json",
    },
    { status: 405 },
  );
}
