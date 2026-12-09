/**
 * POST /api/claims/offchain/upgrade — route tests.
 *
 * The upgrade retires a free off-chain page after the same name registers
 * on-chain: the caller proves ownership either with the wallet that now
 * owns the page on-chain, or with the free code/passkey session for the
 * handle plus a live Registry record for the name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { resetKvStoreSingleton } from "@/lib/server/store";
import { saveOffchainPage, getOffchainPage } from "@/lib/server/offchain-pages";

const mocks = vi.hoisted(() => ({
  owns: { ok: true, ownerAddress: "0xabc" } as
    | { ok: true; ownerAddress: string }
    | { ok: false; status: number; error: string },
  registryRecord: null as null | { owner: string; ipfsHash: string },
  verifySession: vi.fn(),
}));

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    verifySession: mocks.verifySession,
  }),
}));

vi.mock("@/lib/server/code-route-auth", () => ({
  isRegisteredPage: async () => mocks.registryRecord !== null,
  checkWalletOwnsPage: async () => mocks.owns,
}));

vi.mock("@/lib/server/townhall/registry-check", () => ({
  defaultRegistryPort: () => ({
    resolvePage: async () => mocks.registryRecord,
  }),
}));

const WALLET_TOKEN = "wallet-token.abc";
const CODE_TOKEN = "code-token.freehandle";
const AGENT_TOKEN = "agent-token.x";

const VALID_PAGE = {
  version: 1,
  username: "freehandle",
  theme: {
    background: "#0a0e1a",
    foreground: "#e8ecf4",
    accent: "#7c5cff",
    fontFamily: "system-ui, sans-serif",
  },
  blocks: [{ type: "bio", text: "hello, I make things" }],
};

import { POST } from "./route";

beforeEach(() => {
  resetKvStoreSingleton();
  mocks.owns = { ok: true, ownerAddress: "0xabc" };
  mocks.registryRecord = {
    owner: "0x0000000000000000000000000000000000000abc",
    ipfsHash: "bafyupgrade",
  };
  mocks.verifySession.mockImplementation(async (cred: unknown) => {
    if (cred === WALLET_TOKEN) {
      return {
        ok: true,
        session: {
          address: "0x0000000000000000000000000000000000000abc",
          chainId: 296,
          nonce: "n1",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999,
        },
      };
    }
    if (cred === CODE_TOKEN) {
      return {
        ok: true,
        session: {
          address: "0x0000000000000000000000000000000000000001",
          chainId: 296,
          username: "freehandle",
          authMethod: "code",
          nonce: "n1",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999,
        },
      };
    }
    if (cred === AGENT_TOKEN) {
      return {
        ok: true,
        session: {
          address: "0x0000000000000000000000000000000000000002",
          chainId: 296,
          username: "agentx",
          agent: true,
          nonce: "n1",
          issuedAtMs: 1_000_000,
          expiresAtMs: 9_999_999_999,
        },
      };
    }
    return { ok: false, error: "missing session: sign in first" };
  });
});

function req(body: unknown, token?: string): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": "10.9.9.9",
  };
  if (token) headers[SESSION_HEADER] = token;
  return new NextRequest("https://voicescape.vercel.app/api/claims/offchain/upgrade", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function seedFreePage(): Promise<void> {
  const saved = await saveOffchainPage({
    username: "freehandle",
    page: VALID_PAGE,
    authMethod: "code",
  });
  expect(saved.ok).toBe(true);
}

describe("POST /api/claims/offchain/upgrade", () => {
  it("401 with no session", async () => {
    const res = await POST(req({ username: "freehandle" }));
    expect(res.status).toBe(401);
  });

  it("403 for agent tokens", async () => {
    const res = await POST(req({ username: "freehandle" }, AGENT_TOKEN));
    expect(res.status).toBe(403);
  });

  it("404 when the wallet owns the page but no free page exists", async () => {
    const res = await POST(req({ username: "freehandle" }, WALLET_TOKEN));
    expect(res.status).toBe(404);
  });

  it("403 when the wallet does not own the page on-chain", async () => {
    await seedFreePage();
    mocks.owns = {
      ok: false,
      status: 403,
      error: "this wallet does not own the page",
    };
    const res = await POST(req({ username: "freehandle" }, WALLET_TOKEN));
    expect(res.status).toBe(403);
    // The free page survives a failed upgrade — nothing is deleted.
    expect(await getOffchainPage("freehandle")).not.toBeNull();
  });

  it("wallet path: retires the free page and returns the on-chain owner", async () => {
    await seedFreePage();
    const res = await POST(req({ username: "freehandle" }, WALLET_TOKEN));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.upgraded).toBe(true);
    expect(body.username).toBe("freehandle");
    expect(body.ownerAddress).toBe("0xabc");
    expect(await getOffchainPage("freehandle")).toBeNull();
  });

  it("code path: the free session + a live Registry record retires the page", async () => {
    await seedFreePage();
    const res = await POST(req({ username: "freehandle" }, CODE_TOKEN));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.upgraded).toBe(true);
    expect(body.ownerAddress).toBe("0x0000000000000000000000000000000000000abc");
    expect(await getOffchainPage("freehandle")).toBeNull();
  });

  it("code path: 409 when the name is not on-chain yet", async () => {
    await seedFreePage();
    mocks.registryRecord = null;
    const res = await POST(req({ username: "freehandle" }, CODE_TOKEN));
    expect(res.status).toBe(409);
    expect(await getOffchainPage("freehandle")).not.toBeNull();
  });

  it("400 when the code session names another handle", async () => {
    await seedFreePage();
    const res = await POST(req({ username: "someone-else" }, CODE_TOKEN));
    expect(res.status).toBe(400);
  });
});
