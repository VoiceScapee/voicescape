/**
 * preflight tests — the mirror node is fully mocked (no network, no mainnet
 * spend). Covers: dry-run success, Error(string) revert decode, custom-error
 * revert data, mirror 500 + network failure degrading without throwing,
 * the exact contracts/call request shape, policy short-circuit before any
 * fetch, quote math, and the preflightTip/preflightBuy revert mapping.
 */
import { describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import { dryRunContractCall, preflightBuy, preflightTip } from "./preflight";
import { hbarToTinybars } from "./spending-policy";

const MIRROR_CALL_URL = "https://mainnet.mirrornode.hedera.com/api/v1/contracts/call";
const TIPS_EVM = "0x571D6d0C5D5ee7Fc1e47283Ad864305b7f7A88e0";
const FROM = "0x30c63dc43608b6764a6b8b53960553aebf306817"; // treasury 0.0.10424063
const ZERO_SELLER = "0x0000000000000000000000000000000000000000";

const HBAR = (n: number): bigint => hbarToTinybars(n);

/** Encode a Solidity Error(string) revert payload carrying `message`. */
function errorStringData(message: string): string {
  const coder = new ethers.AbiCoder();
  return "0x08c379a0" + coder.encode(["string"], [message]).slice(2);
}

function revertBody(data: string): Record<string, unknown> {
  return {
    _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED" }] },
    data,
  };
}

/** Mock fetch returning one canned mirror response; records every call. */
function mockFetch(status: number, body: unknown): {
  fetchFn: ReturnType<typeof vi.fn>;
  calls: Array<{ input: unknown; init: unknown }>;
} {
  const calls: Array<{ input: unknown; init: unknown }> = [];
  const fetchFn = vi.fn(async (input: unknown, init?: unknown) => {
    calls.push({ input, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as unknown as Response;
  });
  return { fetchFn, calls };
}

describe("dryRunContractCall", () => {
  it("returns ok on HTTP 200", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data: "0x1234",
      valueTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result).toEqual({
      ran: true,
      ok: true,
      httpStatus: 200,
      revertData: null,
      reason: null,
    });
  });

  it("posts the verified contracts/call shape: EVM hex from/to, data, value string, gas 600000", async () => {
    const { fetchFn, calls } = mockFetch(200, { result: "0x" });
    const iface = new ethers.Interface(["function tipPage(string username) payable"]);
    const data = iface.encodeFunctionData("tipPage", ["danny"]);
    await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data,
      valueTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe(MIRROR_CALL_URL);
    const init = calls[0].init as { method: string; body: string };
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      from: FROM,
      to: TIPS_EVM,
      data,
      value: "100000000",
      gas: 600000,
      estimate: false,
    });
  });

  it("decodes an Error(string) revert carrying the username", async () => {
    const username = "definitely-not-registered-xyz-123";
    const { fetchFn } = mockFetch(400, revertBody(errorStringData(username)));
    const result = await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data: "0x1234",
      valueTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ran).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.httpStatus).toBe(400);
    expect(result.revertData).toBe(errorStringData(username));
    expect(result.reason).toBe(username);
  });

  it("keeps custom-error revert data and names the selector", async () => {
    const { fetchFn } = mockFetch(400, revertBody("0x659d0bd5"));
    const result = await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data: "0x1234",
      valueTinybars: 0n,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.revertData).toBe("0x659d0bd5");
    expect(result.reason).toBe("contract reverted: 0x659d0bd5");
  });

  it("degrades on a mirror 500 without throwing", async () => {
    const { fetchFn } = mockFetch(500, { _status: { messages: [{ message: "boom" }] } });
    const result = await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data: "0x1234",
      valueTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result).toEqual({
      ran: true,
      ok: false,
      httpStatus: 500,
      revertData: null,
      reason: "mirror node returned HTTP 500",
    });
  });

  it("degrades on a network failure without throwing", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("fetch failed");
    });
    const result = await dryRunContractCall({
      toEvmAddress: TIPS_EVM,
      fromEvmAddress: FROM,
      data: "0x1234",
      valueTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ran).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.httpStatus).toBeNull();
    expect(result.revertData).toBeNull();
    expect(result.reason).toContain("fetch failed");
  });
});

