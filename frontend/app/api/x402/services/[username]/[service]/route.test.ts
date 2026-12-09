/**
 * Seller-gateway route tests — directory, price, and facilitator are
 * mocked; no network. Covers: unpaid GET returns a real 402 with
 * terms paying the seller (payTo from the on-chain owner, HBAR only,
 * fee-payer from the live Blocky402 advertisement), unknown service
 * 404s, and an already-402-gated backing endpoint 409s instead of
 * double-charging.
 * Fail-before proof: the 402 test pins every rail invariant in the
 * wire terms — a gateway that fused x402 into the contract path, paid
 * anyone but the seller, or advertised any other network/asset must
 * fail it.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const PAGE_JSON = {
  services: [
    {
      name: "Code Review",
      description: "One review call",
      priceUsdCents: 500,
      endpoint: "https://seller.example.com/review",
    },
  ],
};

vi.mock("@/lib/server/mcp-tools", () => ({
  lookupBlockpage: async () => ({
    found: true,
    username: "testseller",
    owner_account: "0.0.2002",
    ipfs_hash: "bafytest",
  }),
}));

vi.mock("@/lib/server/ipfs-fetch", () => ({
  fetchPageJsonFromIpfs: async () => ({ data: PAGE_JSON, gateway: "test", attempts: [] }),
}));

vi.mock("@/lib/x402-core", () => ({
  getHbarUsdPrice: async () => 0.2,
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

const LIVE_SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "hedera:mainnet",
      extra: { feePayer: "0.0.10571514" },
    },
  ],
  extensions: ["bazaar"],
  signers: { "hedera:*": ["0.0.10571514"] },
};

function mockFetch(backingStatus: number): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    // Response-like shape the @x402 SDK's facilitator client expects:
    // ok/status/json/headers/text (it reads headers for extensions).
    const responseLike = (body: unknown, status: number) => ({
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? "OK" : "Error",
      headers: new Headers({ "Content-Type": "application/json" }),
      json: async () => body,
      text: async () => JSON.stringify(body),
    });
    if (url.startsWith("https://api.blocky402.com/supported")) {
      return responseLike(LIVE_SUPPORTED, 200);
    }
    if (url.startsWith("https://seller.example.com/review")) {
      return responseLike({}, backingStatus);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

import { GET } from "./route";

function getReq(path: string): NextRequest {
  return new NextRequest(`https://voicescape.vercel.app${path}`);
}

describe("GET /api/x402/services/:username/:service", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch(200));
  });

  it("returns 402 with terms paying the seller in HBAR via Blocky402", async () => {
    const res = await GET(getReq("/api/x402/services/testseller/code-review"), {
      params: Promise.resolve({ username: "testseller", service: "code-review" }),
    });
    expect(res.status).toBe(402);
    const header = res.headers.get("PAYMENT-REQUIRED") ?? res.headers.get("payment-required");
    expect(header).toBeTruthy();
    // x402 v2 carries the 402 body base64-encoded in the header.
    const body = JSON.parse(Buffer.from(header as string, "base64").toString("utf-8")) as {
      x402Version: number;
      accepts: Array<Record<string, unknown>>;
    };
    expect(body.x402Version).toBe(2);
    expect(body.accepts).toHaveLength(1);
    const terms = body.accepts[0];
    expect(terms.scheme).toBe("exact");
    expect(terms.network).toBe("hedera:mainnet");
    expect(terms.asset).toBe("0.0.0");
    // $5 at $0.20/HBAR = 25 HBAR = 2,500,000,000 tinybars.
    expect(terms.amount).toBe("2500000000");
    expect(terms.payTo).toBe("0.0.2002");
    expect(terms.extra).toEqual({ feePayer: "0.0.10571514" });
  });

  it("404s an unknown service", async () => {
    const res = await GET(getReq("/api/x402/services/testseller/nope"), {
      params: Promise.resolve({ username: "testseller", service: "nope" }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("X402_SELLER_SERVICE_NOT_FOUND");
  });

  it("409s when the backing endpoint already answers 402 (no double-gate)", async () => {
    vi.stubGlobal("fetch", mockFetch(402));
    const res = await GET(getReq("/api/x402/services/testseller/code-review"), {
      params: Promise.resolve({ username: "testseller", service: "code-review" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; endpoint: string };
    expect(body.code).toBe("X402_SELLER_ALREADY_GATED");
    expect(body.endpoint).toBe("https://seller.example.com/review");
  });
});

describe("settled-sale recording (trust wiring)", () => {
  it("records every settled sale for trust + forward tracking, before the proxy", async () => {
    // Source assertion (repo convention): the settled path is exercised
    // only against the live facilitator, so the record call is pinned by
    // reading the route — a gateway that settles without recording must
    // fail this test. The record sits after settlement and before the
    // backing proxy, so the sale is kept even when delivery fails after
    // payment (the 502 path), and it is best-effort so a KV failure can
    // never break a paid response.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "route.ts"), "utf8");
    expect(src).toContain('import { recordX402Sale } from "@/lib/server/x402-sales"');
    const settledAt = src.indexOf("const txId = settled.transaction;");
    const recordAt = src.indexOf("recordX402Sale({");
    const proxyAt = src.indexOf("proxyToBackingService(");
    expect(settledAt).toBeGreaterThan(-1);
    expect(recordAt).toBeGreaterThan(settledAt);
    expect(proxyAt).toBeGreaterThan(recordAt);
    expect(src).toContain("amountTinybars: priced.amountTinybars.toString()");
    expect(src).toContain(".catch(() => {})");
  });
});
