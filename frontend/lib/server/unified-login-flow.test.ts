/**
 * Unified-login flow tests — the Variant B login end to end through the
 * real route handlers and the real auth port. No network: the Registry +
 * mirror are mocked (importOriginal, only the default ports replaced) so
 * no chain is touched: the page "flowissue" is owned by ISSUE_OWNER
 * on-chain; every other name is unregistered; every 0x address resolves
 * to the same fake account id on both sides of the ownership comparison.
 *
 * Covered here:
 * - signup: handle-only account, code + 8 recovery codes + token once;
 *   reserved handle 409; duplicate handle 409; bad handle 400.
 * - login: the new code exchanges for a code token carrying iat0/acctVer.
 * - recover: a recovery code forces rotation (old code dies, fresh
 *   recovery set, no token) and is single-use.
 * - refresh: slides 30d, keeps iat0; past the 90-day cap → 403.
 * - signout-everywhere: kills the token on all devices.
 * - attach-wallet: binds a wallet to a handle-only account; pre-bind
 *   tokens die, the code still works after.
 * - rotate/revoke with a recovery code.
 * - passkey routes: options/verify/list/logout shapes (no real
 *   authenticator — garbage verify fails gracefully).
 * - account: metadata + passkey count + recovery remaining.
 * - own intro reply: session handle must equal the path handle; one/hour.
 * - E2E: signup → login → write (own intro reply) with a test identity.
 * - no route in the new login surface logs request bodies.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ISSUE_OWNER = "0x0000000000000000000000000000000000001555";

vi.mock("./townhall/registry-check", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./townhall/registry-check")>();
  return {
    ...actual,
    defaultRegistryPort: () => ({
      isRegistered: async (u: string) => u === "flowissue",
      resolveOwner: async (u: string) => (u === "flowissue" ? ISSUE_OWNER : null),
      resolvePage: async (u: string) =>
        u === "flowissue" ? { owner: ISSUE_OWNER, ownerType: 0 as const } : null,
    }),
  };
});
vi.mock("./townhall/mirror", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./townhall/mirror")>();
  return {
    ...actual,
    defaultMirrorPort: () => ({
      verifyDustFee: async () => ({ ok: true }),
      feeInfo: () => ({ dustFeeTinybars: 100, treasury: null }),
      resolveAccountId: async (a: string) =>
        a.toLowerCase() === ISSUE_OWNER.toLowerCase() ? "0.0.777" : "0.0.888",
    }),
  };
});

import { NextRequest } from "next/server";
import { getKvStore } from "./store";
import { issueSessionToken, verifySessionToken } from "./townhall/auth";
import { clearUserSigninCodes, accountIdentityAddress, CODE_SESSION_TTL_MS } from "./user-signin-codes";
import { postAgentIntro } from "./agent-intros";
import { POST as signupPost } from "../../app/api/auth/code/signup/route";
import { POST as codeLogin } from "../../app/api/auth/code/login/route";
import { POST as recoverPost } from "../../app/api/auth/code/recover/route";
import { POST as refreshPost } from "../../app/api/auth/code/refresh/route";
import { POST as signoutEverywherePost } from "../../app/api/auth/code/signout-everywhere/route";
import { POST as attachWalletPost } from "../../app/api/auth/code/attach-wallet/route";
import { GET as accountGet } from "../../app/api/auth/code/account/route";
import { POST as rotatePost } from "../../app/api/auth/code/rotate/route";
import { POST as revokePost } from "../../app/api/auth/code/revoke/route";
import { POST as passkeyRegisterOptions } from "../../app/api/auth/passkeys/register/options/route";
import { POST as passkeyRegisterVerify } from "../../app/api/auth/passkeys/register/verify/route";
import { POST as passkeyAuthOptions } from "../../app/api/auth/passkeys/authenticate/options/route";
import { GET as passkeyList } from "../../app/api/auth/passkeys/list/route";
import { POST as passkeyLogout } from "../../app/api/auth/passkeys/logout/route";
import { POST as ownReplyPost } from "../../app/api/intros/[handle]/replies/route";

const CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const CHAIN_ID = 295;

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.11.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function postReq(url: string, body: unknown, token?: string, ip?: string): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": ip ?? nextIp(),
  };
  if (token) headers["x-vs-session"] = token;
  return new NextRequest(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function getReq(url: string, token?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (token) headers["x-vs-session"] = token;
  return new NextRequest(url, { headers });
}

function walletToken(address: string): string {
  return issueSessionToken(
    {
      address: address.toLowerCase(),
      chainId: CHAIN_ID,
      nonce: "ff".repeat(16),
      expiresAtMs: Date.now() + 3600_000,
    },
    Date.now(),
    0,
  );
}

type SignupBody = {
  ok: boolean;
  code: string;
  recoveryCodes: string[];
  username: string;
  token: string;
  session: { address: string; username: string; authMethod: string; expiresAtMs: number };
  warning?: string;
};

async function signup(username: string): Promise<SignupBody> {
  const res = await signupPost(
    postReq("http://localhost/api/auth/code/signup", { username }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as SignupBody;
  expect(body.ok).toBe(true);
  return body;
}

async function login(username: string, code: string): Promise<string> {
  const res = await codeLogin(
    postReq("http://localhost/api/auth/code/login", { username, code }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; token: string };
  expect(body.ok).toBe(true);
  return body.token;
}

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "unified-login-flow-test-secret");
  await clearUserSigninCodes();
  // NOTE: ipCounter is deliberately NOT reset here — the intro rate
  // limit is 1/IP/24h, so every postReq in the file needs a fresh IP.
});

describe("POST /api/auth/code/signup", () => {
  it("creates a handle-only account: code + 8 recovery codes + token, once", async () => {
    const body = await signup("newhandle");
    expect(body.code).toMatch(CODE_RE);
    expect(body.recoveryCodes).toHaveLength(8);
    for (const c of body.recoveryCodes) expect(c).toMatch(CODE_RE);
    expect(body.recoveryCodes).not.toContain(body.code);
    expect(typeof body.token).toBe("string");
    expect(body.session.username).toBe("newhandle");
    expect(body.session.authMethod).toBe("code");
    expect(body.warning).toMatch(/locked out/);
    // The token verifies as a code session carrying iat0.
    const verified = await verifySessionToken(body.token, Date.now(), getKvStore(), {
      allowCode: true,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.session.authMethod).toBe("code");
      expect(typeof verified.session.iat0).toBe("number");
    }
  });

  it("409s a reserved handle and a duplicate handle; 400s a bad handle", async () => {
    const reserved = await signupPost(
      postReq("http://localhost/api/auth/code/signup", { username: "danny" }),
    );
    expect(reserved.status).toBe(409);
    await signup("duphandle");
    const dup = await signupPost(
      postReq("http://localhost/api/auth/code/signup", { username: "duphandle" }),
    );
    expect(dup.status).toBe(409);
    const bad = await signupPost(
      postReq("http://localhost/api/auth/code/signup", { username: "NO!" }),
    );
    expect(bad.status).toBe(400);
  });
});

describe("code login + recover + refresh + signout-everywhere", () => {
  it("login exchanges the code; recover forces rotation with no token", async () => {
    const { code, recoveryCodes } = await signup("recoverme");
    const token = await login("recoverme", code);
    expect(token).toBeTruthy();

    const res = await recoverPost(
      postReq("http://localhost/api/auth/code/recover", {
        username: "recoverme",
        recoveryCode: recoveryCodes[0],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      code: string;
      recoveryCodes: string[];
      token?: string;
    };
    expect(body.ok).toBe(true);
    expect(body.code).toMatch(CODE_RE);
    expect(body.code).not.toBe(code);
    expect(body.recoveryCodes).toHaveLength(8);
    expect(body.token).toBeUndefined();
    // The old code is dead; the spent recovery code is dead; the new code works.
    const oldLogin = await codeLogin(
      postReq("http://localhost/api/auth/code/login", { username: "recoverme", code }),
    );
    expect(oldLogin.status).toBe(401);
    const spent = await recoverPost(
      postReq("http://localhost/api/auth/code/recover", {
        username: "recoverme",
        recoveryCode: recoveryCodes[0],
      }),
    );
    expect(spent.status).toBe(401);
    const newToken = await login("recoverme", body.code);
    expect(newToken).toBeTruthy();
    // The pre-recovery token died with the rotation.
    const dead = await verifySessionToken(token, Date.now(), getKvStore(), { allowCode: true });
    expect(dead.ok).toBe(false);
  });

  it("refresh slides 30d and keeps iat0; past the 90-day cap it 401s", async () => {
    const { code } = await signup("refreshme");
    const token = await login("refreshme", code);
    const res = await refreshPost(
      postReq("http://localhost/api/auth/code/refresh", {}, token),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      token: string;
      session: { expiresAtMs: number };
    };
    expect(body.ok).toBe(true);
    const verified = await verifySessionToken(body.token, Date.now(), getKvStore(), {
      allowCode: true,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      // Same first-issue epoch as the original login, not a fresh window.
      const orig = await verifySessionToken(token, Date.now(), getKvStore(), { allowCode: true });
      expect(verified.session.iat0).toBe(
        orig.ok ? orig.session.iat0 : undefined,
      );
      expect(body.session.expiresAtMs).toBeLessThanOrEqual(Date.now() + CODE_SESSION_TTL_MS + 1000);
    }
    // A token minted with iat0 91 days ago is past the cap. The cap is
    // enforced at verification (the auth port rejects the token), so the
    // refresh route answers 401 — sign in again with the code. The
    // address must be the handle's real identity address, or
    // verification fails on the address before it ever reaches the cap.
    const stale = issueSessionToken(
      {
        address: accountIdentityAddress("refreshme", null),
        chainId: CHAIN_ID,
        nonce: "aa".repeat(16),
        expiresAtMs: Date.now() + CODE_SESSION_TTL_MS,
      },
      Date.now(),
      0,
      {
        authMethod: "code",
        username: "refreshme",
        codeVer: 1,
        acctVer: 0,
        iat0: Date.now() - 91 * 24 * 3_600_000,
      },
    );
    const staleRes = await refreshPost(
      postReq("http://localhost/api/auth/code/refresh", {}, stale),
    );
    expect(staleRes.status).toBe(401);
  });

  it("signout-everywhere kills the token on all devices", async () => {
    const { code } = await signup("signoutme");
    const token = await login("signoutme", code);
    const res = await signoutEverywherePost(
      postReq("http://localhost/api/auth/code/signout-everywhere", {}, token),
    );
    expect(res.status).toBe(200);
    const dead = await verifySessionToken(token, Date.now(), getKvStore(), { allowCode: true });
    expect(dead.ok).toBe(false);
  });
});

describe("attach-wallet, rotate/revoke with recovery, account, passkeys", () => {
  it("attach-wallet binds a wallet; pre-bind tokens die, the code still works", async () => {
    const { code } = await signup("attachme");
    const token = await login("attachme", code);
    const wallet = "0x00000000000000000000000000000000000000b2";
    const res = await attachWalletPost(
      postReq(
        "http://localhost/api/auth/code/attach-wallet",
        { walletToken: walletToken(wallet) },
        token,
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; signInAgain: boolean; ownerAddress: string };
    expect(body.ok).toBe(true);
    expect(body.signInAgain).toBe(true);
    expect(body.ownerAddress).toBe(wallet);
    // The pre-bind token died (the identity address changed).
    const dead = await verifySessionToken(token, Date.now(), getKvStore(), { allowCode: true });
    expect(dead.ok).toBe(false);
    // The same code signs in again, now addressed to the wallet.
    const fresh = await login("attachme", code);
    const verified = await verifySessionToken(fresh, Date.now(), getKvStore(), { allowCode: true });
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.session.address).toBe(wallet);
  });

  it("rotate with a recovery code mints a new code + fresh set; revoke kills the code", async () => {
    const { code, recoveryCodes } = await signup("rotateme");
    const res = await rotatePost(
      postReq("http://localhost/api/auth/code/rotate", {
        username: "rotateme",
        recoveryCode: recoveryCodes[0],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; code: string; recoveryCodes: string[] };
    expect(body.code).not.toBe(code);
    expect(body.recoveryCodes).toHaveLength(8);
    const oldLogin = await codeLogin(
      postReq("http://localhost/api/auth/code/login", { username: "rotateme", code }),
    );
    expect(oldLogin.status).toBe(401);
    await login("rotateme", body.code);

    const revokeRes = await revokePost(
      postReq("http://localhost/api/auth/code/revoke", {
        username: "rotateme",
        recoveryCode: body.recoveryCodes[0],
      }),
    );
    expect(revokeRes.status).toBe(200);
    const revoked = (await revokeRes.json()) as { ok: boolean; revoked: boolean; warning?: string };
    expect(revoked.ok).toBe(true);
    expect(revoked.revoked).toBe(true);
    expect(revoked.warning).toMatch(/locked out/);
    const deadLogin = await codeLogin(
      postReq("http://localhost/api/auth/code/login", { username: "rotateme", code: body.code }),
    );
    expect(deadLogin.status).toBe(401);
  });

  it("account returns metadata; passkey routes answer without a real authenticator", async () => {
    const { code } = await signup("acctme");
    const token = await login("acctme", code);
    const acct = await accountGet(getReq("http://localhost/api/auth/code/account", token));
    expect(acct.status).toBe(200);
    const acctBody = (await acct.json()) as {
      ok: boolean;
      kind: string;
      passkeyCount: number;
      recoveryCodesRemaining: number;
    };
    expect(acctBody.kind).toBe("handle");
    expect(acctBody.passkeyCount).toBe(0);
    expect(acctBody.recoveryCodesRemaining).toBe(8);

    const opts = await passkeyRegisterOptions(
      postReq("http://localhost/api/auth/passkeys/register/options", {}, token),
    );
    expect(opts.status).toBe(200);
    const optsBody = (await opts.json()) as { ok: boolean; options: { challenge: string } };
    expect(optsBody.ok).toBe(true);
    expect(typeof optsBody.options.challenge).toBe("string");

    const garbage = {
      id: "AAAA",
      rawId: "AAAA",
      response: { attestationObject: "AAAA", clientDataJSON: "AAAA" },
      type: "public-key",
      clientExtensionResults: {},
    };
    const verifyRes = await passkeyRegisterVerify(
      postReq("http://localhost/api/auth/passkeys/register/verify", { response: garbage }, token),
    );
    expect(verifyRes.status).toBe(400);

    const authOpts = await passkeyAuthOptions(
      postReq("http://localhost/api/auth/passkeys/authenticate/options", { username: "acctme" }),
    );
    expect(authOpts.status).toBe(400);

    const list = await passkeyList(getReq("http://localhost/api/auth/passkeys/list", token));
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { passkeys: unknown[] };
    expect(listBody.passkeys).toEqual([]);

    const logout = await passkeyLogout(
      postReq("http://localhost/api/auth/passkeys/logout", {}, token),
    );
    expect(logout.status).toBe(200);
  });
});

describe("own intro reply", () => {
  it("the owner replies in their own thread; another handle gets 403; one per hour", async () => {
    const { code } = await signup("replyer");
    const token = await login("replyer", code);
    const posted = await postAgentIntro(
      { handle: "replyer", text: "I build things on Hedera.", clientIp: nextIp() },
      getKvStore(),
    );
    expect(posted.ok).toBe(true);

    const params = { params: Promise.resolve({ handle: "replyer" }) };
    const res = await ownReplyPost(
      postReq("http://localhost/api/intros/replyer/replies", { text: "Thanks for the welcome!" }, token),
      params,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; handle: string; reply: { author: string } };
    expect(body.ok).toBe(true);
    expect(body.handle).toBe("replyer");
    expect(body.reply.author).toBe("agent");

    // One reply per hour.
    const second = await ownReplyPost(
      postReq("http://localhost/api/intros/replyer/replies", { text: "Again!" }, token),
      params,
    );
    expect(second.status).toBe(400);

    // Another account's token cannot reply in this thread.
    const other = await signup("otherone");
    const otherToken = await login("otherone", other.code);
    const foreign = await ownReplyPost(
      postReq("http://localhost/api/intros/replyer/replies", { text: "Hi!" }, otherToken),
      params,
    );
    expect(foreign.status).toBe(403);
  });
});

describe("E2E — signup → login → write with a test identity", () => {
  it("a brand-new handle signs up, signs in, and writes in its own intro thread", async () => {
    const { code } = await signup("e2ehandle");
    const token = await login("e2ehandle", code);
    const posted = await postAgentIntro(
      { handle: "e2ehandle", text: "Hello from a test identity.", clientIp: nextIp() },
      getKvStore(),
    );
    expect(posted.ok).toBe(true);
    const res = await ownReplyPost(
      postReq(
        "http://localhost/api/intros/e2ehandle/replies",
        { text: "First reply from my own account." },
        token,
      ),
      { params: Promise.resolve({ handle: "e2ehandle" }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; reply: { text: string } };
    expect(body.reply.text).toBe("First reply from my own account.");
  });
});

describe("no route in the new login surface logs request bodies", () => {
  it("none of the new or touched login routes contains a console.* call", () => {
    const roots = [
      "app/api/auth/code",
      "app/api/auth/passkeys",
      "app/api/intros/[handle]/replies",
    ];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.ts") files.push(full);
      }
    };
    for (const root of roots) walk(join(process.cwd(), root));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/console\./);
      // A code, recovery code, or token must never be interpolated into a string.
      expect(src, file).not.toMatch(/console\.log\(`[^`]*\$\{/);
    }
  });
});
