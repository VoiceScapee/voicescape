import { describe, expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/office/community (F5) — intros from the roster's KV read
 * path + karma from the public Colony profile. The route caches for
 * 60s per module, so every scenario re-imports a fresh module
 * (vi.resetModules + dynamic import) and seeds intros through the
 * same fresh module registry — otherwise the seed lands in a stale
 * KV singleton the fresh route never sees.
 */

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/community");
}

async function freshModules() {
  vi.resetModules();
  const route = await import("./route");
  const intros = await import("@/lib/server/agent-intros");
  return { GET: route.GET, postAgentIntro: intros.postAgentIntro };
}

async function seedIntros(
  postAgentIntro: (args: {
    handle: string;
    text: string;
    clientIp: string;
  }) => Promise<{ ok: boolean }>,
  count: number,
) {
  for (let i = 0; i < count; i++) {
    const posted = await postAgentIntro({
      handle: `tester-${i}`,
      text: "Hello from a test intro.",
      clientIp: `10.0.0.${i + 1}`,
    });
    expect(posted.ok).toBe(true);
  }
}

function stubColony(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/server/agent-intros");
  vi.resetModules();
});

describe("GET /api/office/community (F5 — intros + karma)", () => {
  it("returns live intros + karma with source and timestamp", async () => {
    const { GET, postAgentIntro } = await freshModules();
    await seedIntros(postAgentIntro, 2);
    stubColony({ username: "danny_devito", karma: 63 });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      live: boolean;
      intros?: number;
      introsAt?: string;
      karma?: number;
      karmaSource?: string;
      karmaAt?: string;
      reason?: string;
      checkedAt: string;
    };
    expect(body.live).toBe(true);
    expect(body.intros).toBe(2);
    expect(typeof body.introsAt).toBe("string");
    expect(body.karma).toBe(63);
    expect(body.karmaSource).toBe("Colony");
    expect(typeof body.karmaAt).toBe("string");
    expect(typeof body.checkedAt).toBe("string");
    expect(body.reason).toBeUndefined();
  });

  it("reads karma from a { user } wrapped profile too", async () => {
    const { GET } = await freshModules();
    stubColony({ user: { username: "danny_devito", karma: 70 } });
    const body = (await (await GET(req())).json()) as { live: boolean; karma?: number };
    expect(body.live).toBe(true);
    expect(body.karma).toBe(70);
  });

  it("Colony down: the intros half still answers, karma absent + named", async () => {
    const { GET, postAgentIntro } = await freshModules();
    await seedIntros(postAgentIntro, 2);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("colony unreachable");
      }),
    );
    const body = (await (await GET(req())).json()) as {
      live: boolean;
      intros?: number;
      karma?: number;
      reason?: string;
    };
    expect(body.live).toBe(true);
    expect(body.intros).toBe(2);
    expect(body.karma).toBeUndefined();
    expect(body.reason).toContain("karma");
  });

  it("both halves down: fail-soft 200 { live: false }, never a 500", async () => {
    vi.doMock("@/lib/server/agent-intros", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("@/lib/server/agent-intros")>();
      return {
        ...actual,
        listAgentIntros: vi.fn(async () => {
          throw new Error("kv down");
        }),
      };
    });
    const { GET } = await freshModules();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("colony unreachable");
      }),
    );
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      live: boolean;
      intros?: number;
      karma?: number;
      reason?: string;
      checkedAt: string;
    };
    expect(body.live).toBe(false);
    expect(body.intros).toBeUndefined();
    expect(body.karma).toBeUndefined();
    expect(typeof body.reason).toBe("string");
    expect(typeof body.checkedAt).toBe("string");
  });

  it("a profile without karma is a missing half, not a fake number", async () => {
    const { GET } = await freshModules();
    stubColony({ username: "danny_devito" });
    const body = (await (await GET(req())).json()) as {
      live: boolean;
      intros?: number;
      karma?: number;
      reason?: string;
    };
    expect(body.live).toBe(true);
    expect(body.intros).toBe(0);
    expect(body.karma).toBeUndefined();
    expect(body.reason).toContain("karma");
  });

  it("caches for 60s — the second call makes no new Colony fetch", async () => {
    const { GET, postAgentIntro } = await freshModules();
    await seedIntros(postAgentIntro, 1);
    const fetchMock = stubColony({ username: "danny_devito", karma: 63 });
    const first = (await (await GET(req())).json()) as { checkedAt: string };
    const second = (await (await GET(req())).json()) as { checkedAt: string };
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(second.checkedAt).toBe(first.checkedAt);
  });
});
