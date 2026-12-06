/**
 * Route-level tests for /api/auth/code/{issue,rotate,revoke,status}:
 * wallet-session-gated, on-chain ownership proof, raw code returned
 * once, rotation/revocation semantics.
 *
 * The Registry + mirror node are mocked (importOriginal, only the
 * default ports replaced) so no chain or network is touched: the page
 * "flowissue" is owned by ISSUE_OWNER on-chain; every other name is
 * unregistered; every 0x address resolves to the same fake account id
 * on both sides of the ownership comparison.
 *
 * The session token itself is real (issueSessionToken + the real auth
 * port, SESSION_SECRET stubbed) — only the chain reads are fake.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";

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

import { issueSessionToken } from "./townhall/auth";
import { clearUserSigninCodes } from "./user-signin-codes";
import { POST as issuePost } from "../../app/api/auth/code/issue/route";
import { POST as rotatePost } from "../../app/api/auth/code/rotate/route";
import { POST as revokePost } from "../../app/api/auth/code/revoke/route";
import { GET as statusGet } from "../../app/api/auth/code/status/route";
import { NextRequest } from "next/server";
import { POST as codeLogin } from "../../app/api/auth/code/login/route";

function walletToken(address: string): string {
  return issueSessionToken(
    {
      address: address.toLowerCase(),
      chainId: 295,
      nonce: "ee".repeat(16),
      expiresAtMs: Date.now() + 3600_000,
    },
    Date.now(),
  );
}

function req(token: string | null, body: unknown = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("x-vs-session", token);
  return new Request("https://voicescape.vercel.app/api/auth/code/issue", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }) as never;
}

const CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function statusReq(token: string) {
  return new NextRequest("https://voicescape.vercel.app/api/auth/code/status?username=flowissue", {
    headers: { "x-vs-session": token },
  }) as never;
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "issue-route-test-secret");
  clearUserSigninCodes();
});

describe("POST /api/auth/code/issue", () => {
  it("issues a code once to the page owner, and issuing again rotates", async () => {
    const token = walletToken(ISSUE_OWNER);
    const first = await issuePost(req(token, { username: "flowissue" }));
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { code: string; username: string; version: number };
    expect(firstBody.code).toMatch(CODE_RE);
    expect(firstBody.username).toBe("flowissue");
    expect(firstBody.version).toBe(1);

    const second = await issuePost(req(token, { username: "flowissue" }));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { code: string; version: number };
    expect(secondBody.code).toMatch(CODE_RE);
    expect(secondBody.code).not.toBe(firstBody.code);
    expect(secondBody.version).toBe(2);

    // The first code is dead after the re-issue.
    const stale = await codeLogin(
      new Request("https://voicescape.vercel.app/api/auth/code/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.9" },
        body: JSON.stringify({ username: "flowissue", code: firstBody.code }),
      }) as never,
    );
    expect(stale.status).toBe(401);

    // The second code works.
    const fresh = await codeLogin(
      new Request("https://voicescape.vercel.app/api/auth/code/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.9" },
        body: JSON.stringify({ username: "flowissue", code: secondBody.code }),
      }) as never,
    );
    expect(fresh.status).toBe(200);
  });

  it("rejects a wallet that does not own the page", async () => {
    const stranger = walletToken("0x0000000000000000000000000000000000009999");
    const r = await issuePost(req(stranger, { username: "flowissue" }));
    expect(r.status).toBe(403);
  });

  it("rejects an unregistered username", async () => {
    const r = await issuePost(req(walletToken(ISSUE_OWNER), { username: "nobodyhere" }));
    expect(r.status).toBe(404);
  });

  it("rejects an unsigned request", async () => {
    const r = await issuePost(req(null, { username: "flowissue" }));
    expect(r.status).toBe(401);
  });

  it("rejects a code session — a derived credential can never mint one", async () => {
    const token = walletToken(ISSUE_OWNER);
    const issued = await issuePost(req(token, { username: "flowissue" }));
    const { code } = (await issued.json()) as { code: string };
    const logged = await codeLogin(
      new Request("https://voicescape.vercel.app/api/auth/code/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.10" },
        body: JSON.stringify({ username: "flowissue", code }),
      }) as never,
    );
    expect(logged.status).toBe(200);
    const codeToken = ((await logged.json()) as { token: string }).token;
    const r = await issuePost(req(codeToken, { username: "flowissue" }));
    expect(r.status).toBe(403);
  });
});

describe("POST /api/auth/code/rotate + revoke + GET status", () => {
  it("rotate mints a new code and kills the old one; revoke kills everything", async () => {
    const token = walletToken(ISSUE_OWNER);
    const issued = await issuePost(req(token, { username: "flowissue" }));
    const { code: oldCode } = (await issued.json()) as { code: string };

    const rotated = await rotatePost(req(token, { username: "flowissue" }));
    expect(rotated.status).toBe(200);
    const { code: newCode, version } = (await rotated.json()) as { code: string; version: number };
    expect(version).toBe(2);
    expect(newCode).not.toBe(oldCode);

    const oldLogin = await codeLogin(
      new Request("https://voicescape.vercel.app/api/auth/code/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.11" },
        body: JSON.stringify({ username: "flowissue", code: oldCode }),
      }) as never,
    );
    expect(oldLogin.status).toBe(401);

    const statusBefore = await statusGet(statusReq(token));
    expect(statusBefore.status).toBe(200);
    const statusBeforeBody = (await statusBefore.json()) as { hasCode: boolean; version: number };
    expect(statusBeforeBody.hasCode).toBe(true);
    expect(statusBeforeBody.version).toBe(2);

    const revoked = await revokePost(req(token, { username: "flowissue" }));
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { revoked: boolean }).revoked).toBe(true);

    const newLogin = await codeLogin(
      new Request("https://voicescape.vercel.app/api/auth/code/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.11" },
        body: JSON.stringify({ username: "flowissue", code: newCode }),
      }) as never,
    );
    expect(newLogin.status).toBe(401);

    const statusAfter = await statusGet(statusReq(token));
    expect(((await statusAfter.json()) as { hasCode: boolean }).hasCode).toBe(false);
  });

  it("status reports no code before one is issued", async () => {
    const token = walletToken(ISSUE_OWNER);
    const r = await statusGet(statusReq(token));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { hasCode: boolean }).hasCode).toBe(false);
  });
});
