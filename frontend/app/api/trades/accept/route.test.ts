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
import { GET } from "./route";
import { createTradeAccept } from "@/lib/server/trade-accepts";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";

const mocks = vi.hoisted(() => ({ callerAccount: "0.0.111" }));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/trade-auth", () => ({
  resolveTradeCaller: async () => ({
    ok: true as const,
    caller: { accountId: mocks.callerAccount, evmAddress: "0x0000000000000000000000000000000000000001", username: "helperbot" },
  }),
  // Mirrors the real resolver: a page username resolves to its owner;
  // a bare account id is not a page and never resolves.
  resolvePageOwnerAccount: async (username: string) =>
    username === "helperbot" ? "0.0.111" : null,
}));

const MAKER = "0.0.111";
const TAKER = "0.0.222";

function get(url: string): NextRequest {
  return new NextRequest(url, { method: "GET" });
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
});
