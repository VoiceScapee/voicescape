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

function mockFetch(handler: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => handler(String(input))),
  );
}

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/feed");
}

describe("GET /api/office/gates (F2)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("token missing → 200 quiet { live: false, reason: 'token_missing' }, no upstream call", async () => {
    delete process.env.VERCEL_READ_TOKEN;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.reason).toBe("token_missing");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("upstream error on the deployments read → 200 quiet, never a 500", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async () => new Response("nope", { status: 500 }));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).reason).toBe("upstream_error");
  });

  it("upstream error on the checks read → 200 quiet (no record, no claim)", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async (url) => {
      if (url.includes("/v6/deployments")) {
        return new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 });
      }
      return new Response("nope", { status: 500 });
    });
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).reason).toBe("upstream_error");
  });

  it("no deployments → 200 quiet { live: false, reason: 'not_found' }", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async () => new Response(JSON.stringify({ deployments: [] }), { status: 200 }));
    const { GET } = await loadRoute();
    expect(((await (await GET(req())).json()) as Record<string, unknown>).reason).toBe("not_found");
  });

  it("happy path, NO checks registered → build from the deployment, tsc 'unknown', vitest null — never invented", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async (url) => {
      if (url.includes("/v6/deployments")) {
        return new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 });
      }
      return new Response(JSON.stringify({ checks: [] }), { status: 200 });
    });
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(true);
    expect(body.branch).toBe("danny/office-feeds-dec08");
    expect(body.tsc).toBe("unknown");
    expect(body.vitest).toBeNull();
    expect(body.build).toBe("pass");
    expect(body.failingFiles).toEqual([]);
    expect(body.source).toBe("vercel-deployment-state");
    expect(typeof body.checkedAt).toBe("string");
    expect(JSON.stringify(body)).not.toContain("tok_test");
  });

  it("a registered tsc check is picked up by name; vitest stays null (no counts in the record)", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async (url) => {
      if (url.includes("/v6/deployments")) {
        return new Response(JSON.stringify({ deployments: [DEPLOYMENT] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          checks: [
            { id: "chk_1", name: "tsc typecheck", conclusion: "succeeded" },
            { id: "chk_2", name: "vitest", conclusion: "succeeded" },
          ],
        }),
        { status: 200 },
      );
    });
    const { GET } = await loadRoute();
    const body = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(body.tsc).toBe("pass");
    expect(body.vitest).toBeNull();
    expect(body.build).toBe("pass");
    expect(body.source).toBe("vercel-checks:dpl_test123");
  });

  it("ERROR deployment + no checks → build 'fail', tsc 'unknown'", async () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    mockFetch(async (url) => {
      if (url.includes("/v6/deployments")) {
        return new Response(
          JSON.stringify({ deployments: [{ ...DEPLOYMENT, state: "ERROR" }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ checks: [] }), { status: 200 });
    });
    const { GET } = await loadRoute();
    const body = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(body.build).toBe("fail");
    expect(body.tsc).toBe("unknown");
    expect(body.vitest).toBeNull();
  });
});
