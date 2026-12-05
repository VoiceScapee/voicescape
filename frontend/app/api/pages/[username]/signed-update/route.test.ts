import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getSignedPageUpdate: vi.fn(),
  submitSignedPageUpdate: vi.fn(),
}));

vi.mock("@/lib/server/signed-page-updates", () => ({
  getSignedPageUpdate: mocks.getSignedPageUpdate,
  submitSignedPageUpdate: mocks.submitSignedPageUpdate,
}));

import { GET, POST } from "./route";

function req(url: string, body?: unknown): NextRequest {
  return new NextRequest(
    url,
    body === undefined
      ? undefined
      : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } },
  );
}

const ctx = { params: Promise.resolve({ username: "danny" }) };

describe("GET /api/pages/:username/signed-update", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404 with nextNonce 1 when no signed update exists", async () => {
    mocks.getSignedPageUpdate.mockResolvedValue(null);
    const res = await GET(req("http://localhost/api/pages/danny/signed-update"), ctx);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ found: false, nextNonce: 1 });
  });

  it("returns the stored update with nextNonce", async () => {
    mocks.getSignedPageUpdate.mockResolvedValue({
      username: "danny",
      cid: "bafynewcid123",
      baseCid: "bafyonchaincid1",
      nonce: 3,
      updatedAtMs: 1796440000000,
      expiresAtMs: 1796440900000,
      signerAccountId: "0.0.12345",
      signature: "ab".repeat(64),
      message: "Voicescape wants you to update your page:\n\ndanny",
      source: "signed",
    });
    const res = await GET(req("http://localhost/api/pages/danny/signed-update"), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ found: true, cid: "bafynewcid123", nonce: 3, nextNonce: 4 });
    // Verification fields: a visitor can check the signature
    // themselves against the owner's public key — the mark's point.
    expect(body).toMatchObject({
      signerAccountId: "0.0.12345",
      signature: "ab".repeat(64),
      message: "Voicescape wants you to update your page:\n\ndanny",
      expiresAtMs: 1796440900000,
    });
  });

  it("returns 404 for a bad username", async () => {
    const res = await GET(req("http://localhost/api/pages/Bad%20Name/signed-update"), {
      params: Promise.resolve({ username: "Bad Name" }),
    });
    expect(res.status).toBe(404);
    expect(mocks.getSignedPageUpdate).not.toHaveBeenCalled();
  });
});

describe("POST /api/pages/:username/signed-update", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const body = {
    username: "danny",
    cid: "bafynewcid123",
    baseCid: "bafyonchaincid1",
    nonce: 1,
    issuedAt: "2026-12-05T12:00:00.000Z",
    expiresAt: "2026-12-05T12:15:00.000Z",
    uri: "https://voicescape.vercel.app",
    message: "Voicescape wants you to update your page:\n\ndanny",
    signature: "ab".repeat(64),
  };

  it("returns 201 with the stored record on success", async () => {
    mocks.submitSignedPageUpdate.mockResolvedValue({
      ok: true,
      replayed: false,
      record: {
        username: "danny",
        cid: "bafynewcid123",
        baseCid: "bafyonchaincid1",
        nonce: 1,
        updatedAtMs: 1796440000000,
      },
    });
    const res = await POST(req("http://localhost/api/pages/danny/signed-update", body), ctx);
    expect(res.status).toBe(201);
    const out = await res.json();
    expect(out).toMatchObject({ ok: true, cid: "bafynewcid123", nonce: 1, nextNonce: 2 });
    expect(mocks.submitSignedPageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ username: "danny", cid: "bafynewcid123", nonce: 1 }),
    );
  });

  it("returns 200 on an idempotent replay", async () => {
    mocks.submitSignedPageUpdate.mockResolvedValue({
      ok: true,
      replayed: true,
      record: { username: "danny", cid: "bafynewcid123", baseCid: "bafyonchaincid1", nonce: 1, updatedAtMs: 1 },
    });
    const res = await POST(req("http://localhost/api/pages/danny/signed-update", body), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).replayed).toBe(true);
  });

  it("passes the submit error status and code through", async () => {
    mocks.submitSignedPageUpdate.mockResolvedValue({
      ok: false,
      error: "signature does not match the page owner's wallet",
      code: "bad-signature",
      status: 401,
    });
    const res = await POST(req("http://localhost/api/pages/danny/signed-update", body), ctx);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "signature does not match the page owner's wallet",
      code: "bad-signature",
    });
  });

  it("rejects a body username that does not match the path", async () => {
    const res = await POST(
      req("http://localhost/api/pages/danny/signed-update", { ...body, username: "other" }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(mocks.submitSignedPageUpdate).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body", async () => {
    const bad = new NextRequest("http://localhost/api/pages/danny/signed-update", {
      method: "POST",
      body: "{not json",
      headers: { "content-type": "application/json" },
    });
    const res = await POST(bad, ctx);
    expect(res.status).toBe(400);
    expect(mocks.submitSignedPageUpdate).not.toHaveBeenCalled();
  });
});
