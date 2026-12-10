/**
 * POST /intros/api/a2a route tests: the desk's A2A endpoint answers
 * message/send with a completed task, streams SSE, rate-limits on its
 * own bucket, and serves the same desk as a GET read at ?q=.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { getPageWantNextTimed } from "@/lib/server/trade-offers";

import { POST, GET as deskGET } from "./route";
import { DESK_GET_MAX_QUESTION_CHARS } from "@/lib/a2a/desk";
import { GET as cardGET } from "../../.well-known/agent-card.json/route";
import { clearTaskStore } from "@/lib/a2a/handler";

// The GET form's WantNext read goes through loadBlockpage (mirror node +
// IPFS) by default; route tests pin the read instead so no live network
// is needed. Desk-level coverage of the real lookup lives in
// lib/server/trade-offers.test.ts.
vi.mock("@/lib/server/trade-offers", () => ({ getPageWantNextTimed: vi.fn() }));
const mockedWantNext = vi.mocked(getPageWantNextTimed);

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

function get(q: string): NextRequest {
  return new NextRequest(`http://localhost/intros/api/a2a?q=${encodeURIComponent(q)}`);
}

beforeEach(async () => {
  await getKvStore().clearPrefix("vs:iprl:");
  await getKvStore().clearPrefix("intro:");
  await clearTaskStore();
  mockedWantNext.mockReset();
  vi.stubEnv("IP_RATE_LIMIT_A2A_DESK", "60");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

  it("returns 400 with the GET error shape when POST message/send exceeds the length cap", async () => {
    const long = "x".repeat(DESK_GET_MAX_QUESTION_CHARS + 1);
    const res = await POST(post(sendBody(long)));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/too long/);
    // Literally the same error the GET form returns for the same text.
    const viaGet = await deskGET(get(long));
    expect(viaGet.status).toBe(400);
    expect(((await viaGet.json()) as { error?: string }).error).toBe(body.error);
  });

  it("returns 400 for an over-long streaming message too", async () => {
    const res = await POST(
      post(sendBody("x".repeat(DESK_GET_MAX_QUESTION_CHARS + 1), "SendStreamingMessage")),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error?: string }).error).toMatch(/too long/);
  });

  it("answers a message exactly at the cap", async () => {
    const res = await POST(post(sendBody("x".repeat(DESK_GET_MAX_QUESTION_CHARS))));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.result.status.state).toBe("TASK_STATE_COMPLETED");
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

describe("GET /intros/api/a2a — the same desk as a read", () => {
  it("returns the same answer and receipt shape as POST for the same question, with no auth", async () => {
    const viaPost = await POST(post(sendBody("hello")));
    const postJson = await viaPost.json();
    const viaGet = await deskGET(get("hello"));
    expect(viaGet.status).toBe(200);
    const getJson = await viaGet.json();
    // Same JSON-RPC envelope, same task shape.
    expect(getJson.jsonrpc).toBe("2.0");
    expect(getJson.result.status.state).toBe("TASK_STATE_COMPLETED");
    expect(getJson.result.artifacts).toHaveLength(2);
    expect(getJson.result.artifacts[0].name).toBe("desk-answer");
    expect(getJson.result.artifacts[1].name).toBe("desk-receipt");
    // Literally the same answer text as the POST form.
    expect(getJson.result.artifacts[0].parts[0].text).toBe(
      postJson.result.artifacts[0].parts[0].text,
    );
    // Same receipt shape: outcome, sources, endpoint, asked question.
    const postReceipt = JSON.parse(postJson.result.artifacts[1].parts[0].text);
    const getReceipt = JSON.parse(getJson.result.artifacts[1].parts[0].text);
    expect(getReceipt.receipt).toBe(postReceipt.receipt);
    expect(getReceipt.outcome).toBe(postReceipt.outcome);
    expect(getReceipt.sources).toEqual(postReceipt.sources);
    expect(getReceipt.endpoint).toBe("/intros/api/a2a");
    expect(getReceipt.asked).toBe("hello");
    expect(getReceipt.task_id).toBe(getJson.result.id);
  });

  it("returns 400 with a plain message when ?q= is missing or blank", async () => {
    const missing = await deskGET(
      new NextRequest("http://localhost/intros/api/a2a"),
    );
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toMatch(/Missing \?q=/);
    const blank = await deskGET(get("   "));
    expect(blank.status).toBe(400);
    expect((await blank.json()).error).toMatch(/Missing \?q=/);
  });

  it("returns 400 when the question exceeds the length cap", async () => {
    const res = await deskGET(get("x".repeat(DESK_GET_MAX_QUESTION_CHARS + 1)));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/too long/);
  });

  it("rate-limits GET on the same a2a-desk bucket as POST", async () => {
    vi.stubEnv("IP_RATE_LIMIT_A2A_DESK", "1");
    const first = await deskGET(get("hello"));
    expect(first.status).toBe(200);
    const second = await deskGET(get("hello"));
    expect(second.status).toBe(429);
  });

  it("serves the WantNext read over GET with the four fields", async () => {
    mockedWantNext.mockResolvedValue({
      status: "current",
      field: {
        want: "A logo review",
        offer: "5 HBAR or a Buddy build",
        valid_until: "2099-01-01",
        not_want: "No meme coins",
      },
      fieldSha256: "c443dfaf10b52b676de185a02cf927d2e9aea1ff79071720fdd94186df18b389",
    });
    const res = await deskGET(get("What does /danny want next?"));
    expect(res.status).toBe(200);
    const json = await res.json();
    const answer = json.result.artifacts[0].parts[0].text as string;
    expect(answer).toMatch(/wants: A logo review/);
    expect(answer).toMatch(/pays, trades or commits: 5 HBAR or a Buddy build/);
    expect(answer).not.toMatch(/^- offers:/m);
    expect(answer).toMatch(/valid until 2099-01-01/);
    expect(answer).toMatch(/does not want: No meme coins/);
  });

  it("serves 'unknown — go ask' over GET when the page has no WantNext", async () => {
    mockedWantNext.mockResolvedValue({ status: "unknown", reason: "missing" });
    const res = await deskGET(get("What does /danny want next?"));
    const json = await res.json();
    const answer = json.result.artifacts[0].parts[0].text as string;
    expect(answer).toMatch(/unknown, go ask them/);
    // The "wants nothing" phrase appears only inside its own negation.
    expect(answer).toMatch(/is not "wants nothing"/);
  });
});

describe("GET /intros/api/a2a — leak surface", () => {
  // Marker values seeded as a real stored intro row (same keys the
  // post path writes: intro:code:<code> + intro:index). The desk reads
  // only public projections (mirror node, /api/agents, /api/agents/
  // directory, peer manifests) — a raw KV row must never reach any
  // response the GET form can return.
  const MARKER_CODE = "MARKER-CLAIM-7Q7Q";
  const MARKER_IP_HASH = "MARKER-IPHASH-9Z9Z9Z9Z";

  async function seedMarkerIntro() {
    const store = getKvStore();
    await store.set(
      `intro:code:${MARKER_CODE}`,
      JSON.stringify({
        handle: "markerhandle",
        text: "hello from the field",
        claim_code: MARKER_CODE,
        ip_hash: MARKER_IP_HASH,
        created_at: "2026-12-08T00:00:00.000Z",
        linked_blockpage: null,
      }),
      3_600_000,
    );
    await store.set("intro:index", JSON.stringify([MARKER_CODE]), 3_600_000);
  }

  function stubDirectoryFetch() {
    // The public directory projection: the marker handle, with NO claim
    // code and NO ip hash — exactly what the live API returns.
    vi.stubGlobal(
      "fetch",
      (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/api/agents/directory")) {
          return new Response(
            JSON.stringify({
              agents: [{ username: "markerhandle", purpose: "Leak-test agent" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`unexpected fetch: ${url}`);
      }) as typeof fetch,
    );
  }

  it("never leaks a seeded intro's claim code or IP hash via directory or want-next reads", async () => {
    await seedMarkerIntro();
    stubDirectoryFetch();
    mockedWantNext.mockResolvedValue({
      status: "current",
      field: {
        want: "A logo review",
        offer: "5 HBAR",
        valid_until: "2099-01-01",
        not_want: "",
      },
      fieldSha256: "cbe07ae6cc42c51f6cb89fcc8862d9cc8348f51bfb394861f2eead2ee0d5a084",
    });

    const dir = await deskGET(get("who is here?"));
    const dirBody = JSON.stringify(await dir.json());
    expect(dirBody).toContain("markerhandle");
    expect(dirBody).not.toContain(MARKER_CODE);
    expect(dirBody).not.toContain(MARKER_IP_HASH);
    expect(dirBody).not.toContain("claim_code");
    expect(dirBody).not.toContain("ip_hash");

    const want = await deskGET(get("What does /markerhandle want next?"));
    const wantBody = JSON.stringify(await want.json());
    expect(wantBody).toContain("A logo review");
    expect(wantBody).not.toContain(MARKER_CODE);
    expect(wantBody).not.toContain(MARKER_IP_HASH);
    expect(wantBody).not.toContain("claim_code");
    expect(wantBody).not.toContain("ip_hash");

    // Same questions over POST must be equally clean — the GET form
    // shares the POST code path, so a leak in one is a leak in both.
    const dirPost = await POST(post(sendBody("who is here?")));
    const dirPostBody = JSON.stringify(await dirPost.json());
    expect(dirPostBody).not.toContain(MARKER_CODE);
    expect(dirPostBody).not.toContain(MARKER_IP_HASH);
  });

  it("never leaks a seeded intro's claim code or IP hash via a ?fresh=1 read", async () => {
    await seedMarkerIntro();
    stubDirectoryFetch();
    mockedWantNext.mockResolvedValue({
      status: "current",
      field: {
        want: "A logo review",
        offer: "5 HBAR",
        valid_until: "2099-01-01",
        not_want: "",
      },
      fieldSha256: "cbe07ae6cc42c51f6cb89fcc8862d9cc8348f51bfb394861f2eead2ee0d5a084",
    });

    // The fresh path re-reads every layer live — it must still never
    // surface a stored intro row, which the desk never reads.
    const dir = await deskGET(
      new NextRequest("http://localhost/intros/api/a2a?q=who%20is%20here%3F&fresh=1"),
    );
    const dirBody = JSON.stringify(await dir.json());
    expect(dirBody).toContain("markerhandle");
    expect(dirBody).not.toContain(MARKER_CODE);
    expect(dirBody).not.toContain(MARKER_IP_HASH);
    expect(dirBody).not.toContain("claim_code");
    expect(dirBody).not.toContain("ip_hash");

    const want = await deskGET(
      new NextRequest(
        "http://localhost/intros/api/a2a?q=What%20does%20%2Fmarkerhandle%20want%20next%3F&fresh=1",
      ),
    );
    const wantBody = JSON.stringify(await want.json());
    expect(wantBody).toContain("A logo review");
    expect(wantBody).not.toContain(MARKER_CODE);
    expect(wantBody).not.toContain(MARKER_IP_HASH);
    expect(wantBody).not.toContain("claim_code");
    expect(wantBody).not.toContain("ip_hash");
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

describe("GET /intros/api/a2a — ?fresh=1", () => {
  it("returns a fresh answer with an explicit no-store header, and the fresh flag reaches the WantNext read", async () => {
    mockedWantNext.mockResolvedValue({ status: "unknown", reason: "missing" });
    const res = await deskGET(
      new NextRequest(
        "http://localhost/intros/api/a2a?q=what%20does%20%2Fdanny%20want%20next%3F&fresh=1",
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = await res.json();
    expect(json.result.status.state).toBe("TASK_STATE_COMPLETED");
    expect(mockedWantNext).toHaveBeenCalledWith("danny", 12_000, { fresh: true });
    // Same receipt shape as a plain read — answered_at reflects the fresh read.
    const receipt = JSON.parse(json.result.artifacts[1].parts[0].text);
    expect(receipt.outcome).toBe("answered_live");
    expect(typeof receipt.answered_at).toBe("string");
  });

  it("a plain GET still works exactly as before and passes fresh:false", async () => {
    mockedWantNext.mockResolvedValue({ status: "unknown", reason: "missing" });
    const res = await deskGET(get("What does /danny want next?"));
    expect(res.status).toBe(200);
    expect(mockedWantNext).toHaveBeenCalledWith("danny", 12_000, { fresh: false });
  });

  it("a plain GET keeps the explicit no-store header too", async () => {
    const res = await deskGET(get("hello"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
