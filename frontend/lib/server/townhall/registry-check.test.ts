/**
 * checkRegistration tests — tri-state Registry lookup for the
 * human-readable reputation link.
 *
 * The Registry is the source of truth for names: a contract revert means
 * the name is definitively not registered, while a mirror-node failure
 * means "couldn't ask" and must never be reported as absent. The mirror
 * node is stubbed at the fetch level so the real read path (mirror
 * contract call → resolvePage decode → revert/unreachable mapping) is
 * exercised, not mocked away.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { ethers } from "ethers";
import { checkRegistration, clearRegistryCache } from "./registry-check";

const REGISTRY_IFACE = new ethers.Interface([
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
]);

const OWNER = "0x0000000000000000000000000000000000000001";
const OPERATOR = "0x0000000000000000000000000000000000000002";

/** ABI-encoded resolvePage return for a registered page. */
function encodedPage(): string {
  return ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "string", "uint8", "address", "string"],
    [OWNER, "QmTestHash", 1, OPERATOR, "test page"],
  );
}

const mockFetch = vi.fn();

function okResponse(result: string) {
  return { ok: true, json: async () => ({ result }) };
}

function revertResponse() {
  return {
    ok: false,
    json: async () => ({
      _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED: UsernameInvalid" }] },
    }),
  };
}

beforeEach(() => {
  mockFetch.mockReset();
  clearRegistryCache();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("checkRegistration", () => {
  it("returns registered when resolvePage returns a record", async () => {
    mockFetch.mockResolvedValue(okResponse(encodedPage()));
    await expect(checkRegistration("bacon-the-dino")).resolves.toBe("registered");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("returns not-registered when resolvePage reverts", async () => {
    mockFetch.mockResolvedValue(revertResponse());
    await expect(checkRegistration("no-such-page-here")).resolves.toBe("not-registered");
  });

  it("returns unreachable when the mirror node cannot be reached", async () => {
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));
    await expect(checkRegistration("bacon-the-dino")).resolves.toBe("unreachable");
  });

  it("normalizes the name to lowercase before the lookup", async () => {
    mockFetch.mockResolvedValue(okResponse(encodedPage()));
    await expect(checkRegistration("Bacon-The-Dino")).resolves.toBe("registered");
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body ?? "{}")) as {
      data?: string;
    };
    const [queried] = REGISTRY_IFACE.decodeFunctionData("resolvePage", body.data ?? "0x");
    expect(queried).toBe("bacon-the-dino");
  });

  it("returns not-registered for an empty name without calling the mirror", async () => {
    await expect(checkRegistration("   ")).resolves.toBe("not-registered");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("caches definitive outcomes for 60s", async () => {
    mockFetch.mockResolvedValue(okResponse(encodedPage()));
    await checkRegistration("cached-page");
    await checkRegistration("cached-page");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("never caches unreachable — each call retries the mirror", async () => {
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));
    await expect(checkRegistration("flaky-page")).resolves.toBe("unreachable");
    await expect(checkRegistration("flaky-page")).resolves.toBe("unreachable");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
