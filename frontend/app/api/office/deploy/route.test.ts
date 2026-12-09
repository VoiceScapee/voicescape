import { describe, expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";

const DEPLOYMENT = {
  uid: "dpl_test123",
  state: "READY",
  target: "production",
  url: "voicescape-abc.vercel.app",
  created: 1765200000000,
  meta: {
    githubCommitSha: "ca67fa4deadbeef",
    githubCommitMessage: "Merge branch 'danny/office-build-dec08'",
    githubCommitRef: "danny/office-feeds-dec08",
  },
};

async function loadRoute() {
  vi.resetModules();
  return (await import("./route")) as { GET: (req: NextRequest) => Promise<Response> };
}

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/feed");
}

describe("GET /api/office/deploy (F3)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("token missing → 200 quiet { live: false, reason: 'token_missing' }, no upstream call", async () => {
    delete process.env.VERCEL_READ_TOKEN;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.reason).toBe("token_missing");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("upstream error → 200 quiet { live: false, reason: 'upstream_error' }", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).reason).toBe("upstream_error");
  });

  it("no production deployments → 200 quiet { live: false, reason: 'not_found' }", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ deployments: [] }), { status: 200 })),
    );
    const { GET } = await loadRoute();
    expect(((await (await GET(req())).json()) as Record<string, unknown>).reason).toBe("not_found");
  });

  it("happy path (READY production) → the exact F3 contract, token never in the response", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async (input: string | URL) => {
      expect(String(input)).toContain("target=production");
      return new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(true);
    expect(body.deploymentId).toBe("dpl_test123");
    expect(body.commitSha).toBe("ca67fa4deadbeef");
    expect(body.createdAt).toBe(new Date(1765200000000).toISOString());
    expect(body.state).toBe("READY");
    expect(body.url).toBe("https://voicescape-abc.vercel.app");
    expect(typeof body.checkedAt).toBe("string");
    expect(JSON.stringify(body)).not.toContain("tok_test");
  });

  it("production deployment still BUILDING → live: true, state 'BUILDING' (deploying…)", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ deployments: [{ ...DEPLOYMENT, state: "BUILDING" }] }), { status: 200 }),
      ),
    );
    const { GET } = await loadRoute();
    const body = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(body.live).toBe(true);
    expect(body.state).toBe("BUILDING");
  });

  it("caches for 60s — a second call makes no new upstream fetch", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    await GET(req());
    const calls = fetchMock.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    await GET(req());
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("marks the cache source: first call 'fresh', second call 'kv' (G7)", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 })));
    const { GET } = await loadRoute();
    const first = await GET(req());
    expect(first.headers.get("x-office-cache")).toBe("fresh");
    const second = await GET(req());
    expect(second.headers.get("x-office-cache")).toBe("kv");
  });

  it("rate-limits per IP (G17): the call past the limit answers 429", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    vi.stubEnv("IP_RATE_LIMIT_OFFICE_FEED", "2");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 })));
    const { GET } = await loadRoute();
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(200);
    const limited = await GET(req());
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as Record<string, unknown>).error).toMatch(
      /too many office feed requests/,
    );
    vi.unstubAllEnvs();
  });
});
