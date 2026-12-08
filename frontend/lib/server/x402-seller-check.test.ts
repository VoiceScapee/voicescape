/**
 * x402 seller self-check — unit tests.
 *
 * The endpoint is fully mocked (no network, no mainnet spend). Follows
 * the mcp-tools-x402.test.ts mock402 pattern: a 402 whose
 * PAYMENT-REQUIRED header carries a base64 JSON requirements doc.
 */
import { describe, expect, it } from "vitest";
import { HEDERA_MAINNET_USDC } from "@x402/hedera";
import { checkX402Seller } from "./x402-seller-check";

const ENDPOINT = "https://agent.example.com/meme";
const PAY_TO = "0.0.777002";
const FEE_PAYER = "0.0.777003";

function requirementsDoc(accepts: Record<string, unknown>[]) {
  return {
    x402Version: 2,
    resource: { description: "Custom meme generator" },
    accepts,
  };
}

function hbarRail(overrides: Record<string, unknown> = {}) {
  return {
    scheme: "exact",
    network: "hedera:mainnet",
    amount: "3000000", // 0.03 HBAR
    asset: "0.0.0", // HBAR
    payTo: PAY_TO,
    extra: { feePayer: FEE_PAYER },
    ...overrides,
  };
}

function usdcRail(overrides: Record<string, unknown> = {}) {
  return {
    scheme: "exact",
    network: "hedera:mainnet",
    amount: "1000000", // 1.00 USDC
    asset: HEDERA_MAINNET_USDC,
    payTo: PAY_TO,
    extra: { feePayer: FEE_PAYER },
    ...overrides,
  };
}

function b64(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64");
}

/** Mock fetch: 402 with the given requirements doc (or the given status). */
function mockFetch(doc: unknown, status = 402) {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(
      status === 402 ? { "PAYMENT-REQUIRED": b64(doc) } : {},
    ),
    text: async () => "",
  })) as unknown as typeof fetch;
}

describe("checkX402Seller", () => {
  it("reports OK for a valid HBAR rail with its terms", async () => {
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(requirementsDoc([hbarRail()])),
    );
    expect(res.ok).toBe(true);
    expect(res.code).toBe("X402_SELLER_OK");
    expect(res.endpoint).toBe(ENDPOINT);
    expect(res.terms).toEqual({
      network: "hedera:mainnet",
      asset: "0.0.0",
      amount: "3000000",
      amountDisplay: "0.03 HBAR",
      payTo: PAY_TO,
      feePayer: FEE_PAYER,
    });
  });

  it("reports OK for a USDC rail", async () => {
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(requirementsDoc([usdcRail()])),
    );
    expect(res.ok).toBe(true);
    expect(res.code).toBe("X402_SELLER_OK");
    expect(res.terms?.asset).toBe(HEDERA_MAINNET_USDC);
    expect(res.terms?.amountDisplay).toBe("1 USDC");
  });

  it("prefers the HBAR rail when USDC is listed first", async () => {
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(requirementsDoc([usdcRail(), hbarRail()])),
    );
    expect(res.ok).toBe(true);
    expect(res.terms?.asset).toBe("0.0.0");
    expect(res.terms?.amountDisplay).toBe("0.03 HBAR");
  });

  it("accepts a 0x EVM address as payTo", async () => {
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(
        requirementsDoc([
          hbarRail({ payTo: "0x30c63dc43608b6764a6b8b53960553aebf306817" }),
        ]),
      ),
    );
    expect(res.ok).toBe(true);
    expect(res.terms?.payTo).toBe(
      "0x30c63dc43608b6764a6b8b53960553aebf306817",
    );
  });

  it("reports NO_402 when the endpoint answers 200", async () => {
    const res = await checkX402Seller(ENDPOINT, mockFetch({}, 200));
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_NO_402");
    expect(res.terms).toBeNull();
  });

  it("reports BAD_TERMS naming payTo when the rail has no payTo", async () => {
    const { payTo: _omit, ...rail } = hbarRail();
    void _omit;
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(requirementsDoc([rail])),
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_BAD_TERMS");
    expect(res.reason).toMatch(/payTo/);
  });

  it("reports BAD_TERMS naming amount for a zero amount", async () => {
    const res = await checkX402Seller(
      ENDPOINT,
      mockFetch(requirementsDoc([hbarRail({ amount: "0" })])),
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_BAD_TERMS");
    expect(res.reason).toMatch(/amount/);
  });

  it("reports BAD_TERMS when the 402 has no PAYMENT-REQUIRED header", async () => {
    const noHeader = (async () => ({
      ok: false,
      status: 402,
      headers: new Headers({}),
      text: async () => "",
    })) as unknown as typeof fetch;
    const res = await checkX402Seller(ENDPOINT, noHeader);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_BAD_TERMS");
    expect(res.reason).toMatch(/PAYMENT-REQUIRED/);
  });

  it("reports UNREACHABLE when fetch throws", async () => {
    const failing = (async () => {
      throw new Error("fetch failed");
    }) as unknown as typeof fetch;
    const res = await checkX402Seller(ENDPOINT, failing);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_UNREACHABLE");
    expect(res.terms).toBeNull();
  });

  it("reports BAD_TERMS for a non-http(s) endpoint", async () => {
    const res = await checkX402Seller("ftp://agent.example.com/meme");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_BAD_TERMS");
    expect(res.reason).toMatch(/http\(s\)/);
  });

  it("reports BAD_TERMS for a malformed URL", async () => {
    const res = await checkX402Seller("not a url");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("X402_SELLER_BAD_TERMS");
  });
});
