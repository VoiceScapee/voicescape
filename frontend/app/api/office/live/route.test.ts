import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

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

async function loadRoute() {
  vi.resetModules();
  return (await import("./route")) as { GET: () => Promise<Response> };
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
    const res = await GET();
    expect(res.status).toBe(200);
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
    const res = await GET();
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
    const first = (await (await GET()).json()) as Record<string, unknown>;
    expect(first.live).toBe(true);
    const checkedAt = first.checkedAt as string;

    // Cache TTL (60s) passes, then the mirror goes down.
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("mirror down"); }));
    const res = await GET();
    expect(res.status).toBe(200);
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
    await GET();
    vi.advanceTimersByTime(61_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("mirror down"); }));
    const stale = (await (await GET()).json()) as Record<string, unknown>;
    expect(stale.stale).toBe(true);
    // 10 more minutes of failure: past the 10-minute max-stale age.
    vi.advanceTimersByTime(10 * 60_000);
    const res = await GET();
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
    await GET();
    const calls = fetchMock.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    await GET();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});
