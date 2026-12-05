/**
 * Own-keys agent claim flow — unit tests.
 *
 * prepare_agent_self_claim / finalize_agent_self_claim /
 * complete_agent_self_claim, plus the self-mode claim-status copy. Every
 * mirror-node call is driven by a fixture fetch; the real network is never
 * touched. IPFS pinning is stubbed at the publish boundary (pinAgentPage
 * still assembles the real page document).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import {
  prepareAgentSelfClaim,
  finalizeAgentSelfClaim,
  completeAgentSelfClaim,
  usernameValidationIssue,
} from "./mcp-tools";
import { stashClaimPackage, getClaimPackage } from "./claim-packages";
import { getPackageStatus, setPackageStatus } from "./package-status";
import { resetKvStoreSingleton } from "./store";
import { GET as claimStatusGET } from "@/app/api/claim-packages/[id]/status/route";

vi.mock("./publish.js", () => ({
  publishPageJson: async () => ({ cid: "QmSelfClaimTestCidForUnitTests" }),
}));

const ok = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    json: async () => body,
  }) as unknown as Response;
const notFound = { ok: false, status: 404, json: async () => null } as unknown as Response;

const AGENT = "0.0.1234";
const AGENT_EVM = "0x0000000000000000000000000000000000001234";
const OTHER_EVM = "0x0000000000000000000000000000000000005678";

function fundedAccount(body: Record<string, unknown> = {}) {
  return ok({
    account: AGENT,
    evm_address: AGENT_EVM,
    balance: { balance: 500_000_000 },
    ...body,
  });
}

/** contracts/call fixture: "0x" = name free; encoded = name taken. */
function contractsCall(ownerEvm: string | null) {
  if (!ownerEvm) return ok({ result: "0x" });
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "string", "uint8", "address", "string"],
    [ownerEvm, "QmTaken", 1, ownerEvm, "taken"],
  );
  return ok({ result: encoded });
}

