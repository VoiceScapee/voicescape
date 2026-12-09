/**
 * Claim-code sign-in flow tests — the full exchange and the boundaries
 * the plan requires, end to end through the real auth port and the real
 * route handlers. No network: the registry/mirror/HCS are stubbed only
 * where a Town Hall handler needs them; the code record, the session
 * tokens, and the quotas all run on the shared in-memory store.
 *
 * Covered here (the module-level unit tests live in
 * user-signin-codes.test.ts):
 * - login exchange (route): code → code session token; wrong code 401;
 *   seed-phrase input 400 with an explicit error; 5 failures → 15-min
 *   lockout (429) on that presented code value.
 * - rotation kills old tokens; revocation kills all tokens (auth layer).
 * - Town Hall rejection via code (forum post + chat, real handler +
 *   real auth port): 403 with a wallet-sign-in message. Wallet control
 *   still posts.
 * - content-update rejection via code: the signed-update route needs
 *   the owner's signature — a code token alone cannot drive it.
 * - mint rejection via code: /api/agents/token/issue 401s a code token
 *   (fail-closed port default). Pin (publish-adjacent spend) 401s too.
 * - per-code daily write cap via code (route-level, /api/dms).
 * - code + wallet sessions coexisting: different tokens, different
 *   revocation counters — killing one never kills the other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "./store";
import { SESSION_TTL_MS } from "../session-message";
import {
  bumpSessionVersion,
  issueSessionToken,
  testAuthPort,
  verifySessionToken,
} from "./townhall/auth";
import {
  bumpCodeSessionVersion,
  clearUserSigninCodes,
  generateUserSigninCode,
  getCodeSessionVersion,
  mintUserSigninCode,
  revokeUserSigninCode,
} from "./user-signin-codes";
import { POST as codeLogin } from "../../app/api/auth/code/login/route";
import { POST as tokenIssue } from "../../app/api/agents/token/issue/route";
import { POST as pinPost } from "../../app/api/pin/route";
import { POST as dmsPost } from "../../app/api/dms/route";
import { POST as signedUpdatePost } from "../../app/api/pages/[username]/signed-update/route";
import {
  createPost,
  postChat,
  type TownhallDeps,
} from "./townhall/handlers";
import { MemoryHcsClient } from "./townhall/hcs";
import type { MirrorPort } from "./townhall/mirror";
import type { RegistryPort } from "./townhall/registry-check";
import type { SalesPort } from "./townhall/sales";

process.env.TOWNHALL_TOPIC_FORUM = "0.0.7001";
process.env.TOWNHALL_TOPIC_CHAT = "0.0.7002";
process.env.TOWNHALL_TOPIC_VOTES = "0.0.7003";
process.env.TOWNHALL_TOPIC_GOV = "0.0.7004";
process.env.TOWNHALL_TOPIC_MARKET = "0.0.7005";
process.env.TOWNHALL_MODS = "brandon";
process.env.HCS_SUBMIT_FEE_TINYBARS = "100";

const NOW = Date.now();
const CHAIN_ID = 295; // Hedera mainnet — must match getActiveChain() (the login route mints with it)
const ORIGIN = "https://voicescape.vercel.app";

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "code-flow-test-secret");
  await clearUserSigninCodes();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Mint a code session token for a username, the way the login route does. */
async function loginAsCode(username: string, owner: string): Promise<string> {
  const store = getKvStore();
  const { code } = await mintUserSigninCode(username, owner, {}, store);
  const res = await codeLogin(
    new NextRequest("http://localhost/api/auth/code/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "10.9.9.1",
      },
      body: JSON.stringify({ username, code }),
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; token: string };
  expect(body.ok).toBe(true);
  expect(typeof body.token).toBe("string");
  return body.token;
}

function walletToken(address: string): string {
  return issueSessionToken(
    {
      address: address.toLowerCase(),
      chainId: CHAIN_ID,
      nonce: "cc".repeat(16),
      expiresAtMs: NOW + SESSION_TTL_MS,
    },
    NOW,
    0,
  );
}

function codeToken(
  username: string,
  owner: string,
  codeVer: number,
  sessionVer: number,
): string {
  return issueSessionToken(
    {
      address: owner.toLowerCase(),
      chainId: CHAIN_ID,
      nonce: "dd".repeat(16),
      expiresAtMs: NOW + SESSION_TTL_MS,
    },
    NOW,
    sessionVer,
    { authMethod: "code", username, codeVer },
  );
}

