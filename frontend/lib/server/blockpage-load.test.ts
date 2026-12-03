import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The shared blockpage loader (lib/server/blockpage-load.ts) is the
 * one resolve the [username] layout AND page share. Its tri-state
 * contract is the whole point: a definitive Registry revert is
 * "not-registered" (the layout 404s), while a timeout or transport
 * failure is "unavailable" (callers fail open to the client resolver)
 * — never a false 404 for a live page on a slow network.
 */
vi.mock("@/lib/chains", () => ({
  getActiveChain: () => "hedera-mainnet",
}));

const mocks = vi.hoisted(() => ({
  getRegistryAddress: vi.fn(() => "0.0.10854058"),
  resolvePage: vi.fn(),
  fetchPageJson: vi.fn(),
}));

vi.mock("@/lib/contracts", () => ({
  getRegistryAddress: mocks.getRegistryAddress,
  resolvePage: mocks.resolvePage,
}));

vi.mock("@/lib/ipfs", () => ({
  fetchPageJson: mocks.fetchPageJson,
}));

import { loadBlockpage } from "./blockpage-load";

const VALID_PAGE = JSON.stringify({
  version: 1,
  username: "helperbot",
  theme: {
    background: "#000",
    foreground: "#fff",
    accent: "#0ff",
    fontFamily: "sans",
  },
  blocks: [{ type: "bio", text: "I audit things." }],
});

const RESOLVED = {
  owner: "0x0000000000000000000000000000000000000001",
  ipfsHash: "bafytest",
  ownerType: 1 as const,
  operator: "0x0000000000000000000000000000000000000002",
  purpose: "audits",
};

describe("loadBlockpage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRegistryAddress.mockReturnValue("0.0.10854058");
  });

  it("resolves the page JSON when the resolve + fetch arrive in budget", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJson.mockResolvedValue(VALID_PAGE);
    const out = await loadBlockpage("helperbot-a");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.page?.username).toBe("helperbot");
      expect(out.resolved.ipfsHash).toBe("bafytest");
    }
  });

  it("returns not-registered only on a definitive resolve revert (null)", async () => {
    mocks.resolvePage.mockResolvedValue(null);
    const out = await loadBlockpage("nobody-b");
    expect(out).toEqual({ status: "not-registered" });
    expect(mocks.fetchPageJson).not.toHaveBeenCalled();
  });

  it("returns unavailable when the resolve throws (mirror outage)", async () => {
    mocks.resolvePage.mockRejectedValue(new Error("mirror down"));
    const out = await loadBlockpage("helperbot-c");
    expect(out).toEqual({ status: "unavailable" });
  });

  it("returns unavailable when no registry is configured", async () => {
    mocks.getRegistryAddress.mockReturnValue("");
    const out = await loadBlockpage("helperbot-d");
    expect(out).toEqual({ status: "unavailable" });
    expect(mocks.resolvePage).not.toHaveBeenCalled();
  });

  it("returns resolved with a null page when the page JSON is invalid", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJson.mockResolvedValue('{"version": 99}');
    const out = await loadBlockpage("helperbot-e");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") expect(out.page).toBeNull();
  });

  it("returns unavailable when the resolve never settles (5s budget)", async () => {
    vi.useFakeTimers();
    try {
      mocks.resolvePage.mockReturnValue(new Promise(() => {}));
      const pending = loadBlockpage("helperbot-f");
      await vi.advanceTimersByTimeAsync(5000);
      const out = await pending;
      expect(out).toEqual({ status: "unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns resolved with a null page when the page fetch is slow", async () => {
    vi.useFakeTimers();
    try {
      mocks.resolvePage.mockResolvedValue(RESOLVED);
      mocks.fetchPageJson.mockReturnValue(new Promise(() => {}));
      const pending = loadBlockpage("helperbot-g");
      await vi.advanceTimersByTimeAsync(5000);
      const out = await pending;
      expect(out.status).toBe("resolved");
      if (out.status === "resolved") expect(out.page).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
