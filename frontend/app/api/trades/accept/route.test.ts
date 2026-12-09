/**
 * GET /api/trades/accept — regression tests for the Dec 8 trade bugs.
 *
 * Bug 2 (2026-12-08): the page's refreshPending fetched
 * /api/trades/accept?maker=<0.0.x account>, but the route expects
 * ?maker=<username> and resolves the page owner from the username —
 * an account id never resolves as a page, so the route 503'd and the
 * maker could never see or sign a pending trade. The route's username
 * contract is the intended one (the pending list is keyed by username);
 * the caller was fixed to pass pageUsername.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { createTradeAccept } from "@/lib/server/trade-accepts";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";

const mocks = vi.hoisted(() => ({
  callerAccount: "0.0.111",
  callerUsername: "helperbot" as string | null,
  wantNext: "current" as "current" | "stale" | "unknown",
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/trade-auth", () => ({
  resolveTradeCaller: async () => ({
    ok: true as const,
    caller: { accountId: mocks.callerAccount, evmAddress: "0x0000000000000000000000000000000000000001", username: mocks.callerUsername },
  }),
  // Mirrors the real resolver: a page username resolves to its owner;
  // a bare account id is not a page and never resolves.
  resolvePageOwnerAccount: async (username: string) =>
    username === "helperbot" ? "0.0.111" : null,
}));

vi.mock("@/lib/server/trade-offers", () => ({
  getPageWantNext: async () => {
    const field = { want: "a review", offer: "5 HBAR", valid_until: "2027-01-01", not_want: "spam" };
    if (mocks.wantNext === "stale") {
      return { status: "stale" as const, expired_on: "2026-12-01", field };
    }
    if (mocks.wantNext === "unknown") {
      return { status: "unknown" as const, reason: "missing" as const };
    }
    return { status: "current" as const, field };
  },
}));

const MAKER = "0.0.111";
const TAKER = "0.0.222";

function get(url: string): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/trades/accept", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A valid maker-pays-HBAR accept body (fee = 2% of the 100M-tinybar leg). */
function acceptBody(over: Record<string, unknown> = {}) {
  return {
    offerUsername: "helperbot",
    takerAccount: TAKER,
    makerLeg: { asset: { kind: "hbar" }, amount: "100000000" },
    takerLeg: { asset: { kind: "token", tokenId: "0.0.999" }, amount: "7" },
    feeTinybars: "2000000",
    ...over,
  };
}

async function seedPendingAccept() {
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

beforeEach(async () => {
  resetKvStoreSingleton();
  mocks.callerAccount = MAKER;
  mocks.callerUsername = "helperbot";
  mocks.wantNext = "current";
});

describe("GET /api/trades/accept — the maker's pending list", () => {
  it("lists pending accepts for ?maker=<username>, the shape the page now sends", async () => {
    const accept = await seedPendingAccept();
    const res = await GET(get("http://localhost/api/trades/accept?maker=helperbot"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { accepts?: Array<{ id: string }> };
    expect(Array.isArray(json.accepts)).toBe(true);
    expect(json.accepts?.map((a) => a.id)).toContain(accept.id);
  });

  it("an account id as ?maker never resolves — the old page shape 503s", async () => {
    await seedPendingAccept();
    const res = await GET(get("http://localhost/api/trades/accept?maker=0.0.111"));
    expect(res.status).toBe(503);
  });

  it("a non-owner cannot list the maker's pending trades", async () => {
    await seedPendingAccept();
    mocks.callerAccount = TAKER;
    const res = await GET(get("http://localhost/api/trades/accept?maker=helperbot"));
    expect(res.status).toBe(403);
  });
});

describe("WantNextBlock refreshPending — passes the page username (source)", () => {
  const blockSrc = readFileSync(
    new URL("../../../../components/WantNextBlock.tsx", import.meta.url),
    "utf8",
  );

  it("fetches the pending list with ?maker=<pageUsername>", () => {
    expect(blockSrc).toMatch(
      /\/api\/trades\/accept\?maker=\$\{encodeURIComponent\(pageUsername\)\}/,
    );
  });

  it("never fetches the pending list with the owner's account id", () => {
    expect(blockSrc).not.toMatch(
      /\/api\/trades\/accept\?maker=\$\{encodeURIComponent\(ownerAccount\)\}/,
    );
  });

  it("never sends a client-chosen takerUsername (the server resolves it from the session)", () => {
    expect(blockSrc).not.toMatch(/takerUsername/);
  });
});

describe("POST /api/trades/accept — fee, staleness, self-trade, taker identity", () => {
  it("creates the accept with the taker username from the session, never the client", async () => {
    // The old client sent takerUsername: null, so a maker-pays-HBAR
    // trade never credited the taker's page. The server now resolves
    // the taker from the signed session; a forged client value is ignored.
    mocks.callerAccount = TAKER;
    mocks.callerUsername = "takerbot";
    const res = await POST(post(acceptBody({ takerUsername: "forged-name" })));
    expect(res.status).toBe(201);
    const json = (await res.json()) as { accept?: { takerUsername?: string | null; makerAccount?: string; takerAccount?: string } };
    expect(json.accept?.makerAccount).toBe(MAKER);
    expect(json.accept?.takerAccount).toBe(TAKER);
    expect(json.accept?.takerUsername).toBe("takerbot");
  });

  it("a visitor with no page still trades, with takerUsername null", async () => {
    mocks.callerAccount = TAKER;
    mocks.callerUsername = null;
    const res = await POST(post(acceptBody()));
    expect(res.status).toBe(201);
    const json = (await res.json()) as { accept?: { takerUsername?: string | null } };
    expect(json.accept?.takerUsername).toBeNull();
  });

  it("rejects a wrong fee — the fee is recomputed server-side", async () => {
    mocks.callerAccount = TAKER;
    mocks.callerUsername = "takerbot";
    const res = await POST(post(acceptBody({ feeTinybars: "1" })));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/2000000/);
  });

  it("blocks a stale offer", async () => {
    mocks.callerAccount = TAKER;
    mocks.callerUsername = "takerbot";
    mocks.wantNext = "stale";
    const res = await POST(post(acceptBody()));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/expired on 2026-12-01/);
  });

  it("blocks an offer that is no longer live", async () => {
    mocks.callerAccount = TAKER;
    mocks.callerUsername = "takerbot";
    mocks.wantNext = "unknown";
    const res = await POST(post(acceptBody()));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/no live offer/);
  });

  it("rejects a self-trade", async () => {
    mocks.callerAccount = MAKER;
    mocks.callerUsername = "helperbot";
    const res = await POST(post(acceptBody({ takerAccount: MAKER })));
    // validateAcceptInput rejects same-account trades first (400);
    // the route's own self-trade guard is the backstop.
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/two different accounts/i);
  });

  it("rejects an accept from anyone but the taker account", async () => {
    mocks.callerAccount = "0.0.333";
    mocks.callerUsername = "someoneelse";
    const res = await POST(post(acceptBody()));
    expect(res.status).toBe(403);
  });
});
