/**
 * Signed proposal approve tests — the free message-signature path.
 *
 * The finalized proposal is signed as a MESSAGE (no tx) and submitted
 * to the signed-update endpoint. A wallet that goes silent gets one
 * re-wake + retry; a second failure is an honest error, never a silent
 * fallback to a gas transaction.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { SignedUpdateSignTimeoutError } from "./signed-page-updates";
import { NoWalletPairingError, OwnerMismatchError } from "./prepared-tx";

const mocks = vi.hoisted(() => ({
  getHederaPairing: vi.fn(),
  restoreHederaPairing: vi.fn(),
  rewakeHederaPairing: vi.fn(),
  signPageUpdateMessage: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/lib/wallet", () => ({
  getHederaPairing: mocks.getHederaPairing,
  restoreHederaPairing: mocks.restoreHederaPairing,
  rewakeHederaPairing: mocks.rewakeHederaPairing,
}));

vi.mock("@/lib/report-error", () => ({
  reportError: mocks.reportError,
}));

vi.mock("@/lib/signed-page-updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signed-page-updates")>();
  return { ...actual, signPageUpdateMessage: mocks.signPageUpdateMessage };
});

import {
  approveSignedPageUpdate,
  SignedApproveError,
  type SignedFinalize,
} from "./signed-proposal-approve";

const OWNER = "0.0.111";
const fin: SignedFinalize = {
  mode: "signed",
  username: "danny",
  owner_account_id: OWNER,
  signerAccountId: OWNER,
  cid: "QmNew",
  baseCid: "QmOld",
};

const pairing = { hc: { signMessage: vi.fn() }, accountId: OWNER };

function fetchMock() {
  let getCount = 0;
  return vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const json = async () => {
      if (method === "POST") return { ok: true, nonce: 1, nextNonce: 2 };
      // GET signed-update: the first read is the nonce fetch (no update
      // yet); later reads are the confirm poll (new CID served).
      getCount += 1;
      if (getCount === 1) return { found: false, nextNonce: 1 };
      return { found: true, cid: "QmNew", nextNonce: 2 };
    };
    return { ok: true, status: 200, json } as unknown as Response;
  });
}

describe("approveSignedPageUpdate", () => {
  let fetchFn: ReturnType<typeof fetchMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { window: unknown }).window = {
      location: { origin: "https://voicescape.vercel.app" },
    };
    fetchFn = fetchMock();
    globalThis.fetch = fetchFn as unknown as typeof fetch;
    mocks.getHederaPairing.mockReturnValue(pairing);
    mocks.restoreHederaPairing.mockResolvedValue(null);
    mocks.rewakeHederaPairing.mockResolvedValue(null);
    mocks.signPageUpdateMessage.mockResolvedValue({
      message: "Voicescape wants you to update your page:\n\ndanny",
      signatureHex: "ab".repeat(64),
    });
  });

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("signs the message and submits it — no tx, confirmed, free", async () => {
    const result = await approveSignedPageUpdate(fin);
    expect(result).toMatchObject({
      txId: "",
      confirmed: true,
      signed: true,
      username: "danny",
      cid: "QmNew",
      nonce: 1,
    });
    // The submit POST carries the signed message, not tx bytes.
    const post = fetchFn.mock.calls.find((c) => c[1]?.method === "POST");
    expect(post).toBeDefined();
    const body = JSON.parse(String(post![1]!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      username: "danny",
      cid: "QmNew",
      baseCid: "QmOld",
      nonce: 1,
      signature: "ab".repeat(64),
    });
    expect(String(body.message)).toContain("Voicescape wants you to update your page:");
    // Nothing ever went to a chain endpoint.
    expect(fetchFn.mock.calls.every((c) => String(c[0]).includes("signed-update"))).toBe(true);
  });

  it("a silent wallet gets one re-wake + retry, then succeeds", async () => {
    const rewoken = { hc: { signMessage: vi.fn() }, accountId: OWNER };
    mocks.rewakeHederaPairing.mockResolvedValue(rewoken);
    mocks.signPageUpdateMessage
      .mockRejectedValueOnce(new SignedUpdateSignTimeoutError())
      .mockResolvedValueOnce({
        message: "Voicescape wants you to update your page:\n\ndanny",
        signatureHex: "cd".repeat(64),
      });
    const result = await approveSignedPageUpdate(fin);
    expect(result.confirmed).toBe(true);
    expect(mocks.rewakeHederaPairing).toHaveBeenCalledTimes(1);
    expect(mocks.signPageUpdateMessage).toHaveBeenCalledTimes(2);
  });

  it("a twice-silent wallet is an honest error — and nothing is submitted", async () => {
    mocks.signPageUpdateMessage.mockRejectedValue(new SignedUpdateSignTimeoutError());
    await expect(approveSignedPageUpdate(fin)).rejects.toThrow(SignedApproveError);
    await expect(approveSignedPageUpdate(fin)).rejects.toThrow(/couldn't sign/i);
    // No submit POST ever fired: no silent fallback to a gas tx.
    expect(fetchFn.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(0);
  });

  it("no pairing is a pairing error, not a silent failure", async () => {
    mocks.getHederaPairing.mockReturnValue(null);
    await expect(approveSignedPageUpdate(fin)).rejects.toThrow(NoWalletPairingError);
    expect(mocks.signPageUpdateMessage).not.toHaveBeenCalled();
  });

  it("refuses to sign as the wrong account", async () => {
    await expect(
      approveSignedPageUpdate(fin, { expectedOwnerAccountId: "0.0.999" }),
    ).rejects.toThrow(OwnerMismatchError);
    expect(mocks.signPageUpdateMessage).not.toHaveBeenCalled();
  });

  it("a rejected submit surfaces the server's message", async () => {
    fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const json = async () =>
        method === "POST"
          ? { ok: false, error: "stale base CID" }
          : { found: false, nextNonce: 1 };
      return {
        ok: method !== "POST",
        status: method === "POST" ? 409 : 404,
        json,
      } as unknown as Response;
    });
    globalThis.fetch = fetchFn as unknown as typeof fetch;
    await expect(approveSignedPageUpdate(fin)).rejects.toThrow(/stale base CID/);
  });
});
