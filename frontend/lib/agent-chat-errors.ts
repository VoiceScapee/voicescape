/**
 * AgentChat named failure messages (G11).
 *
 * The widget used to collapse every non-timeout /api/agent/chat
 * failure into one generic "Something went wrong — tap to retry.",
 * even though the server distinguishes quota-exhausted, timeout, and
 * retryable 5xx. This module maps the server's named error codes to
 * plain-words messages so the visitor is told what actually happened.
 *
 * Server codes (app/api/agent/chat/route.ts):
 * - 429 `rate_limited` — per-IP chat limiter.
 * - 503 `chat_unavailable` — no GROQ_API_KEY (fail-closed).
 * - 503 `temporarily_unavailable` — limiter store unreachable.
 * - 503 `chat_meter_unavailable` / `preview_meter_unavailable` —
 *   meter store unreachable; the body carries a server `reply` that
 *   is shown verbatim when present.
 * - 504 `chat_timeout` — the 55s Groq call aborted.
 * - 502 `chat_failed` — retryable Groq 5xx (one retry already spent).
 * - 200 + resting reply — daily token quota exhausted. That path is
 *   NOT an error: the server returns a normal 200 reply ("My AI brain
 *   just hit its daily limit…"), so no mapping is needed here.
 * - Anything else → the generic message (last resort, not first).
 */

/** Slow down — the per-IP chat limiter fired. */
export const CHAT_RATE_LIMITED = "Slow down a little — try again in a bit.";
/** Buddy is down with no key / no service behind him. */
export const CHAT_UNAVAILABLE =
  "Buddy's taking a nap right now — but you don't need him. The builder works fine on its own.";
/** The 55s model call timed out. */
export const CHAT_TIMED_OUT = "That took too long — tap to retry.";
/** Retryable provider 5xx (the server already spent its one retry). */
export const CHAT_UPSTREAM_FAILED = "Buddy's AI service hiccuped — tap to retry.";
/** Our side is unreachable (store/meter down) — not the visitor's fault. */
export const CHAT_SERVER_UNAVAILABLE =
  "Buddy's unavailable on our side right now — tap to retry in a bit.";
/** Last resort: an unnamed failure. */
export const CHAT_FAILED = "Something went wrong — tap to retry.";

/**
 * Map an /api/agent/chat failure to the plain-words message the widget
 * shows. `serverReply` is the body's `reply` field when the server
 * sent one (meter errors) — server copy wins over our generic text.
 */
export function chatFailureMessage(
  status: number,
  errorCode: string | null | undefined,
  serverReply?: string | null,
): string {
  if (status === 429 || errorCode === "rate_limited") return CHAT_RATE_LIMITED;
  if (errorCode === "chat_timeout") return CHAT_TIMED_OUT;
  if (errorCode === "chat_unavailable") return CHAT_UNAVAILABLE;
  if (errorCode === "chat_failed") return CHAT_UPSTREAM_FAILED;
  if (typeof serverReply === "string" && serverReply.trim()) return serverReply;
  if (status === 503) return CHAT_SERVER_UNAVAILABLE;
  return CHAT_FAILED;
}