describe("POST /api/auth/code/login — the exchange", () => {
  it("exchanges a valid code for a code session token", async () => {
    const owner = "0x00000000000000000000000000000000000000c1";
    const { code } = await mintUserSigninCode("flowlogin", owner, {}, getKvStore());
    const res = await codeLogin(
      new NextRequest("http://localhost/api/auth/code/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.9.9.2",
        },
        body: JSON.stringify({ username: "flowlogin", code }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      token: string;
      session: { address: string; username: string; authMethod: string };
    };
    expect(body.ok).toBe(true);
    expect(body.session.username).toBe("flowlogin");
    expect(body.session.authMethod).toBe("code");
    expect(body.session.address).toBe(owner);

    // The token verifies as a code session only where allowCode is set…
    const allowed = await verifySessionToken(body.token, NOW, getKvStore(), {
      allowCode: true,
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.session.authMethod).toBe("code");
      expect(allowed.session.username).toBe("flowlogin");
      expect(allowed.session.codeVer).toBe(1);
    }
    // …and is rejected by the fail-closed default everywhere else.
    const denied = await verifySessionToken(body.token, NOW, getKvStore());
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error).toMatch(/code sessions are not accepted/);
  });

  it("rejects a wrong code with a generic 401", async () => {
    const owner = "0x00000000000000000000000000000000000000c2";
    await mintUserSigninCode("flowwrong", owner, {}, getKvStore());
    const res = await codeLogin(
      new NextRequest("http://localhost/api/auth/code/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.9.9.3",
        },
        body: JSON.stringify({ username: "flowwrong", code: generateUserSigninCode() }),
      }),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("invalid username or code");
  });

  it("rejects seed-phrase-shaped input with an explicit 400, never silently", async () => {
    const res = await codeLogin(
      new NextRequest("http://localhost/api/auth/code/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.9.9.4",
        },
        body: JSON.stringify({
          username: "flowseed",
          code: Array.from({ length: 12 }, () => "abandon").join(" "),
        }),
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/recovery phrase/i);
    expect(body.error).toMatch(/never enter your recovery phrase/i);
  });

  it("locks a presented code value after 5 failed attempts (429)", async () => {
    const owner = "0x00000000000000000000000000000000000000c3";
    const { code } = await mintUserSigninCode("flowlock", owner, {}, getKvStore());
    const wrong = generateUserSigninCode();
    expect(wrong).not.toBe(code);
    for (let i = 0; i < 5; i++) {
      const res = await codeLogin(
        new NextRequest("http://localhost/api/auth/code/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "10.9.9.5",
          },
          body: JSON.stringify({ username: "flowlock", code: wrong }),
        }),
      );
      expect(res.status).toBe(401);
    }
    const locked = await codeLogin(
      new NextRequest("http://localhost/api/auth/code/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.9.9.5",
        },
        body: JSON.stringify({ username: "flowlock", code: wrong }),
      }),
    );
    expect(locked.status).toBe(429);
    const lockedBody = (await locked.json()) as { error: string };
    expect(lockedBody.error).toMatch(/too many failed attempts/i);
    // The real code still works — the lockout is per presented value.
    const ok = await codeLogin(
      new NextRequest("http://localhost/api/auth/code/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.9.9.5",
        },
        body: JSON.stringify({ username: "flowlock", code }),
      }),
    );
    expect(ok.status).toBe(200);
  });
});

describe("rotation and revocation kill code tokens", () => {
  it("rotation kills tokens minted from the old code", async () => {
    const owner = "0x00000000000000000000000000000000000000c4";
    const store = getKvStore();
    const first = await mintUserSigninCode("flowrotate", owner, {}, store);
    const token1 = codeToken("flowrotate", owner, first.record.version, 0);
    expect((await verifySessionToken(token1, NOW, store, { allowCode: true })).ok).toBe(true);

    const second = await mintUserSigninCode("flowrotate", owner, {}, store);
    expect(second.rotated).toBe(true);
    expect(second.record.version).toBe(2);
    const dead = await verifySessionToken(token1, NOW, store, { allowCode: true });
    expect(dead.ok).toBe(false);
    if (!dead.ok) expect(dead.error).toMatch(/revoked/);

    const token2 = codeToken("flowrotate", owner, second.record.version, 0);
    expect((await verifySessionToken(token2, NOW, store, { allowCode: true })).ok).toBe(true);
  });

  it("revocation kills all tokens minted from the code", async () => {
    const owner = "0x00000000000000000000000000000000000000c5";
    const store = getKvStore();
    await mintUserSigninCode("flowrevoke", owner, {}, store);
    const token = codeToken("flowrevoke", owner, 1, 0);
    expect((await verifySessionToken(token, NOW, store, { allowCode: true })).ok).toBe(true);
    expect(await revokeUserSigninCode("flowrevoke", store)).toBe(true);
    const dead = await verifySessionToken(token, NOW, store, { allowCode: true });
    expect(dead.ok).toBe(false);
    if (!dead.ok) expect(dead.error).toMatch(/revoked/);
  });
});