function freeNameFetch(accountBody: unknown = fundedAccount()) {
  return (async (url: string) => {
    if (url.includes("/contracts/call")) return contractsCall(null);
    // fundedAccount() already returns a Response-like — don't re-wrap.
    if (url.includes(`/accounts/${AGENT}`)) return accountBody as Response;
    throw new Error("unexpected fetch " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  resetKvStoreSingleton();
});

describe("prepare_agent_self_claim", () => {
  it("rejects a bad username with the machine-readable issue", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "ab", agent_account_id: AGENT, purpose: "test agent" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) {
      // Same structured message the registry wraps with
      // code/retryable/suggestions — see the route-level test.
      expect(res.error).toBe(usernameValidationIssue("ab").message);
    }
  });

  it("rejects an unknown agent account", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(null);
      if (url.includes("/accounts/0.0.7777")) return notFound;
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentSelfClaim(
      { username: "ghostbot", agent_account_id: "0.0.7777", purpose: "test" },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/not found on Hedera mainnet/);
  });

  it("rejects an unfunded agent account with a funding error", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "brokebot", agent_account_id: AGENT, purpose: "test" },
      freeNameFetch(ok({ account: AGENT, evm_address: AGENT_EVM, balance: { balance: 0 } })),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/holds no HBAR/);
  });

  it("rejects owner_type human and points at prepare_agent_claim", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "humanbot", agent_account_id: AGENT, purpose: "test", owner_type: "human" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/prepare_agent_claim/);
  });

  it("rejects a bad operator address", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "opbot", agent_account_id: AGENT, purpose: "test", operator: "nope" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/operator/);
  });

  it("rejects over-long fields instead of silently truncating them — error names the limit and actual length", async () => {
    const base = { username: "longbot", agent_account_id: AGENT, purpose: "test" };
    // display_name / capabilities are checked before any mirror call.
    const tooLongName = await prepareAgentSelfClaim({ ...base, display_name: "x".repeat(61) });
    expect("error" in tooLongName).toBe(true);
    if ("error" in tooLongName) expect(tooLongName.error).toMatch(/display_name is too long \(61 chars, max 60\)/);
    const tooLongCap = await prepareAgentSelfClaim({ ...base, capabilities: ["x".repeat(41)] });
    expect("error" in tooLongCap).toBe(true);
    if ("error" in tooLongCap) expect(tooLongCap.error).toMatch(/capability .* too long \(41 chars, max 40\)/);
    const tooManyCaps = await prepareAgentSelfClaim({
      ...base,
      capabilities: Array.from({ length: 21 }, (_, i) => `cap${i}`),
    });
    expect("error" in tooManyCaps).toBe(true);
    if ("error" in tooManyCaps) expect(tooManyCaps.error).toMatch(/too many capabilities \(21, max 20\)/);
    // Socials/links are checked after the funded-account check.
    const tooLongPlatform = await prepareAgentSelfClaim(
      { ...base, socials: [{ platform: "x".repeat(41), url: "https://x.com/a" }] },
      freeNameFetch(),
    );
    expect("error" in tooLongPlatform).toBe(true);
    if ("error" in tooLongPlatform) expect(tooLongPlatform.error).toMatch(/socials\[\]\.platform .* too long \(41 chars, max 40\)/);
    const tooManyLinks = await prepareAgentSelfClaim(
      {
        ...base,
        links: Array.from({ length: 13 }, (_, i) => ({ label: `l${i}`, url: `https://example.com/${i}` })),
      },
      freeNameFetch(),
    );
    expect("error" in tooManyLinks).toBe(true);
    if ("error" in tooManyLinks) expect(tooManyLinks.error).toMatch(/too many links \(13, max 12\)/);
  });

  it("happy path: stashes a self-mode package, pins nothing, returns agent-chat copy", async () => {
    const res = await prepareAgentSelfClaim(
      {
        username: "selfbot",
        agent_account_id: AGENT,
        purpose: "an independent agent with its own keys",
        capabilities: ["tipping"],
      },
      freeNameFetch(),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect("hollow" in res).toBe(false);
    if ("hollow" in res) return;
    expect(res.claim_package_id).toMatch(/^[0-9a-f]{32}$/);
    expect(res.agent_account_id).toBe(AGENT);
    // Mode "self" stashed; nothing pinned at prepare time.
    const pkg = await getClaimPackage(res.claim_package_id);
    expect(pkg?.mode).toBe("self");
    expect(pkg?.cid).toBeNull();
    expect(pkg?.ownerAccountId).toBe(AGENT);
    // Copy: human approves in the agent's own chat; the agent's key signs.
    expect(res.next).toMatch(/your own chat/i);
    expect(res.next).toMatch(/your key signs everything/i);
    expect(res.next).toMatch(/awaiting_agent_signature/);
    expect(res.preview_summary).toMatch(/you sign with your own key/);
    expect(res.what_youre_signing).toMatch(new RegExp(`owned by ${AGENT.replace(/\./g, "\\.")}`));
    // Operator disclosure: default (no override) is the agent's EVM address,
    // shown in the preview the human approves.
    expect(res.preview_summary).toMatch(/Operator \(recorded on-chain\): your account's EVM address/);
    expect(res.what_youre_signing).toMatch(/operator your account's EVM address/);
    expect(res.next).toMatch(/re-prepare with their wallet as the "operator" argument/);
    // No approval link — the human never opens a browser.
    expect("approve_url" in res).toBe(false);
  });

  it("explicit operator override is disclosed in the preview", async () => {
    const res = await prepareAgentSelfClaim(
      {
        username: "opdisclosed",
        agent_account_id: AGENT,
        purpose: "funded by a human",
        operator: "0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca",
      },
      freeNameFetch(),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect("hollow" in res).toBe(false);
    if ("hollow" in res) return;
    expect(res.operator).toBe("0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca");
    expect(res.preview_summary).toMatch(
      /Operator \(recorded on-chain\): 0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca/,
    );
    expect(res.what_youre_signing).toMatch(
      /operator 0x4fb76eaa5eb6152501e99ca385c21d3dedf4ccca recorded on-chain/,
    );
  });
});

describe("prepare_agent_self_claim hollow-account path (ecdsa_public_key)", () => {
  // Deterministic test vector: privkey 0x1234…cdef (ECDSA, test-only).
  const ECDSA_PUB =
    "02bb50e2d89a4ed70663d080659fe0ad4b9bc3e06c17a227433966cb59ceee020d";
  const ECDSA_ADDR = "0x1be31a94361a391bbafb2a4ccd704f57dc04d4bb";

  it("returns the exact fundable EVM address for a valid ECDSA public key", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", ecdsa_public_key: ECDSA_PUB, purpose: "an agent from base" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect("hollow" in res && res.hollow).toBe(true);
    if (!("hollow" in res)) return;
    expect(res.fund_address).toBe(ECDSA_ADDR);
    expect(res.next).toMatch(/at least 1 HBAR/);
    expect(res.next).toMatch(/auto-creates/);
    expect(res.next).toMatch(/agent_account_id/);
    // No package stashed — there is no account yet.
    expect("claim_package_id" in res).toBe(false);
  });

  it("accepts a 0x-prefixed public key", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", ecdsa_public_key: "0x" + ECDSA_PUB, purpose: "x" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    if (!("hollow" in res)) return;
    expect(res.fund_address).toBe(ECDSA_ADDR);
  });

  it("rejects an ED25519-looking key with a hollow-account explanation", async () => {
    const res = await prepareAgentSelfClaim(
      {
        username: "hollowbot",
        // 64 hex chars = 32-byte ED25519 public key shape
        ecdsa_public_key: "3b6a27bcceb6a42d62a3a8d483a6fcf1c6b0b1d9f2e0e8b0c7a3a4b0d9e8f1c2",
        purpose: "x",
      },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/ED25519/i);
  });

  it("rejects garbage keys without leaking anything", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", ecdsa_public_key: "not-a-key", purpose: "x" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) {
      expect(res.error).toMatch(/invalid ecdsa_public_key/);
      expect(res.error).toMatch(/Never pass a private key/);
    }
  });

  it("rejects passing both account and key", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", agent_account_id: AGENT, ecdsa_public_key: ECDSA_PUB, purpose: "x" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/exactly one of/);
  });

  it("rejects passing neither account nor key", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", purpose: "x" },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/ecdsa_public_key if you have no account yet/);
  });

  it("rejects an over-long nonce instead of silently truncating it", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", ecdsa_public_key: ECDSA_PUB, purpose: "x", nonce: "n".repeat(129) },
      freeNameFetch(),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/nonce is too long \(129 chars, max 128\)/);
  });

  it("accepts a nonce exactly at the 128-char limit", async () => {
    const res = await prepareAgentSelfClaim(
      { username: "hollowbot", ecdsa_public_key: ECDSA_PUB, purpose: "x", nonce: "n".repeat(128) },
      freeNameFetch(),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    if (!("hollow" in res)) return;
    expect(res.fund_address).toBe(ECDSA_ADDR);
    expect(res.reservation?.nonce).toBe("n".repeat(128));
  });
});