describe("preflightTip", () => {
  it("short-circuits a policy-blocked tip before any fetch, quote still computed", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightTip({
      username: "danny",
      amountTinybars: HBAR(101),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(result.policy.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(result.dryRun).toEqual({
      ran: false,
      ok: false,
      httpStatus: null,
      revertData: null,
      reason: "dry-run skipped: policy blocked",
    });
    expect(result.quote).toEqual({
      grossHbar: "101",
      creatorNetHbar: "98.98",
      treasuryFeeHbar: "2.02",
      estNetworkFeeHbar: "0.1",
    });
  });

  it("passes with a successful dry-run and quotes the exact 98/2 split", async () => {
    const { fetchFn, calls } = mockFetch(200, { result: "0x" });
    const result = await preflightTip({
      username: "danny",
      amountTinybars: HBAR(1),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(result.code).toBe("PREFLIGHT_OK");
    expect(result.policy.code).toBe("SPEND_OK");
    expect(result.dryRun.ok).toBe(true);
    expect(result.dryRun.ran).toBe(true);
    expect(result.quote).toEqual({
      grossHbar: "1",
      creatorNetHbar: "0.98",
      treasuryFeeHbar: "0.02",
      estNetworkFeeHbar: "0.1",
    });
    // The dry-run simulated the exact tipPage call for this username.
    const body = JSON.parse((calls[0].init as { body: string }).body) as {
      data: string;
      to: string;
    };
    expect(body.to).toBe(TIPS_EVM);
    expect(body.data).toBe(
      new ethers.Interface(["function tipPage(string username) payable"]).encodeFunctionData(
        "tipPage",
        ["danny"],
      ),
    );
  });

  it("stays ok without a sender EVM address and skips the dry-run", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightTip({
      username: "danny",
      amountTinybars: HBAR(1),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.code).toBe("PREFLIGHT_OK");
    expect(result.dryRun).toEqual({
      ran: false,
      ok: false,
      httpStatus: null,
      revertData: null,
      reason: "dry-run skipped: no sender EVM address",
    });
  });

  it("treats a malformed sender address the same as no sender", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightTip({
      username: "danny",
      amountTinybars: HBAR(1),
      fromEvmAddress: "0.0.10424063",
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.dryRun.reason).toBe("dry-run skipped: no sender EVM address");
  });

  it("maps an Error(string) revert carrying the username to RECIPIENT_UNRESOLVED", async () => {
    const username = "definitely-not-registered-xyz-123";
    const { fetchFn } = mockFetch(400, revertBody(errorStringData(username)));
    const result = await preflightTip({
      username,
      amountTinybars: HBAR(1),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("PREFLIGHT_RECIPIENT_UNRESOLVED");
    expect(result.dryRun.reason).toBe(username);
  });

  it("maps any other revert to DRY_RUN_FAILED", async () => {
    const { fetchFn } = mockFetch(400, revertBody("0x659d0bd5"));
    const result = await preflightTip({
      username: "danny",
      amountTinybars: 0n + 1n, // 1 tinybar: passes policy, reverts on-chain shape only in the mock
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("PREFLIGHT_DRY_RUN_FAILED");
    expect(result.dryRun.revertData).toBe("0x659d0bd5");
  });

  it("quotes 1.5 HBAR with exact bigint 98/2 math", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightTip({
      username: "danny",
      amountTinybars: HBAR(1.5),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.quote).toEqual({
      grossHbar: "1.5",
      creatorNetHbar: "1.47",
      treasuryFeeHbar: "0.03",
      estNetworkFeeHbar: "0.1",
    });
  });
});

describe("preflightBuy", () => {
  it("passes with a successful dry-run", async () => {
    const { fetchFn, calls } = mockFetch(200, { result: "0x" });
    const result = await preflightBuy({
      sellerEvmAddress: "0x0000000000000000000000000000000000001234",
      listingRef: "listing-1",
      amountTinybars: HBAR(2),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(result.code).toBe("PREFLIGHT_OK");
    expect(result.quote).toEqual({
      grossHbar: "2",
      creatorNetHbar: "1.96",
      treasuryFeeHbar: "0.04",
      estNetworkFeeHbar: "0.1",
    });
    const body = JSON.parse((calls[0].init as { body: string }).body) as {
      data: string;
    };
    expect(body.data).toBe(
      new ethers.Interface([
        "function buyListing(address seller, string listingRef) payable",
      ]).encodeFunctionData("buyListing", [
        "0x0000000000000000000000000000000000001234",
        "listing-1",
      ]),
    );
  });

  it("maps a zero-seller custom-error revert to RECIPIENT_UNRESOLVED", async () => {
    const { fetchFn } = mockFetch(400, revertBody("0xbab7ca35"));
    const result = await preflightBuy({
      sellerEvmAddress: ZERO_SELLER,
      listingRef: "test",
      amountTinybars: HBAR(1),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("PREFLIGHT_RECIPIENT_UNRESOLVED");
    expect(result.dryRun.revertData).toBe("0xbab7ca35");
    expect(result.dryRun.reason).toBe("contract reverted: 0xbab7ca35");
  });

  it("fails closed on seller mismatch before any fetch", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightBuy({
      sellerEvmAddress: "0x" + "99".repeat(20),
      expectedSellerEvmAddress: "0x0000000000000000000000000000000000001234",
      listingRef: "listing-1", amountTinybars: HBAR(1), fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.code).toBe("PREFLIGHT_SELLER_MISMATCH");
  });

  it("short-circuits a policy-blocked purchase before any fetch", async () => {
    const { fetchFn } = mockFetch(200, { result: "0x" });
    const result = await preflightBuy({
      sellerEvmAddress: "0x0000000000000000000000000000000000001234",
      listingRef: "listing-1",
      amountTinybars: HBAR(500),
      fromEvmAddress: FROM,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(result.quote.grossHbar).toBe("500");
  });
});
