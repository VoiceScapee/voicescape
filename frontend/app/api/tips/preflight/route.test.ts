/**
 * POST /api/tips/preflight route tests: validation → 400, policy-blocked
 * amounts surface as a 200 PreflightResult (not an HTTP error), happy-path
 * tip/buy return policy + quote, and a dry-run revert naming the username
 * maps to PREFLIGHT_RECIPIENT_UNRESOLVED. The mirror node is stubbed
 * (no network); the KV store is the real in-memory store, cleared
 * between tests (same pattern as verify-forward/route.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import { getKvStore } from "@/lib/server/store";

vi.mock("@/lib/server/townhall/handlers", () => ({
  defaultDeps: () => ({ mirror: { resolveAccountId: async (a: string) => a.toLowerCase() } }),
  verifyBuySeller: async (_d: unknown, id: string) =>
    id === "badge-1"
      ? { status: 200, json: { verified: true, sellerAddress: "0x" + "22".repeat(20) } }
      : { status: 200, json: { verified: false, reason: "unverified" } },
}));
import { POST } from "./route";

const MIRROR_CALL = "https://mainnet.mirrornode.hedera.com/api/v1/contracts/call";
const SENDER = "0x" + "11".repeat(20);
const SELLER = "0x" + "22".repeat(20);

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/tips/preflight", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function stubMirror(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url) === MIRROR_CALL) {
        return { ok: status >= 200 && status < 300, status, json: async () => body };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

beforeEach(async () => {
  await getKvStore().clearPrefix("vs:iprl:");
  stubMirror(200, { result: "0x" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/tips/preflight", () => {
  it("passes a tip without a sender (dry-run skipped, not faked)", async () => {
    const res = await POST(req({ kind: "tip", username: "creator-bob", amount_hbar: "1" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.code).toBe("PREFLIGHT_OK");
    expect(body.policy.code).toBe("SPEND_OK");
    expect(body.dryRun.ran).toBe(false);
    expect(body.quote.grossHbar).toBe("1");
    expect(body.quote.creatorNetHbar).toBe("0.98");
    expect(body.quote.treasuryFeeHbar).toBe("0.02");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("dry-runs a tip when the sender EVM address is given", async () => {
    const res = await POST(
      req({ kind: "tip", username: "creator-bob", amount_hbar: "1", from_evm_address: SENDER }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.dryRun.ran).toBe(true);
    expect(body.dryRun.ok).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("dry-runs a buy when the sender EVM address is given", async () => {
    const res = await POST(
      req({
        kind: "buy",
        seller_evm: SELLER,
        listing_ref: "badge-1",
        amount_hbar: "2.5",
        from_evm_address: SENDER,
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.quote.grossHbar).toBe("2.5");
  });

  it("fails closed when buy seller does not match Registry-resolved owner", async () => {
    const res = await POST(req({ kind: "buy", seller_evm: "0x" + "99".repeat(20), listing_ref: "badge-1", amount_hbar: "1", from_evm_address: SENDER }));
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.code).toBe("PREFLIGHT_SELLER_MISMATCH");
  });

  it("returns a policy-blocked PreflightResult (200) for an over-cap tip", async () => {
    const res = await POST(req({ kind: "tip", username: "creator-bob", amount_hbar: "101" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(body.policy.code).toBe("SPEND_OVER_PER_TX_CAP");
    expect(body.dryRun.ran).toBe(false);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("400s on an invalid username", async () => {
    const res = await POST(req({ kind: "tip", username: "BAD NAME", amount_hbar: "1" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("PREFLIGHT_INVALID_INPUT");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("400s on a bad seller EVM address", async () => {
    const res = await POST(
      req({ kind: "buy", seller_evm: "0.0.123", listing_ref: "badge-1", amount_hbar: "1" }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("PREFLIGHT_INVALID_INPUT");
  });

  it("400s on a missing listing_ref", async () => {
    const res = await POST(
      req({ kind: "buy", seller_evm: SELLER, listing_ref: "  ", amount_hbar: "1" }),
    );
    expect(res.status).toBe(400);
  });

  it("400s on zero, negative, and malformed amounts", async () => {
    for (const amount_hbar of ["0", "-1", "abc", "1.123456789"]) {
      const res = await POST(req({ kind: "tip", username: "creator-bob", amount_hbar }));
      expect(res.status).toBe(400);
    }
  });

  it("400s on a bad from_evm_address", async () => {
    const res = await POST(
      req({ kind: "tip", username: "creator-bob", amount_hbar: "1", from_evm_address: "0.0.1" }),
    );
    expect(res.status).toBe(400);
  });

  it("400s on an unknown kind", async () => {
    const res = await POST(req({ kind: "donate", username: "creator-bob", amount_hbar: "1" }));
    expect(res.status).toBe(400);
  });

  it("maps a dry-run revert naming the username to PREFLIGHT_RECIPIENT_UNRESOLVED", async () => {
    const encoded = new ethers.AbiCoder().encode(["string"], ["ghost-page"]).slice(2);
    stubMirror(400, { data: `0x08c379a0${encoded}` });
    const res = await POST(
      req({ kind: "tip", username: "ghost-page", amount_hbar: "1", from_evm_address: SENDER }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.code).toBe("PREFLIGHT_RECIPIENT_UNRESOLVED");
    expect(body.dryRun.ok).toBe(false);
    expect(body.dryRun.reason).toBe("ghost-page");
  });
});
