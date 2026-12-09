/**
 * Blocky402 facilitator module tests — facilitator fetch is fully mocked
 * (no network). Covers: live /supported shape (recorded Dec 8 2026),
 * fee-payer extraction, network support, unreachable/401/non-JSON
 * failures, and terms validation against the advertised fee-payer.
 * Fail-before proof: the validation tests pin the rail invariants
 * (exact / hedera:mainnet / HBAR-only / fee-payer match) — a terms
 * object violating any of them must fail validation.
 */
import { describe, expect, it } from "vitest";
import {
  BLOCKY402_MAINNET_FEE_PAYER,
  checkBlocky402Mainnet,
  extractHederaFeePayer,
  parseFacilitatorSupported,
  supportsHederaMainnet,
  validateSellerTerms,
} from "./x402-facilitator";
import type { PaymentRequirements } from "@x402/core/types";

/** Recorded live Blocky402 mainnet /supported body, Dec 8 2026. */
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

function mockFetch(body: unknown, status = 200): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  })) as unknown as typeof fetch;
}

function validTerms(): PaymentRequirements {
  return {
    scheme: "exact",
    network: "hedera:mainnet",
    amount: "100000000",
    asset: "0.0.0",
    payTo: "0.0.2002",
    maxTimeoutSeconds: 180,
    extra: { feePayer: BLOCKY402_MAINNET_FEE_PAYER },
  };
}

describe("parseFacilitatorSupported", () => {
  it("parses the recorded live mainnet /supported body", () => {
    const parsed = parseFacilitatorSupported(LIVE_SUPPORTED);
    expect(parsed).not.toBeNull();
    expect(parsed?.kinds).toHaveLength(1);
    expect(parsed?.extensions).toEqual(["bazaar"]);
    expect(parsed?.signers["hedera:*"]).toEqual(["0.0.10571514"]);
  });

  it("rejects malformed payloads instead of guessing", () => {
    expect(parseFacilitatorSupported(null)).toBeNull();
    expect(parseFacilitatorSupported({ kinds: "nope" })).toBeNull();
    expect(parseFacilitatorSupported({ kinds: [], extensions: [], signers: {} })).not.toBeNull();
    expect(
      parseFacilitatorSupported({
        kinds: [{ scheme: "exact", network: "hedera:mainnet" }],
        extensions: [],
        signers: {},
      }),
    ).toBeNull();
  });
});

describe("extractHederaFeePayer / supportsHederaMainnet", () => {
  it("extracts the advertised mainnet fee-payer", () => {
    const parsed = parseFacilitatorSupported(LIVE_SUPPORTED)!;
    expect(extractHederaFeePayer(parsed)).toBe("0.0.10571514");
    expect(supportsHederaMainnet(parsed)).toBe(true);
  });

  it("falls back to signers when the kind carries no extra.feePayer", () => {
    const parsed = parseFacilitatorSupported({
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:mainnet" }],
      extensions: [],
      signers: { "hedera:*": ["0.0.9999"] },
    })!;
    expect(extractHederaFeePayer(parsed)).toBe("0.0.9999");
  });

  it("returns null when hedera:mainnet is not advertised", () => {
    const parsed = parseFacilitatorSupported({
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" }],
      extensions: [],
      signers: {},
    })!;
    expect(extractHederaFeePayer(parsed)).toBeNull();
    expect(supportsHederaMainnet(parsed)).toBe(false);
  });
});

describe("checkBlocky402Mainnet", () => {
  it("accepts the recorded live /supported body", async () => {
    const result = await checkBlocky402Mainnet(mockFetch(LIVE_SUPPORTED));
    expect(result.ok).toBe(true);
    expect(result.feePayer).toBe("0.0.10571514");
    expect(result.extensions).toEqual(["bazaar"]);
  });

  it("reports unreachable instead of throwing", async () => {
    const failing = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const result = await checkBlocky402Mainnet(failing);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_FACILITATOR_UNREACHABLE");
  });

  it("reports unauthorized on 401 (mainnet key-gating per the facilitator docs)", async () => {
    const result = await checkBlocky402Mainnet(mockFetch({}, 401));
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_FACILITATOR_UNAUTHORIZED");
  });

  it("reports unsupported when hedera:mainnet is not listed", async () => {
    const result = await checkBlocky402Mainnet(
      mockFetch({
        kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" }],
        extensions: [],
        signers: {},
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_FACILITATOR_NETWORK_UNSUPPORTED");
  });

  it("reports unreachable on non-JSON", async () => {
    const result = await checkBlocky402Mainnet(mockFetch(new Error("bad json")));
    expect(result.ok).toBe(false);
    expect(result.code).toBe("X402_FACILITATOR_UNREACHABLE");
  });
});

describe("validateSellerTerms", () => {
  it("accepts valid terms against the advertised fee-payer", () => {
    expect(validateSellerTerms(validTerms(), BLOCKY402_MAINNET_FEE_PAYER).ok).toBe(true);
  });

  it("rejects a fee-payer that does not match the advertisement", () => {
    const result = validateSellerTerms(validTerms(), "0.0.9999");
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toMatch(/feePayer/);
  });

  it("rejects testnet, non-HBAR assets, and zero amounts", () => {
    const testnet = validateSellerTerms(
      { ...validTerms(), network: "hedera:testnet" as never },
      BLOCKY402_MAINNET_FEE_PAYER,
    );
    expect(testnet.ok).toBe(false);
    const token = validateSellerTerms(
      { ...validTerms(), asset: "0.0.456858" },
      BLOCKY402_MAINNET_FEE_PAYER,
    );
    expect(token.ok).toBe(false);
    const zero = validateSellerTerms(
      { ...validTerms(), amount: "0" },
      BLOCKY402_MAINNET_FEE_PAYER,
    );
    expect(zero.ok).toBe(false);
    const badPayTo = validateSellerTerms(
      { ...validTerms(), payTo: "not-an-account" },
      BLOCKY402_MAINNET_FEE_PAYER,
    );
    expect(badPayTo.ok).toBe(false);
  });
});
