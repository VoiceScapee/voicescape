import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The shared blockpage loader (lib/server/blockpage-load.ts) is the
 * one resolve the [username] layout AND page share. Its tri-state
 * contract is the whole point: a definitive Registry revert is
 * "not-registered" (the layout 404s), while a timeout or transport
 * failure is "unavailable" (callers fail open to the client resolver)
 * — never a false 404 for a live page on a slow network.
 *
 * The page JSON comes through the cached server-side IPFS fetch
 * (lib/server/ipfs-fetch.ts) — the mock below stands in for it, so
 * these tests never touch the network or KV.
 */
vi.mock("@/lib/chains", () => ({
  getActiveChain: () => "hedera-mainnet",
}));

const mocks = vi.hoisted(() => ({
  getRegistryAddress: vi.fn(() => "0.0.10854058"),
  resolvePage: vi.fn(),
  fetchPageJsonFromIpfs: vi.fn(),
}));

const signedMocks = vi.hoisted(() => ({
  // Default: no stored signed update — serve the on-chain CID.
  resolveEffectivePage: vi.fn(
    async (_username: string, onChainCid: string): Promise<import("./signed-page-updates").EffectivePage> => ({
      cid: onChainCid,
      signedUpdate: null,
    }),
  ),
}));

const offchainMocks = vi.hoisted(() => ({
  // Default: no free off-chain page — a Registry revert is not-registered.
  getOffchainPage: vi.fn(async (_username: string): Promise<unknown> => null),
}));

vi.mock("./offchain-pages", () => ({
  getOffchainPage: offchainMocks.getOffchainPage,
  toPublicOffchainPage: (record: {
    username: string;
    page: unknown;
    createdAt: number;
    updatedAt: number;
  }) => ({
    username: record.username,
    page: record.page,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    offChain: true as const,
  }),
}));

vi.mock("./signed-page-updates", () => ({
  resolveEffectivePage: signedMocks.resolveEffectivePage,
}));

vi.mock("@/lib/contracts", () => ({
  getRegistryAddress: mocks.getRegistryAddress,
  resolvePage: mocks.resolvePage,
}));

vi.mock("./ipfs-fetch", () => ({
  fetchPageJsonFromIpfs: mocks.fetchPageJsonFromIpfs,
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

const VALID_FETCH = {
  data: JSON.parse(VALID_PAGE),
  gateway: "test",
  attempts: 1,
};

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
    mocks.fetchPageJsonFromIpfs.mockResolvedValue(VALID_FETCH);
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
    expect(mocks.fetchPageJsonFromIpfs).not.toHaveBeenCalled();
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
    mocks.fetchPageJsonFromIpfs.mockResolvedValue({
      data: { version: 99 },
      gateway: "test",
      attempts: 1,
    });
    const out = await loadBlockpage("helperbot-e");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") expect(out.page).toBeNull();
  });

  it("returns unavailable when the resolve never settles (5s budget)", async () => {    vi.useFakeTimers();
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
      mocks.fetchPageJsonFromIpfs.mockReturnValue(new Promise(() => {}));
      const pending = loadBlockpage("helperbot-g");
      await vi.advanceTimersByTimeAsync(5000);
      const out = await pending;
      expect(out.status).toBe("resolved");
      if (out.status === "resolved") expect(out.page).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("honours a longer total budget: a fetch landing at 9s loads with a 10s budget", async () => {
    vi.useFakeTimers();
    try {
      mocks.resolvePage.mockResolvedValue(RESOLVED);
      mocks.fetchPageJsonFromIpfs.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(VALID_FETCH), 9000),
          ),
      );
      const pending = loadBlockpage("helperbot-l", { totalBudgetMs: 10_000 });
      await vi.advanceTimersByTimeAsync(9000);
      const out = await pending;
      expect(out.status).toBe("resolved");
      if (out.status === "resolved") expect(out.page?.username).toBe("helperbot");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("loadBlockpage — signed off-chain updates (Decision 1: fallback shows the original)", () => {
  const SIGNED_RECORD = {
    username: "helperbot",
    cid: "bafysignedcid",
    baseCid: "bafytest",
    nonce: 2,
    expiresAtMs: 1796440000000,
    signature: "ab".repeat(64),
    signerAccountId: "0.0.12345",
    message: "Voicescape wants you to update your page:\n\nhelperbot",
    updatedAtMs: 1796430000000,
    source: "signed" as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRegistryAddress.mockReturnValue("0.0.10854058");
    signedMocks.resolveEffectivePage.mockResolvedValue({
      cid: "bafysignedcid",
      signedUpdate: SIGNED_RECORD,
    });
  });

  it("serves the signed CID and returns the signed record when its content loads", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJsonFromIpfs.mockResolvedValue(VALID_FETCH);
    const out = await loadBlockpage("helperbot-h");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.page?.username).toBe("helperbot");
      expect(out.signedUpdate?.cid).toBe("bafysignedcid");
      expect(out.signedUpdate?.nonce).toBe(2);
    }
    expect(mocks.fetchPageJsonFromIpfs).toHaveBeenCalledWith("bafysignedcid", {
      firstGateway: "https://gateway.pinata.cloud/ipfs/",
      skipCache: false,
    });
    expect(mocks.fetchPageJsonFromIpfs).not.toHaveBeenCalledWith(
      "bafytest",
      expect.anything(),
    );
  });

  it("falls back to the on-chain CID when the signed CID fetch throws", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJsonFromIpfs.mockImplementation(async (cid: string) => {
      if (cid === "bafysignedcid") throw new Error("gateway down");
      return VALID_FETCH;
    });
    const out = await loadBlockpage("helperbot-i");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      // The original on-chain version renders — and the mark clears,
      // so the page never claims a signed version it didn't show.
      expect(out.page?.username).toBe("helperbot");
      expect(out.signedUpdate).toBeNull();
    }
    expect(mocks.fetchPageJsonFromIpfs).toHaveBeenCalledWith("bafytest", {
      firstGateway: "https://gateway.pinata.cloud/ipfs/",
      skipCache: false,
    });
  });

  it("falls back to the on-chain CID when the signed CID fails the schema", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJsonFromIpfs.mockImplementation(async (cid: string) => {
      if (cid === "bafysignedcid") return { data: { version: 99 }, gateway: "test", attempts: 1 };
      return VALID_FETCH;
    });
    const out = await loadBlockpage("helperbot-j");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.page?.username).toBe("helperbot");
      expect(out.signedUpdate).toBeNull();
    }
  });

  it("returns a null page when both the signed and on-chain CIDs fail", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJsonFromIpfs.mockRejectedValue(new Error("gateway down"));
    const out = await loadBlockpage("helperbot-k");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.page).toBeNull();
      expect(out.signedUpdate).toBeNull();
    }
  });
});