describe("finalize_agent_self_claim", () => {
  it("rejects an unknown package id", async () => {
    const res = await finalizeAgentSelfClaim({ claim_package_id: "nope" });
    expect("error" in res).toBe(true);
    const res2 = await finalizeAgentSelfClaim({
      claim_package_id: "0".repeat(32),
    });
    expect("error" in res2).toBe(true);
    if ("error" in res2) expect(res2.error).toMatch(/unknown or expired/);
  });

  it("rejects a sovereign-mode package", async () => {
    const rec = await stashClaimPackage({
      username: "sovbot",
      purpose: "sovereign package",
      pageUrl: "https://voicescape.vercel.app/sovbot",
    });
    expect(rec.mode).toBe("sovereign");
    const res = await finalizeAgentSelfClaim({ claim_package_id: rec.id });
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/human-approval claim/);
  });

  it("loses the race when the name is taken", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "racebot", agent_account_id: AGENT, purpose: "race test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(AGENT_EVM);
      if (url.includes(`/accounts/${AGENT}`)) return fundedAccount();
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await finalizeAgentSelfClaim({ claim_package_id: prep.claim_package_id }, fetchFn);
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/just registered by someone else/);
    const status = await getPackageStatus("claim", prep.claim_package_id);
    expect(status?.status).toBe("race_lost");
  });

  it("happy path: unsigned bytes with the agent as payer, status awaiting_agent_signature", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "finbot", agent_account_id: AGENT, purpose: "finalize test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const res = await finalizeAgentSelfClaim({ claim_package_id: prep.claim_package_id }, freeNameFetch());
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.unsignedTxBytes.length).toBeGreaterThan(100);
    // The frozen transaction's payer is the agent's own account.
    expect(res.transactionId).toMatch(new RegExp(`^${AGENT.replace(/\./g, "\\.")}@`));
    expect(res.signerAccountId).toBe(`hedera:mainnet:${AGENT}`);
    expect(res.agent_account_id).toBe(AGENT);
    expect(res.cid).toBe("QmSelfClaimTestCidForUnitTests");
    expect(res.signing_instructions).toMatch(/your own.*key/i);
    expect(res.signing_instructions).toMatch(/120s/);
    expect(res.cost_estimate).toMatch(/few cents/);
    const status = await getPackageStatus("claim", prep.claim_package_id);
    expect(status?.status).toBe("awaiting_agent_signature");
    expect(status?.detail).toMatch(/AGENT's own-key signature/);
  });

  it("replays the same bytes within 60s instead of minting a second tx", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "replaybot", agent_account_id: AGENT, purpose: "replay test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const first = await finalizeAgentSelfClaim({ claim_package_id: prep.claim_package_id }, freeNameFetch());
    const second = await finalizeAgentSelfClaim({ claim_package_id: prep.claim_package_id }, freeNameFetch());
    expect("error" in first).toBe(false);
    expect("error" in second).toBe(false);
    if ("error" in first || "error" in second) return;
    expect(second.unsignedTxBytes).toBe(first.unsignedTxBytes);
    expect(second.transactionId).toBe(first.transactionId);
  });
});

