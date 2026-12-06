/**
 * Finalize route tests (approval link) — the signed off-chain path.
 *
 * Same guarantee as the Buddy-chat finalize: a page-update proposal
 * targets an EXISTING page, so finalize returns the signed path
 * (mode: "signed", baseCid + new cid for the message) and NEVER an
 * unsigned updatePage transaction. No-change proposals are rejected.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getPendingActionByPublicId: vi.fn(),
  lookupBlockpage: vi.fn(),
  assembleClaimPage: vi.fn(),
  publishPageJson: vi.fn(),
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/pending-actions", () => ({
  getPendingActionByPublicId: mocks.getPendingActionByPublicId,
}));

vi.mock("@/lib/server/mcp-tools", () => ({
  lookupBlockpage: mocks.lookupBlockpage,
}));

vi.mock("@/lib/server/page-customize", () => ({
  assembleClaimPage: mocks.assembleClaimPage,
}));

vi.mock("@/lib/server/publish.js", () => ({
  publishPageJson: mocks.publishPageJson,
}));

import { POST } from "./route";

const OWNER = "0.0.111";
const ID = "proposal-1";

function action(createdAt = Date.now()) {
  return {
    id: ID,
    kind: "agent-page-update",
    createdAt,
    ownerAccountId: OWNER,
    label: "Agent page update",
    title: "Update @danny",
    summary: "Fresh hero copy",
    costEstimate: "Free",
    pageUpdate: {
      spec: { username: "danny", displayName: "Danny" },
      changeSummary: "Fresh hero copy",
      tokenId: "a".repeat(16),
    },
  };
}

function postReq(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/page-updates/${id}/finalize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/page-updates/[id]/finalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPendingActionByPublicId.mockResolvedValue(action());
    mocks.lookupBlockpage.mockResolvedValue({
      found: true,
      username: "danny",
      owner_account: OWNER,
      ipfs_hash: "QmOld",
    });
    mocks.assembleClaimPage.mockImplementation((spec: unknown) => spec);
    mocks.publishPageJson.mockResolvedValue({ cid: "QmNew" });
  });

  it("finalize for an existing page returns the signed path, not a tx", async () => {
    const res = await POST(postReq(ID, { account_id: OWNER }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.mode).toBe("signed");
    expect(body).toMatchObject({
      username: "danny",
      owner_account_id: OWNER,
      signerAccountId: OWNER,
      cid: "QmNew",
      baseCid: "QmOld",
    });
    expect(String(body.costEstimate)).toMatch(/Free/i);
    // No transaction exists on this path — nothing to sign as a tx.
    expect(body).not.toHaveProperty("unsignedTxBytes");
    expect(body).not.toHaveProperty("transactionId");
  });

  it("rejects a no-change proposal: new CID equals the on-chain CID", async () => {
    mocks.publishPageJson.mockResolvedValue({ cid: "QmOld" });
    const res = await POST(postReq(ID, { account_id: OWNER }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.error)).toMatch(/no changes/i);
  });

  it("403s a wallet that doesn't own the proposal", async () => {
    const res = await POST(postReq(ID, { account_id: "0.0.999" }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(403);
  });

  it("400s a malformed account_id", async () => {
    const res = await POST(postReq(ID, { account_id: "not-an-account" }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(400);
  });

  it("404s an unknown proposal", async () => {
    mocks.getPendingActionByPublicId.mockResolvedValue(null);
    const res = await POST(postReq(ID, { account_id: OWNER }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(404);
  });
});