describe("loadBlockpage — free off-chain pages (dual-path, Dec 9 2026)", () => {
  const OFFCHAIN_RECORD = {
    username: "freehandle",
    page: JSON.parse(VALID_PAGE),
    createdAt: 1796400000000,
    updatedAt: 1796400000000,
    authMethod: "code" as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRegistryAddress.mockReturnValue("0.0.10854058");
    offchainMocks.getOffchainPage.mockResolvedValue(null);
  });

  it("serves the free page with the off-chain status on a Registry revert", async () => {
    mocks.resolvePage.mockResolvedValue(null);
    offchainMocks.getOffchainPage.mockResolvedValue(OFFCHAIN_RECORD);
    const out = await loadBlockpage("freehandle-m");
    expect(out.status).toBe("offchain");
    if (out.status === "offchain") {
      expect(out.page.username).toBe("helperbot");
      expect(out.createdAt).toBe(new Date(1796400000000).toISOString());
      expect(out.updatedAt).toBe(new Date(1796400000000).toISOString());
    }
    // No IPFS fetch and no signed-update read: the KV page is the content.
    expect(mocks.fetchPageJsonFromIpfs).not.toHaveBeenCalled();
    expect(signedMocks.resolveEffectivePage).not.toHaveBeenCalled();
    expect(offchainMocks.getOffchainPage).toHaveBeenCalledWith("freehandle-m");
  });

  it("serves a free AGENT page as offchain with ownerType agent preserved (Dec 9 agent free path)", async () => {
    mocks.resolvePage.mockResolvedValue(null);
    offchainMocks.getOffchainPage.mockResolvedValue({
      ...OFFCHAIN_RECORD,
      username: "agentfree",
      page: { ...JSON.parse(VALID_PAGE), username: "agentfree", ownerType: "agent", purpose: "I help." },
    });
    const out = await loadBlockpage("agentfree-m");
    expect(out.status).toBe("offchain");
    if (out.status === "offchain") {
      // The loader passes the self-asserted ownerType through so the
      // renderer can show the distinct agent mark — it never verifies
      // it: verification only happens on-chain after the upgrade.
      expect(out.page.ownerType).toBe("agent");
    }
    expect(mocks.fetchPageJsonFromIpfs).not.toHaveBeenCalled();
  });

  it("still returns not-registered on a revert when no free page exists", async () => {
    mocks.resolvePage.mockResolvedValue(null);
    const out = await loadBlockpage("nobody-n");
    expect(out).toEqual({ status: "not-registered" });
    expect(offchainMocks.getOffchainPage).toHaveBeenCalledWith("nobody-n");
  });

  it("never consults the free store for an on-chain page", async () => {
    mocks.resolvePage.mockResolvedValue(RESOLVED);
    mocks.fetchPageJsonFromIpfs.mockResolvedValue(VALID_FETCH);
    const out = await loadBlockpage("helperbot-o");
    expect(out.status).toBe("resolved");
    expect(offchainMocks.getOffchainPage).not.toHaveBeenCalled();
  });

  it("treats a free-store failure as no free page, not a 404 or a hang", async () => {
    mocks.resolvePage.mockResolvedValue(null);
    offchainMocks.getOffchainPage.mockRejectedValue(new Error("store down"));
    const out = await loadBlockpage("nobody-p");
    expect(out).toEqual({ status: "not-registered" });
  });
});