describe("complete_agent_self_claim", () => {
  it("errors when the page is not on-chain yet", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "waitbot", agent_account_id: AGENT, purpose: "wait test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(null);
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await completeAgentSelfClaim(
      { claim_package_id: prep.claim_package_id, transaction_id: "0.0.1234@1234567890.123456789" },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/not registered on-chain yet/);
  });

  it("completes when the page is registered to the agent's account", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "donebot", agent_account_id: AGENT, purpose: "done test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(AGENT_EVM);
      if (url.includes(`/accounts/${AGENT_EVM}`)) return ok({ account: AGENT });
      if (url.includes(`/accounts/${AGENT}`)) return fundedAccount();
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await completeAgentSelfClaim(
      { claim_package_id: prep.claim_package_id, transaction_id: "0.0.1234@1234567890.123456789" },
      fetchFn,
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.ok).toBe(true);
    expect(res.page_url).toMatch(/\/donebot$/);
    const status = await getPackageStatus("claim", prep.claim_package_id);
    expect(status?.status).toBe("completed");
  });

  it("rejects when the page is owned by someone else", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "hijackbot", agent_account_id: AGENT, purpose: "hijack test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(OTHER_EVM);
      if (url.includes(`/accounts/${OTHER_EVM}`)) return ok({ account: "0.0.5678" });
      if (url.includes(`/accounts/${AGENT}`)) return fundedAccount();
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await completeAgentSelfClaim(
      { claim_package_id: prep.claim_package_id, transaction_id: "0.0.1234@1234567890.123456789" },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/owned by 0\.0\.5678, not your account/);
  });

  it("is idempotent once completed", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "idemabot", agent_account_id: AGENT, purpose: "idempotent test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    await setPackageStatus("claim", prep.claim_package_id, "completed", { username: "idemabot" });
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return contractsCall(null);
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await completeAgentSelfClaim(
      { claim_package_id: prep.claim_package_id, transaction_id: "0.0.1234@1.1" },
      fetchFn,
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.ok).toBe(true);
    expect(res.already).toBe(true);
  });
});

describe("claim status copy for self mode", () => {
  const get = (id: string, params: { params: Promise<{ id: string }> } = { params: Promise.resolve({ id }) }) =>
    claimStatusGET(new Request("http://localhost/"), params as never);

  it("pending detail points at the agent's own chat, not a human approval link", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "copybot", agent_account_id: AGENT, purpose: "copy test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    const res = await get(prep.claim_package_id);
    const body = (await res.json()) as { status: string; detail: string };
    expect(body.status).toBe("pending");
    expect(body.detail).toMatch(/agent to finalize and sign with its own key/);
    expect(body.detail).not.toMatch(/human to open the approval link/);
  });

  it("awaiting_agent_signature self-heals to completed when the page lands on-chain", async () => {
    const prep = await prepareAgentSelfClaim(
      { username: "healbot", agent_account_id: AGENT, purpose: "heal test" },
      freeNameFetch(),
    );
    expect("error" in prep).toBe(false);
    if ("error" in prep || "hollow" in prep) return;
    await setPackageStatus("claim", prep.claim_package_id, "awaiting_agent_signature", {
      username: "healbot",
    });
    // lookupBlockpage is driven by the global fetch here — stub it.
    const origFetch = globalThis.fetch;
    (globalThis as Record<string, unknown>).fetch = (async (url: unknown) => {
      const u = String(url);
      if (u.includes("/contracts/call")) return contractsCall(AGENT_EVM);
      if (u.includes(`/accounts/${AGENT_EVM}`)) return ok({ account: AGENT });
      if (u.includes(`/accounts/${AGENT}`)) return fundedAccount();
      throw new Error("unexpected fetch " + u);
    }) as unknown as typeof fetch;
    try {
      const res = await get(prep.claim_package_id);
      const body = (await res.json()) as { status: string };
      expect(body.status).toBe("completed");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
