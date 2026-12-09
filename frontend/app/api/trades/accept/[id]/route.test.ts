/**
 * PATCH + DELETE /api/trades/accept/[id] — regression tests for the
 * Dec 9 trade fixes.
 *
 * Staleness (Dec 9): creation checked validUntil only once, so an offer
 * that expired after acceptance could still gain a schedule and settle.
 * PATCH re-checks the offer before attaching the schedule.
 *
 * Cancel tombstone (Dec 9): DELETE used to remove the accept outright,
 * but the on-chain schedule can still execute if the maker signs after
 * the cancel — and then the receipt route (which builds its claim from
 * the stored accept) 404'd, so the executed trade could never be
 * receipted. Cancelling now keeps a tombstone, excluded from the
 * maker's pending list.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PATCH, DELETE } from "./route";
import {
  createTradeAccept,
  getTradeAccept,
  listPendingAcceptsForMaker,
} from "@/lib/server/trade-accepts";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";

const mocks = vi.hoisted(() => ({
  callerAccount: "0.0.111",
  wantNext: "current" as "current" | "stale",
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/trade-auth", () => ({
  resolveTradeCaller: async () => ({
    ok: true as const,
    caller: { accountId: mocks.callerAccount, evmAddress: "0x0000000000000000000000000000000000000001", username: "helperbot" },
  }),
}));

vi.mock("@/lib/server/trade-offers", () => ({
  getPageWantNext: async () => {
    const field = { want: "a review", offer: "5 HBAR", valid_until: "2027-01-01", not_want: "spam" };
    if (mocks.wantNext === "stale") {
      return { status: "stale" as const, expired_on: "2026-12-01", field };
    }
    return { status: "current" as const, field };
  },
}));

const MAKER = "0.0.111";
const TAKER = "0.0.222";

function patch(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/trades/accept/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function del(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/trades/accept/${id}`, { method: "DELETE" });
}

function get(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/trades/accept/${id}`, { method: "GET" });
}

async function seedAccept() {
  const store = getKvStore();
  return createTradeAccept(
    {
      offerUsername: "helperbot",
      makerAccount: MAKER,
      takerAccount: TAKER,
      takerUsername: "takerbot",
      makerLeg: { asset: { kind: "hbar" }, amount: "100000000" },
      takerLeg: { asset: { kind: "token", tokenId: "0.0.999" }, amount: "7" },
      feeTinybars: "2000000",
    },
    { store },
  );
}

const SCHEDULE = { scheduleId: "0.0.555", scheduleCreateTxId: "0.0.222@1789999999.000000000" };

beforeEach(async () => {
  resetKvStoreSingleton();
  mocks.callerAccount = TAKER;
  mocks.wantNext = "current";
});

describe("PATCH /api/trades/accept/[id] — schedule attach re-checks the offer", () => {
  it("attaches the schedule while the offer is current", async () => {
    const accept = await seedAccept();
    const res = await PATCH(patch(accept.id, SCHEDULE), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { accept?: { scheduleId?: string } };
    expect(json.accept?.scheduleId).toBe("0.0.555");
  });

  it("refuses the schedule when the offer expired after acceptance", async () => {
    const accept = await seedAccept();
    mocks.wantNext = "stale";
    const res = await PATCH(patch(accept.id, SCHEDULE), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/expired on 2026-12-01/);
    // Nothing was attached.
    expect((await getTradeAccept(accept.id, { store: getKvStore() }))?.scheduleId).toBeNull();
  });

  it("only the taker can attach the schedule", async () => {
    const accept = await seedAccept();
    mocks.callerAccount = MAKER;
    const res = await PATCH(patch(accept.id, SCHEDULE), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(403);
  });

  it("a cancelled accept cannot gain a schedule", async () => {
    const accept = await seedAccept();
    mocks.callerAccount = MAKER;
    const cancelled = await DELETE(del(accept.id), { params: Promise.resolve({ id: accept.id }) });
    expect(cancelled.status).toBe(200);
    mocks.callerAccount = TAKER;
    const res = await PATCH(patch(accept.id, SCHEDULE), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(400);
  });

  it("an unknown accept 404s", async () => {
    const res = await PATCH(patch("does-not-exist", SCHEDULE), {
      params: Promise.resolve({ id: "does-not-exist" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/trades/accept/[id] — free cancel keeps a tombstone", () => {
  it("cancelling keeps the record (status cancelled) and drops it from the pending list", async () => {
    const accept = await seedAccept();
    mocks.callerAccount = MAKER;
    expect(await listPendingAcceptsForMaker("helperbot", { store: getKvStore() })).toHaveLength(1);
    const res = await DELETE(del(accept.id), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { cancelled?: boolean };
    expect(json.cancelled).toBe(true);
    // Tombstone: the record survives with its legs, accounts, and
    // schedule fields intact, so a late execution can still be receipted.
    const stored = await getTradeAccept(accept.id, { store: getKvStore() });
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe("cancelled");
    expect(stored?.makerAccount).toBe(MAKER);
    expect(stored?.takerAccount).toBe(TAKER);
    expect(stored?.makerLeg).toEqual({ asset: { kind: "hbar" }, amount: "100000000" });
    // ...but it no longer lists as pending for the maker.
    expect(await listPendingAcceptsForMaker("helperbot", { store: getKvStore() })).toHaveLength(0);
    // ...and the parties can still read it.
    const read = await GET(get(accept.id), { params: Promise.resolve({ id: accept.id }) });
    expect(read.status).toBe(200);
    const readJson = (await read.json()) as { accept?: { status?: string } };
    expect(readJson.accept?.status).toBe("cancelled");
  });

  it("a stranger cannot cancel", async () => {
    const accept = await seedAccept();
    mocks.callerAccount = "0.0.333";
    const res = await DELETE(del(accept.id), { params: Promise.resolve({ id: accept.id }) });
    expect(res.status).toBe(403);
    expect((await getTradeAccept(accept.id, { store: getKvStore() }))?.status).toBe("awaiting-maker");
  });

  it("re-cancelling is a no-op success", async () => {
    const accept = await seedAccept();
    mocks.callerAccount = TAKER;
    expect((await DELETE(del(accept.id), { params: Promise.resolve({ id: accept.id }) })).status).toBe(200);
    expect((await DELETE(del(accept.id), { params: Promise.resolve({ id: accept.id }) })).status).toBe(200);
    expect((await getTradeAccept(accept.id, { store: getKvStore() }))?.status).toBe("cancelled");
  });

  it("an unknown accept 404s", async () => {
    const res = await DELETE(del("does-not-exist"), { params: Promise.resolve({ id: "does-not-exist" }) });
    expect(res.status).toBe(404);
  });
});
