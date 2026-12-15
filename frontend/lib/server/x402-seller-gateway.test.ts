/**
 * Seller-gateway logic tests — all dependencies injected, no network.
 * Covers: service slug, page-JSON service parse (placeholder hosts
 * dropped, bad price reads 0), resolution (payTo from on-chain owner,
 * never page JSON), pricing (USD cents -> tinybars, missing price,
 * missing oracle, 100 HBAR cap), backing probe (plain vs already-402
 * vs unreachable vs non-https).
 * Fail-before proof: the resolution tests pin payTo to the on-chain
 * owner and the probe tests pin the double-gate refusal — a gateway
 * that trusted page JSON for payTo, or proxied behind a second 402,
 * must fail these.
 */
import { describe, expect, it } from "vitest";
import {
  parseDirectoryServices,
  priceSellerService,
  probeBackingService,
  resolveSellerService,
  slugifyServiceName,
} from "./x402-seller-gateway";

const PAGE_JSON = {
  services: [
    {
      name: "Code Review",
      description: "One review call",
      priceUsdCents: 500,
      endpoint: "https://seller.example.com/review",
    },
    {
      name: "Placeholder",
      description: "not real",
      priceUsdCents: 100,
      endpoint: "https://example.com/fake",
    },
    { name: "No price", description: "", priceUsdCents: -5, endpoint: "https://seller.example.com/free" },
    { name: "", description: "", priceUsdCents: 100, endpoint: "https://seller.example.com/noname" },
  ],
};

describe("slugifyServiceName", () => {
  it("slugifies names for the route segment", () => {
    expect(slugifyServiceName("Code Review")).toBe("code-review");
    expect(slugifyServiceName("  Audit & Fix! ")).toBe("audit-fix");
  });
});

describe("parseDirectoryServices", () => {
  it("keeps real services, drops placeholders, bad price reads 0", () => {
    const services = parseDirectoryServices(PAGE_JSON);
    expect(services).toHaveLength(2);
    expect(services[0]).toEqual({
      name: "Code Review",
      description: "One review call",
      priceUsdCents: 500,
      endpoint: "https://seller.example.com/review",
    });
    expect(services[1].priceUsdCents).toBe(0);
  });

  it("passes a declared refundPromise through raw for 402-time evaluation", () => {
    const refundPromise = { url: "https://seller.example.com/refunds", digest: "sha256:abc" };
    const services = parseDirectoryServices({
      services: [
        {
          name: "Code Review",
          description: "",
          priceUsdCents: 500,
          endpoint: "https://seller.example.com/review",
          refundPromise,
        },
      ],
    });
    expect(services[0].refundPromise).toEqual(refundPromise);
    // Absent declaration stays absent (reads as explicit none later).
    expect(parseDirectoryServices(PAGE_JSON)[0].refundPromise).toBeUndefined();
  });

  it("reads services from the published page BLOCKS shape, promise included", () => {
    const refundPromise = { url: "https://gateway.pinata.cloud/ipfs/bafytest" };
    const services = parseDirectoryServices({
      version: 1,
      username: "seller",
      blocks: [
        { type: "hero", title: "Seller" },
        {
          type: "services",
          items: [
            {
              name: "Code Review",
              description: "One review call",
              priceUsdCents: 500,
              endpoint: "https://seller.example.com/review",
              refundPromise,
            },
          ],
        },
      ],
    });
    expect(services).toHaveLength(1);
    expect(services[0].name).toBe("Code Review");
    expect(services[0].refundPromise).toEqual(refundPromise);
  });

  it("returns empty for missing or malformed services", () => {
    expect(parseDirectoryServices(null)).toEqual([]);
    expect(parseDirectoryServices({})).toEqual([]);
    expect(parseDirectoryServices({ services: "nope" })).toEqual([]);
  });
});

describe("resolveSellerService", () => {
  const deps = {
    lookupBlockpage: async () => ({ owner_account: "0.0.2002", ipfs_hash: "bafytest" }),
    fetchPageJson: async () => PAGE_JSON,
  };

  it("resolves the service with payTo from the on-chain owner", async () => {
    const result = await resolveSellerService("testseller", "code-review", deps);
    expect(result.ok).toBe(true);
    expect(result.sellerAccount).toBe("0.0.2002");
    expect(result.service?.endpoint).toBe("https://seller.example.com/review");
  });

  it("404s an unknown service instead of guessing", async () => {
    const result = await resolveSellerService("testseller", "nope", deps);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_SELLER_SERVICE_NOT_FOUND");
  });

  it("fails when the blockpage does not resolve", async () => {
    const result = await resolveSellerService("ghost", "code-review", {
      lookupBlockpage: async () => null,
      fetchPageJson: async () => null,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_SELLER_PAGE_UNRESOLVABLE");
  });

  it("fails when the page content cannot be fetched", async () => {
    const result = await resolveSellerService("testseller", "code-review", {
      lookupBlockpage: async () => ({ owner_account: "0.0.2002", ipfs_hash: "bafytest" }),
      fetchPageJson: async () => null,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_SELLER_PAGE_UNRESOLVABLE");
  });
});

describe("priceSellerService", () => {
  const service = {
    name: "Code Review",
    description: "",
    priceUsdCents: 500,
    endpoint: "https://seller.example.com/review",
  };

  it("prices $5 at $0.20/HBAR as 25 HBAR", () => {
    const priced = priceSellerService(service, 0.2);
    expect(priced.ok).toBe(true);
    if (priced.ok) expect(priced.amountTinybars).toBe(2_500_000_000n);
  });

  it("fails an unpriced service and a missing oracle", () => {
    const unpriced = priceSellerService({ ...service, priceUsdCents: 0 }, 0.2);
    expect(unpriced.ok).toBe(false);
    if (!unpriced.ok) expect(unpriced.code).toBe("X402_SELLER_BAD_PRICE");
    const noOracle = priceSellerService(service, null);
    expect(noOracle.ok).toBe(false);
    if (!noOracle.ok) expect(noOracle.code).toBe("X402_PRICE_UNAVAILABLE");
  });

  it("caps at the 100 HBAR per-call limit", () => {
    const pricey = priceSellerService({ ...service, priceUsdCents: 10_000 }, 0.05);
    expect(pricey.ok).toBe(false);
    if (!pricey.ok) expect(pricey.code).toBe("X402_SELLER_OVER_CAP");
  });
});

describe("probeBackingService", () => {
  it("passes a plain backing service", async () => {
    const probe = await probeBackingService(
      "https://seller.example.com/review",
      (async () => ({ status: 200 })) as unknown as typeof fetch,
    );
    expect(probe.ok).toBe(true);
    expect(probe.alreadyGated).toBe(false);
  });

  it("refuses an endpoint that already answers 402 (no double-gate)", async () => {
    const probe = await probeBackingService(
      "https://seller.example.com/review",
      (async () => ({ status: 402 })) as unknown as typeof fetch,
    );
    expect(probe.ok).toBe(false);
    expect(probe.alreadyGated).toBe(true);
    expect(probe.code).toBe("X402_SELLER_ALREADY_GATED");
  });

  it("refuses non-https endpoints and reports unreachable ones", async () => {
    const http = await probeBackingService("http://seller.example.com/review");
    expect(http.ok).toBe(false);
    expect(http.code).toBe("X402_SELLER_NO_ENDPOINT");
    const down = await probeBackingService(
      "https://seller.example.com/review",
      (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
    );
    expect(down.ok).toBe(false);
    expect(down.code).toBe("X402_SELLER_ENDPOINT_UNREACHABLE");
  });
});
