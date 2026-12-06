/**
 * On-chain history chain — regression tests.
 *
 * The chain module had zero coverage, which is how the tx-id bug
 * shipped: getRegistryAddress() returns the Registry's EVM address
 * (0xd87F…) when the env var is unset, and mirrorContractId passed it
 * through unmapped (the Registry's EVM address is not long-zero), so
 * the /transactions lookup's entity_id guard never matched and every
 * version came back txId: null. These tests pin the mapping and the
 * lookup against a stubbed mirror fetch — no network.
 */
import { describe, expect, it } from "vitest";
import {
  evmAddressToAccountId,
  mirrorContractId,
  resolveTxIds,
} from "./page-history-chain";

const REGISTRY_EVM = "0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58";
const REGISTRY_ID = "0.0.10854058";

function stubFetch(transactions: unknown[]) {
  return (async (url: string) => {
    // The eq: form is load-bearing — a bare timestamp is an upper bound
    // and returns the wrong transaction.
    expect(url).toContain("timestamp=eq:");
    return {
      ok: true,
      json: async () => ({ transactions }),
    };
  }) as unknown as typeof fetch;
}

describe("mirrorContractId", () => {
  it("maps the Registry's real EVM address to its Hedera id", () => {
    expect(mirrorContractId(REGISTRY_EVM)).toBe(REGISTRY_ID);
    expect(mirrorContractId(REGISTRY_EVM.toLowerCase())).toBe(REGISTRY_ID);
  });

  it("passes a Hedera id through unchanged", () => {
    expect(mirrorContractId(REGISTRY_ID)).toBe(REGISTRY_ID);
  });

  it("still decodes long-zero EVM addresses", () => {
    expect(evmAddressToAccountId("0x0000000000000000000000000000000000a5ad25")).toBe(
      "0.0.10857765",
    );
    expect(mirrorContractId("0x0000000000000000000000000000000000a5ad25")).toBe(
      "0.0.10857765",
    );
  });

  it("returns null for a real (non-long-zero) EVM address that is not the Registry", () => {
    expect(evmAddressToAccountId("0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca")).toBeNull();
  });
});

describe("resolveTxIds", () => {
  const tx = {
    transaction_id: "0.0.10857765-1789486157-853233585",
    entity_id: REGISTRY_ID,
    result: "SUCCESS",
  };

  it("resolves a tx id when given the Registry's EVM address", async () => {
    const out = await resolveTxIds(REGISTRY_EVM, ["1789486176.948021104"], {
      fetchImpl: stubFetch([tx]),
    });
    expect(out.get("1789486176.948021104")).toBe("0.0.10857765-1789486157-853233585");
  });

  it("resolves a tx id when given the Hedera id", async () => {
    const out = await resolveTxIds(REGISTRY_ID, ["1789486176.948021104"], {
      fetchImpl: stubFetch([tx]),
    });
    expect(out.get("1789486176.948021104")).toBe("0.0.10857765-1789486157-853233585");
  });

  it("returns null when no transaction matches the Registry (wrong entity)", async () => {
    const out = await resolveTxIds(REGISTRY_ID, ["1789486176.948021104"], {
      fetchImpl: stubFetch([{ ...tx, entity_id: "0.0.10854060" }]),
    });
    expect(out.get("1789486176.948021104")).toBeNull();
  });

  it("returns null when the mirror call fails", async () => {
    const out = await resolveTxIds(REGISTRY_ID, ["1789486176.948021104"], {
      fetchImpl: (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch,
    });
    expect(out.get("1789486176.948021104")).toBeNull();
  });
});
