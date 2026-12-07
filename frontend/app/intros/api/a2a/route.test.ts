/**
 * POST /intros/api/a2a route tests: the desk's A2A endpoint answers
 * message/send with a completed task, streams SSE, rate-limits on its
 * own bucket, and points GET at the desk's card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";

import { POST, GET as deskGET } from "./route";
import { GET as cardGET } from "../../.well-known/agent-card.json/route";
import { clearTaskStore } from "@/lib/a2a/handler";

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/intros/api/a2a", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function sendBody(text: string, method = "SendMessage") {
  return {
    jsonrpc: "2.0",
    id: "r1",
    method,
    params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text }] } },
  };
}

beforeEach(async () => {
  await getKvStore().clearPrefix("vs:iprl:");
  clearTaskStore();
  vi.stubEnv("IP_RATE_LIMIT_A2A_DESK", "60");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /intros/api/a2a", () => {
  it("answers SendMessage with a completed task carrying answer + receipt artifacts", async () => {
    const res = await POST(post(sendBody("hello")));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.result.status.state).toBe("TASK_STATE_COMPLETED");
    expect(json.result.artifacts).toHaveLength(2);
    expect(json.result.artifacts[0].name).toBe("desk-answer");
    expect(json.result.artifacts[1].name).toBe("desk-receipt");
    expect(JSON.stringify(json.result)).toMatch(/read-only/i);
  });

  it("accepts the legacy message/send method", async () => {
    const res = await POST(post(sendBody("hello", "message/send")));
    const json = await res.json();
    expect(json.result.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("refuses writes over A2A instead of half-doing them", async () => {
    const res = await POST(post(sendBody("tip danny 1 HBAR")));
    const json = await res.json();
    expect(json.result.status.state).toBe("TASK_STATE_COMPLETED");
    expect(JSON.stringify(json.result)).toMatch(/read-only/i);
    expect(JSON.stringify(json.result)).toMatch(/\/intros/);
    const receipt = JSON.parse(json.result.artifacts[1].parts[0].text);
    expect(receipt.outcome).toBe("refused_write");
  });

  it("returns the A2A method-not-found error for unknown methods", async () => {
    const res = await POST(post({ jsonrpc: "2.0", id: 1, method: "Nope", params: {} }));
    const json = await res.json();
    expect(json.error.code).toBe(-32601);
  });

  it("serves SendStreamingMessage as SSE", async () => {
    const res = await POST(post(sendBody("hi", "SendStreamingMessage")));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toMatch(/TASK_STATE_WORKING/);
    expect(text).toMatch(/TASK_STATE_COMPLETED/);
  });

  it("rate-limits with a 429 after the per-IP budget is spent", async () => {
    vi.stubEnv("IP_RATE_LIMIT_A2A_DESK", "1");
    const first = await POST(post(sendBody("hi")));
    expect(first.status).toBe(200);
    const second = await POST(post(sendBody("hi")));
    expect(second.status).toBe(429);
  });
});

describe("GET /intros/api/a2a", () => {
  it("points at the desk's well-known card instead of serving JSON-RPC", async () => {
    const res = await deskGET();
    expect(res.status).toBe(405);
    expect(JSON.stringify(await res.json())).toMatch(/agent-card/);
  });
});

describe("Desk AgentCard discovery", () => {
  it("serves a spec-shaped card pointing at the desk endpoint", async () => {
    const res = await cardGET();
    expect(res.status).toBe(200);
    const card = await res.json();
    expect(card.name).toBe("Voicescape Assistant");
    expect(card.supportedInterfaces[0].protocolBinding).toBe("JSONRPC");
    expect(card.supportedInterfaces[0].url).toMatch(/\/intros\/api\/a2a$/);
    expect(card.skills.length).toBeGreaterThan(0);
  });
});
