import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  answerDeskMessage,
  buildStreamEvents,
  DESK_GET_MAX_QUESTION_CHARS,
  DESK_TOO_LONG_MESSAGE,
  deskQuestionText,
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
 * starves danny's /api/a2a endpoint). Tasks live in the bounded
 * KV-backed store shared with /api/a2a (1 h TTL, write-through memory
 * fallback) — documented as such in lib/a2a/desk.ts.
 *
 * GET /intros/api/a2a?q=<question> is the same desk as a read: it builds
 * the equivalent message/send JSON-RPC request from ?q= and runs it
 * through the same handler (handleDeskA2A), so the answer and the receipt
 * are literally the same shape the POST returns. No post, no key, no
 * session required. Same ipGate bucket, same read-only determinism.
 * Missing ?q= is a 400 with a plain message; questions are capped at
 * 2000 characters.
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

  // POST enforces the same 2000-character cap as GET (?q=): an
  // over-long question gets HTTP 400 with the exact GET error shape,
  // for both message/send and the streaming form below.
  const question = deskQuestionText(body);
  if (question !== null && question.length > DESK_GET_MAX_QUESTION_CHARS) {
    return NextResponse.json({ error: DESK_TOO_LONG_MESSAGE }, { status: 400 });
  }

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

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "a2a-desk",
    "IP_RATE_LIMIT_A2A_DESK",
    60,
    "too many desk A2A requests from this network — try again later",
  );
  if (gated) return gated;

  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (!q) {
    return NextResponse.json(
      {
        error:
          "Missing ?q= — ask the desk a question, e.g. /intros/api/a2a?q=Who+is+here%3F",
      },
      { status: 400 },
    );
  }
  if (q.length > DESK_GET_MAX_QUESTION_CHARS) {
    return NextResponse.json(
      {
        error: DESK_TOO_LONG_MESSAGE,
      },
      { status: 400 },
    );
  }

  // The same question as a read: build the equivalent message/send
  // JSON-RPC request and run it through the same handler the POST uses,
  // so the answer and receipt are literally the POST shape.
  const deps = { origin: new URL(req.url).origin };
  return NextResponse.json(
    await handleDeskA2A(
      {
        jsonrpc: "2.0",
        id: null,
        method: "message/send",
        params: { message: { role: "ROLE_USER", parts: [{ text: q }] } },
      },
      deps,
    ),
  );
}