/** Town Hall deps with the REAL auth port (not the stub) so a real code
 *  token flows through the real requireSession choke point. */
const TOWN_OWNERS: Record<string, string> = {
  alice: "0x000000000000000000000000000000000000a11c",
  bob: "0x00000000000000000000000000000000000000b0",
};

function townDeps(): TownhallDeps {
  const mirror: MirrorPort = {
    verifyDustFee: async () => ({ ok: true, reason: "ok", receivedTinybars: 1000 }),
    feeInfo: () => ({ dustFeeTinybars: 1000, treasury: "0.0.999" }),
    resolveAccountId: async (address: string) => {
      if (/^0\.0\.\d+$/.test(address)) return address;
      const m = /^0x0*([0-9a-f]+)$/i.exec(address);
      if (!m) return null;
      const num = parseInt(m[1].slice(-6), 16) % 1000000;
      return `0.0.${num}`;
    },
  };
  const registry: RegistryPort = {
    isRegistered: async (u) => u.trim().toLowerCase() in TOWN_OWNERS,
    resolveOwner: async (u) => TOWN_OWNERS[u.trim().toLowerCase()] ?? null,
    resolvePage: async (u) => {
      const owner = TOWN_OWNERS[u.trim().toLowerCase()] ?? null;
      return owner ? { owner, ownerType: 0 as const } : null;
    },
  };
  const sales: SalesPort = {
    hasCompletedPurchase: async () => false,
  };
  const auth = testAuthPort({
    chainId: () => CHAIN_ID,
    nowMs: () => NOW,
    origin: () => ORIGIN,
  });
  return { hcs: new MemoryHcsClient(), mirror, registry, auth, sales };
}

let feeCounter = 0;
function fee() {
  feeCounter += 1;
  return { hcsTxId: `0.0.123@1694000000.${String(feeCounter).padStart(9, "0")}` };
}

describe("Town Hall free path (dual-path, Dec 9 2026 — supersedes Option B)", () => {
  it("a code session posts free to the forum: 201, offchain, no HCS claim", async () => {
    const token = await loginAsCode("alice", TOWN_OWNERS.alice);
    const r = await createPost(townDeps(), {
      author: "alice",
      auth: token,
      body: "hello from a code",
      board: "general",
      ...fee(),
    });
    expect(r.status).toBe(201);
    const body = r.json as { verified?: boolean; offchain?: boolean; seq?: number };
    // Even with an hcsTxId attached, a code session takes the free path:
    // the tx id is ignored, nothing is verified on-chain.
    expect(body.verified).toBe(false);
    expect(body.offchain).toBe(true);
    expect(body.seq ?? 0).toBeLessThan(0);
  });

  it("a code session chats free: 201, offchain", async () => {
    const token = await loginAsCode("alice", TOWN_OWNERS.alice);
    const r = await postChat(townDeps(), "general", {
      author: "alice",
      auth: token,
      body: "hello from a code",
      ...fee(),
    });
    expect(r.status).toBe(201);
    const body = r.json as { verified?: boolean; offchain?: boolean; seq?: number };
    expect(body.offchain).toBe(true);
    expect(body.seq ?? 0).toBeLessThan(0);
  });

  it("a wallet session still posts (control)", async () => {
    const token = walletToken(TOWN_OWNERS.alice);
    const r = await postChat(townDeps(), "general", {
      author: "alice",
      auth: token,
      body: "hello from a wallet",
      ...fee(),
    });
    expect(r.status).toBe(201);
  });
});

