/**
 * Per-IP rate limit for the agent chat endpoint (20/hour), backed by the
 * shared KV store — NOT in-memory.
 *
 * Previously an in-memory Map (per-instance, reset on restart), which let
 * an attacker multiply the 20/hr budget across serverless instances and
 * restarts while burning the platform's Groq key (audit M6, 2026-12-03).
 * Now the same fixed-window check as the main limiter
 * (lib/server/rate-limit.ts checkIpRateLimit): the window epoch is part
 * of the key, limits hold across instances and deploys, and a store
 * outage FAILS CLOSED — checkIpRateLimit throws and the route answers
 * 503 instead of serving unlimited chat. The chat and build-job routes
 * share one "agent-chat" bucket (as before: both drew from the same
 * in-memory Map); build-credit keeps its own roomier bucket.
 *
 * Semantics note: the old Map was a sliding 1-hour window (timestamps
 * pruned per call); the shared store is a fixed hourly window, matching
 * every other IP gate in the codebase. Limits are unchanged: 20/hr chat,
 * 60/hr build-credit.
 */
import type { NextRequest } from "next/server";
import {
  checkIpRateLimit,
  clientIpFromHeaders,
} from "../server/rate-limit";
import { getKvStore } from "../server/store";

export const AGENT_CHAT_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60 * 60 * 1000;

/** Test hook: clear the shared agent-chat rate-limit buckets. */
export async function resetAgentChatRateLimit(): Promise<void> {
  await getKvStore().clearPrefix("vs:iprl:agent-chat:");
}

export function agentChatClientIp(req: NextRequest): string {
  // Trust order: x-vercel-forwarded-for, then the LAST x-forwarded-for
  // entry (appended by the edge), then x-real-ip. Never the FIRST entry:
  // it is attacker-controlled and spoofing it used to mint a fresh
  // 20/hour budget per request.
  return clientIpFromHeaders(req.headers);
}

/**
 * Returns true when the IP has exceeded its hourly budget.
 * Throws when the store is unreachable — the caller must fail closed
 * (503), never treat a store outage as unlimited.
 */
export async function agentChatRateLimited(ip: string): Promise<boolean> {
  const res = await checkIpRateLimit(
    ip,
    "agent-chat",
    AGENT_CHAT_RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  return !res.allowed;
}

// ---------------------------------------------------------------------------
// Build-credit status checks (GET /api/agent/chat/build-credit).
// ---------------------------------------------------------------------------

/**
 * Separate, roomier budget from chat: the widget polls this after the
 * visitor pays (mirror-node discovery lags), so it must not eat the
 * chat message budget.
 */
export const BUILD_CREDIT_RATE_LIMIT = 60;

/** Test hook: clear the shared build-credit rate-limit buckets. */
export async function resetBuildCreditRateLimit(): Promise<void> {
  await getKvStore().clearPrefix("vs:iprl:agent-build-credit:");
}

/**
 * Returns true when the IP has exceeded its hourly build-credit budget.
 * Throws when the store is unreachable — the caller must fail closed
 * (503), never treat a store outage as unlimited.
 */
export async function buildCreditRateLimited(ip: string): Promise<boolean> {
  const res = await checkIpRateLimit(
    ip,
    "agent-build-credit",
    BUILD_CREDIT_RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  return !res.allowed;
}
