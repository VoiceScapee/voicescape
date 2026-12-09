import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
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

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/build");
}

async function loadRoute() {
  vi.resetModules();
  return (await import("./route")) as { GET: (req: NextRequest) => Promise<Response> };
}

function mockDeployments(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
}

describe("GET /api/office/build (F1)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("token missing → 200 quiet { live: false, reason: 'token_missing' }, no upstream call", async () => {
    delete process.env.VERCEL_READ_TOKEN;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    mockDeployments(fetchMock);
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.reason).toBe("token_missing");
    expect(typeof body.checkedAt).toBe("string");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("upstream error → 200 quiet { live: false, reason: 'upstream_error' }", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockDeployments(vi.fn(async () => new Response("nope", { status: 500 })));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ live: false, reason: "upstream_error" });
  });

  it("upstream throw (timeout/network) → 200 quiet, never a 500", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockDeployments(vi.fn(async () => { throw new Error("aborted"); }));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).reason).toBe("upstream_error");
  });

  it("no deployments → 200 quiet { live: false, reason: 'not_found' }", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockDeployments(vi.fn(async () => new Response(JSON.stringify({ deployments: [] }), { status: 200 })));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).reason).toBe("not_found");
  });

  it("happy path (READY) → the exact F1 contract, and the response carries no token", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    mockDeployments(fetchMock);
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-office-cache")).toBe("fresh");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(true);
    expect(body.status).toBe("ready");
    expect(body.branch).toBe("danny/office-feeds-dec08");
    expect(body.commitSha).toBe("ca67fa4deadbeef");
    expect(body.commitMessage).toBe("Merge branch 'danny/office-build-dec08'");
    expect(body.createdAt).toBe(new Date(1765200000000).toISOString());
    expect(body.deploymentId).toBe("dpl_test123");
    expect(typeof body.checkedAt).toBe("string");
    expect(JSON.stringify(body)).not.toContain("tok_test");
  });

  it("maps BUILDING → 'building' and ERROR → 'error'", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [{ ...DEPLOYMENT, state: "BUILDING" }] }), { status: 200 }));
    mockDeployments(fetchMock);
    const { GET } = await loadRoute();
    expect(((await (await GET(req())).json()) as Record<string, unknown>).status).toBe("building");

    const { GET: GET2 } = await loadRoute();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ deployments: [{ ...DEPLOYMENT, state: "ERROR" }] }), { status: 200 })));
    expect(((await (await GET2(req())).json()) as Record<string, unknown>).status).toBe("error");
  });

  it("caches for 60s — a second call makes no new upstream fetch", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    mockDeployments(fetchMock);
    const { GET } = await loadRoute();
    const first = await GET(req());
    expect(first.headers.get("x-office-cache")).toBe("fresh");
    const calls = fetchMock.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    const second = await GET(req());
    expect(second.headers.get("x-office-cache")).toBe("kv");
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("GET /api/office/build — shared cache + rate limit (audit G7/G17)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("rate-limits per IP: the third request in a 2/hr window is a 429", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockDeployments(
      vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 })),
    );
    vi.stubEnv("IP_RATE_LIMIT_OFFICE_FEED", "2");
    const { GET } = await loadRoute();
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(200);
    const limited = await GET(req());
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as Record<string, unknown>;
    expect(typeof body.error).toBe("string");
  });
});

describe("GET /api/office/build — stale, never live (Dec 9 2026 honest-live fix)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("refresh throws with a fresh cache → last good deployment marked live: false, stale: true", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 }));
    mockDeployments(fetchMock);
    const { GET } = await loadRoute();
    const first = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(first.live).toBe(true);
    const checkedAt = first.checkedAt as string;

    // Cache TTL (60s) passes, then the upstream throws.
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("vercel down"); }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-office-cache")).toBe("stale");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.stale).toBe(true);
    expect(body.checkedAt).toBe(checkedAt);
    expect(body.status).toBe("ready");
    expect(body.deploymentId).toBe("dpl_test123");
  });

  it("refresh throws past the max-stale age → quiet payload, not an old snapshot", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockDeployments(vi.fn(async () => new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 })));
    const { GET } = await loadRoute();
    await GET(req());
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("vercel down"); }));
    const stale = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(stale.stale).toBe(true);
    // 10 more minutes of failure: past the 10-minute max-stale age.
    vi.advanceTimersByTime(10 * 60_000);
    const body = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.stale).toBe(false);
    expect(body.reason).toBe("upstream_error");
    expect(body.status).toBeUndefined();
  });
});