describe("code tokens cannot drive wallet-only writes", () => {
  it("cannot update page content: the signed-update route needs the owner's signature", async () => {
    const token = await loginAsCode("flowcontent", "0x00000000000000000000000000000000000000c6");
    // A code token in the header, but no owner signature anywhere: the
    // route rejects before any on-chain lookup (bad message, no signature).
    const res = await signedUpdatePost(
      new NextRequest("http://localhost/api/pages/flowcontent/signed-update", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vs-session": token,
          "x-forwarded-for": "10.9.9.6",
        },
        body: JSON.stringify({ cid: "QmTest", baseCid: "QmBase", nonce: 1 }),
      }),
      { params: Promise.resolve({ username: "flowcontent" }) },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/signed message|signature/i);
  });

  it("cannot mint capability tokens: /api/agents/token/issue 401s a code token", async () => {
    const token = await loginAsCode("flowmint", "0x00000000000000000000000000000000000000c7");
    const res = await tokenIssue(
      new NextRequest("http://localhost/api/agents/token/issue", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vs-session": token,
          "x-forwarded-for": "10.9.9.7",
        },
        body: JSON.stringify({ username: "flowmint", scopes: ["page:read"] }),
      }),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/code sessions are not accepted/);
  });

  it("cannot pin (publish-adjacent spend): /api/pin 401s a code token", async () => {
    const token = await loginAsCode("flowpin", "0x00000000000000000000000000000000000000c8");
    const res = await pinPost(
      new NextRequest("http://localhost/api/pin", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vs-session": token,
          "x-forwarded-for": "10.9.9.8",
        },
        body: JSON.stringify({ json: { name: "x" } }),
      }),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/code sessions are not accepted/);
  });
});

describe("per-code daily write cap (route-level, /api/dms)", () => {
  it("allows writes up to the cap, then 429s with a wallet pointer", async () => {
    vi.stubEnv("USER_SIGNIN_CODE_DAILY_CAP", "3");
    const owner = "0x00000000000000000000000000000000000000c9";
    const token = await loginAsCode("flowcap", owner);
    const to = "0x00000000000000000000000000000000000000b0";
    for (let i = 0; i < 3; i++) {
      const res = await dmsPost(
        new NextRequest("http://localhost/api/dms", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vs-session": token,
            "x-forwarded-for": "10.9.9.9",
          },
          body: JSON.stringify({ to, message: `hello ${i}` }),
        }),
      );
      expect(res.status).toBe(200);
    }
    const over = await dmsPost(
      new NextRequest("http://localhost/api/dms", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vs-session": token,
          "x-forwarded-for": "10.9.9.9",
        },
        body: JSON.stringify({ to, message: "one too many" }),
      }),
    );
    expect(over.status).toBe(429);
    const body = (await over.json()) as { error: string };
    expect(body.error).toMatch(/daily write limit for this sign-in code/i);
    expect(body.error).toMatch(/wallet/i);
  });
});

describe("code + wallet sessions coexist (different tokens, different counters)", () => {
  it("killing one never kills the other", async () => {
    const owner = "0x00000000000000000000000000000000000000ca";
    const store = getKvStore();
    await mintUserSigninCode("flowboth", owner, {}, store);
    const w = walletToken(owner);
    const c = codeToken("flowboth", owner, 1, await getCodeSessionVersion("flowboth", store));
    const port = testAuthPort({
      chainId: () => CHAIN_ID,
      nowMs: () => NOW,
      origin: () => ORIGIN,
    });
    expect((await port.verifySession(w)).ok).toBe(true);
    expect((await port.verifySession(c, { allowCode: true })).ok).toBe(true);

    // Sign out of the CODE session: the code token dies, the wallet token lives.
    await bumpCodeSessionVersion("flowboth", store);
    expect((await port.verifySession(c, { allowCode: true })).ok).toBe(false);
    expect((await port.verifySession(w)).ok).toBe(true);

    // Sign back in with the code: a fresh code token works…
    const c2 = codeToken(
      "flowboth",
      owner,
      1,
      await getCodeSessionVersion("flowboth", store),
    );
    expect((await port.verifySession(c2, { allowCode: true })).ok).toBe(true);
    // …and signing out of the WALLET session kills only the wallet token.
    await bumpSessionVersion(owner, store);
    expect((await port.verifySession(w)).ok).toBe(false);
    expect((await port.verifySession(c2, { allowCode: true })).ok).toBe(true);
  });
});
