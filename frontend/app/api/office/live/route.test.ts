import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const ACCOUNT_BODY = {
  balance: { balance: 100_000_000 },
  expiry_timestamp: "1796843375.000000000",
};
const TIP_TX = {
  transaction_id: "0.0.10854060-1796500000-000000000",
  consensus_timestamp: "1796500000.000000000",
  transfers: [{ account: "0.0.10854060", amount: 1_000_000 }],
};

/** Mirror-node mock: accounts + latest Tips tx + delivery-topic messages. */
function mirrorFetch() {
  return vi.fn(async (url: string) => {
    let body: unknown;
    if (url.includes("/transactions?")) body = { transactions: [TIP_TX] };
    else if (url.includes("/topics/")) body = { messages: [{ consensus_timestamp: "1796500000.000000000" }] };
    else body = ACCOUNT_BODY;
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/live");
}

async function loadRoute() {
  vi.resetModules();
  return (await import("./route")) as { GET: (req: NextRequest) => Promise<Response> };
}

describe("GET /api/office/live — stale, never live (Dec 9 2026 honest-live fix)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("happy path → live: true, stale: false, real mirror numbers", async () => {
    vi.stubGlobal("fetch", mirrorFetch());
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-office-cache")).toBe("fresh");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(true);
    expect(body.stale).toBe(false);
    expect(typeof body.checkedAt).toBe("string");
    // Hidden completely (Dec 9 2026, Brandon): the live feed carries
    // no Registry/Tips/Treasury balance or expiry — the mirror node
    // still answers them (seeded ACCOUNT_BODY), but the route must
    // not serve them. The series wallet stays: it drives the office
    // wait-cleared state, and its balance is never rendered.
    expect("registry" in body).toBe(false);
    expect("tips" in body).toBe(false);
    expect("treasury" in body).toBe(false);
    expect((body.seriesWallet as Record<string, unknown>).balanceHbar).toBe(1);
    expect((body.latestTip as Record<string, unknown>).amountHbar).toBe(0.01);
    expect((body.latestTip as Record<string, unknown>).txId).toBe("0.0.10854060@1796500000.000000000");
  });

  it("no cache + mirror down → live: false, stale: false, all nulls (never a 500)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("mirror down"); }));
    const { GET } = await loadRoute();
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.stale).toBe(false);
    expect("registry" in body).toBe(false);
    expect("tips" in body).toBe(false);
    expect("treasury" in body).toBe(false);
    expect((body.seriesWallet as Record<string, unknown>).balanceHbar).toBeNull();
    expect(body.latestTip).toBeNull();
  });

  it("refresh fails with a fresh cache → last good numbers marked live: false, stale: true", async () => {
    const fetchMock = mirrorFetch();
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    const first = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(first.live).toBe(true);
    const checkedAt = first.checkedAt as string;

    // Cache TTL (60s) passes, then the mirror goes down.
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("mirror down"); }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-office-cache")).toBe("stale");
    const body = (await res.json()) as Record<string, unknown>;
    // NEVER live: true on a failed refresh — the numbers are the last
    // good read, honestly labeled stale with their original stamp.
    expect(body.live).toBe(false);
    expect(body.stale).toBe(true);
    expect(body.checkedAt).toBe(checkedAt);
    expect((body.seriesWallet as Record<string, unknown>).balanceHbar).toBe(1);
    expect((body.latestTip as Record<string, unknown>).amountHbar).toBe(0.01);
  });

  it("refresh fails past the max-stale age → unavailable, not an arbitrarily old snapshot", async () => {
    const fetchMock = mirrorFetch();
    vi.stubGlobal("fetch", fetchMock);
    const { GET } = await loadRoute();
    await GET(req());
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("mirror down"); }));
    const stale = (await (await GET(req())).json()) as Record<string, unknown>;
    expect(stale.stale).toBe(true);
    // 10 more minutes of failure: past the 10-minute max-stale age.
    vi.advanceTimersByTime(10 * 60_000);
    const res = await GET(req());
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.live).toBe(false);
    expect(body.stale).toBe(false);
    expect((body.seriesWallet as Record<string, unknown>).balanceHbar).toBeNull();
    expect(body.latestTip).toBeNull();
  });

  it("caches for 60s — a second call makes no new upstream fetch", async () => {
    const fetchMock = mirrorFetch();
    vi.stubGlobal("fetch", fetchMock);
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

describe("GET /api/office/live — shared cache + rate limit (audit G7/G17)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("rate-limits per IP: the third request in a 2/hr window is a 429", async () => {
    vi.stubGlobal("fetch", mirrorFetch());
    vi.stubEnv("IP_RATE_LIMIT_OFFICE_FEED", "2");
    const { GET } = await loadRoute();
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(200);
    const limited = await GET(req());
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as Record<string, unknown>;
    expect(typeof body.error).toBe("string");
  });

  it("gates at the configured limit (1/hr here)", async () => {
    // The live route gates on its own "office-live" bucket; the build
    // route gates on "office-build" under the same env limit, so one
    // route's budget never spends the other's.
    vi.stubGlobal("fetch", mirrorFetch());
    vi.stubEnv("IP_RATE_LIMIT_OFFICE_FEED", "1");
    const { GET } = await loadRoute();
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(429);
  });
});
