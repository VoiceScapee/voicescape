import { describe, expect, it, vi, afterEach } from "vitest";
import {
  VERCEL_API_BASE,
  VERCEL_PROJECT_ID,
  deploymentBranch,
  deploymentCommitMessage,
  deploymentCommitSha,
  deploymentCreatedAt,
  getVercelReadToken,
  listDeploymentChecks,
  listDeployments,
  mapDeploymentState,
  parseGateChecks,
  type VercelDeployment,
} from "./vercel";

function deployment(overrides: Partial<VercelDeployment> = {}): VercelDeployment {
  return {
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
    ...overrides,
  };
}

describe("getVercelReadToken", () => {
  afterEach(() => {
    delete process.env.VERCEL_READ_TOKEN;
  });

  it("returns null when the token is absent — the routes go quiet, never live", () => {
    delete process.env.VERCEL_READ_TOKEN;
    expect(getVercelReadToken()).toBeNull();
  });

  it("returns the token when set (server-side only)", () => {
    process.env.VERCEL_READ_TOKEN = "tok_test";
    expect(getVercelReadToken()).toBe("tok_test");
  });
});

describe("listDeployments", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls GET /v6/deployments with the project id and a Bearer token — never in the URL", async () => {
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url.startsWith(`${VERCEL_API_BASE}/v6/deployments?`)).toBe(true);
      expect(url).toContain(`projectId=${VERCEL_PROJECT_ID}`);
      expect(url).not.toContain("tok_test");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok_test");
      return new Response(
        JSON.stringify({
          deployments: [
            {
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
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const list = await listDeployments(fetch, "tok_test", { limit: 1 });
    expect(list).toHaveLength(1);
    expect(list[0].uid).toBe("dpl_test123");
    expect(deploymentBranch(list[0])).toBe("danny/office-feeds-dec08");
    expect(deploymentCommitSha(list[0])).toBe("ca67fa4deadbeef");
    expect(deploymentCommitMessage(list[0])).toBe("Merge branch 'danny/office-build-dec08'");
    expect(deploymentCreatedAt(list[0])).toBe(new Date(1765200000000).toISOString());
  });

  it("throws on an upstream error so the route can fail soft", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));
    await expect(listDeployments(fetch, "tok_test")).rejects.toThrow("HTTP 403");
  });

  it("returns [] when the payload carries no deployments array", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
    expect(await listDeployments(fetch, "tok_test")).toEqual([]);
  });
});

describe("listDeploymentChecks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls GET /v1/deployments/{id}/checks and returns the checks array", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      expect(String(input)).toBe(`${VERCEL_API_BASE}/v1/deployments/dpl_test123/checks`);
      return new Response(
        JSON.stringify({
          checks: [{ id: "chk_1", name: "TypeScript check", conclusion: "succeeded" }],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const checks = await listDeploymentChecks(fetch, "tok_test", "dpl_test123");
    expect(checks).toEqual([{ id: "chk_1", name: "TypeScript check", conclusion: "succeeded" }]);
  });

  it("returns [] when no checks are registered — the normal case", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ checks: [] }), { status: 200 })),
    );
    expect(await listDeploymentChecks(fetch, "tok_test", "dpl_test123")).toEqual([]);
  });
});

describe("mapDeploymentState", () => {
  it("maps every Vercel state onto the build station vocabulary", () => {
    expect(mapDeploymentState("READY")).toBe("ready");
    expect(mapDeploymentState("ERROR")).toBe("error");
    expect(mapDeploymentState("CANCELED")).toBe("error");
    expect(mapDeploymentState("QUEUED")).toBe("queued");
    expect(mapDeploymentState("BUILDING")).toBe("building");
    expect(mapDeploymentState("INITIALIZING")).toBe("building");
  });
});

describe("parseGateChecks — the run-record rule", () => {
  it("with NO checks registered: tsc unknown, vitest null, build from the deployment state", () => {
    const gates = parseGateChecks(deployment({ state: "READY" }), []);
    expect(gates.tsc).toBe("unknown");
    expect(gates.vitest).toBeNull();
    expect(gates.build).toBe("pass");
    expect(gates.failingFiles).toEqual([]);
    expect(gates.runUrl).toBeUndefined();
    expect(gates.source).toBe("vercel-deployment-state");
  });

  it("with an ERROR deployment and no checks: build fail, tsc still unknown", () => {
    const gates = parseGateChecks(deployment({ state: "ERROR" }), []);
    expect(gates.build).toBe("fail");
    expect(gates.tsc).toBe("unknown");
    expect(gates.vitest).toBeNull();
  });

  it("with a BUILDING deployment: build unknown, not a guessed pass", () => {
    expect(parseGateChecks(deployment({ state: "BUILDING" }), []).build).toBe("unknown");
  });

  it("picks up a tsc check by name when an integration registered one — and still reports vitest null (no counts in the record)", () => {
    const gates = parseGateChecks(deployment({ state: "READY" }), [
      { id: "chk_1", name: "tsc typecheck", conclusion: "succeeded" },
      { id: "chk_2", name: "vitest", conclusion: "succeeded" },
    ]);
    expect(gates.tsc).toBe("pass");
    expect(gates.vitest).toBeNull();
    expect(gates.source).toBe("vercel-checks:dpl_test123");
  });

  it("a failed check reads as fail, with no invented failing file names", () => {
    const gates = parseGateChecks(deployment({ state: "ERROR" }), [
      { id: "chk_1", name: "TypeScript check", conclusion: "failed" },
    ]);
    expect(gates.tsc).toBe("fail");
    expect(gates.failingFiles).toEqual([]);
  });
});
