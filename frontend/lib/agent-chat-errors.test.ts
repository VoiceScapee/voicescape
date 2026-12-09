/**
 * AgentChat named failure messages (G11) — unit tests.
 *
 * Every named server code from app/api/agent/chat/route.ts maps to a
 * distinct plain-words message; only an unnamed failure falls back to
 * the generic string.
 */
import { describe, expect, it } from "vitest";
import {
  CHAT_FAILED,
  CHAT_RATE_LIMITED,
  CHAT_SERVER_UNAVAILABLE,
  CHAT_TIMED_OUT,
  CHAT_UNAVAILABLE,
  CHAT_UPSTREAM_FAILED,
  chatFailureMessage,
} from "./agent-chat-errors";

describe("chatFailureMessage", () => {
  it("429 / rate_limited → slow-down message", () => {
    expect(chatFailureMessage(429, "rate_limited")).toBe(CHAT_RATE_LIMITED);
    expect(chatFailureMessage(429, null)).toBe(CHAT_RATE_LIMITED);
  });

  it("504 / chat_timeout → timed-out message", () => {
    expect(chatFailureMessage(504, "chat_timeout")).toBe(CHAT_TIMED_OUT);
  });

  it("503 / chat_unavailable (no Groq key) → nap message", () => {
    expect(chatFailureMessage(503, "chat_unavailable")).toBe(CHAT_UNAVAILABLE);
  });

  it("502 / chat_failed (retryable provider 5xx) → hiccup message, distinct from generic", () => {
    expect(chatFailureMessage(502, "chat_failed")).toBe(CHAT_UPSTREAM_FAILED);
    expect(CHAT_UPSTREAM_FAILED).not.toBe(CHAT_FAILED);
  });

  it("meter errors use the server reply verbatim when present", () => {
    expect(
      chatFailureMessage(503, "chat_meter_unavailable", "I can't check the chat meter right now — try again in a bit."),
    ).toBe("I can't check the chat meter right now — try again in a bit.");
    expect(
      chatFailureMessage(503, "preview_meter_unavailable", "I can't check build payments right now — try again in a bit. Nothing was charged."),
    ).toBe("I can't check build payments right now — try again in a bit. Nothing was charged.");
  });

  it("503 without a code or reply → our-side message, not the generic one", () => {
    expect(chatFailureMessage(503, "temporarily_unavailable")).toBe(CHAT_SERVER_UNAVAILABLE);
    expect(chatFailureMessage(503, null)).toBe(CHAT_SERVER_UNAVAILABLE);
    expect(CHAT_SERVER_UNAVAILABLE).not.toBe(CHAT_FAILED);
  });

  it("unnamed failure → the generic message (last resort only)", () => {
    expect(chatFailureMessage(500, null)).toBe(CHAT_FAILED);
    expect(chatFailureMessage(400, "invalid_body")).toBe(CHAT_FAILED);
  });
});
