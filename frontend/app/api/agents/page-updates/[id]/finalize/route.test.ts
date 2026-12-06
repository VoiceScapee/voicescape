/**
 * Finalize route tests — the signed off-chain path.
 *
 * A page-update proposal targets an EXISTING page, so finalize must
 * return the signed path (mode: "signed", baseCid + new cid for the
 * message) and NEVER an unsigned updatePage transaction. No-change
 * proposals are rejected outright.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  agentOwnerFromRequest: vi.fn(),
  getPendingActionById: vi.fn(),
  lookupBlockpage: vi.fn(),
  assembleClaimPage: vi.fn(),
  publishPageJson: vi.fn(),
}));

vi.mock("@/lib/server/rate-limit", () => ({
  ipGate: async () => null,
}));

vi.mock("@/lib/server/agent-session", () => ({
  agentOwnerFromRequest: mocks.agentOwnerFromRequest,
}));

vi.mock("@/lib/server/pending-actions", () => ({
  getPendingActionById: mocks.getPendingActionById,
  buildProposalManifest: () => ({ manifest: true }),
  proposalDigest: () => "digest-abc",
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
      manifest: { manifest: true },
      digest: "digest-abc",
    },
  };
}

function postReq(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/agents/page-updates/${id}/finalize`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vs-session": "sess" },
  });
}

describe("POST /api/agents/page-updates/[id]/finalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.agentOwnerFromRequest.mockResolvedValue(OWNER);
    mocks.getPendingActionById.mockResolvedValue(action());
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
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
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
    // The human's signed tap stays checkable evidence.
    expect(body.proposalDigest).toBe("digest-abc");
    expect(body.proposalManifest).toEqual({ manifest: true });
  });

  it("rejects a no-change proposal: new CID equals the on-chain CID", async () => {
    mocks.publishPageJson.mockResolvedValue({ cid: "QmOld" });
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.error)).toMatch(/no changes/i);
  });

  it("404s an unknown proposal", async () => {
    mocks.getPendingActionById.mockResolvedValue(null);
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
    expect(res.status).toBe(404);
  });

  it("409s when ownership changed since the proposal", async () => {
    mocks.lookupBlockpage.mockResolvedValue({
      found: true,
      username: "danny",
      owner_account: "0.0.999",
      ipfs_hash: "QmOld",
    });
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
    expect(res.status).toBe(409);
  });

  it("410s an expired proposal", async () => {
    mocks.getPendingActionById.mockResolvedValue(action(Date.now() - 25 * 3_600_000));
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
    expect(res.status).toBe(410);
  });

  it("401s without a session", async () => {
    mocks.agentOwnerFromRequest.mockResolvedValue(null);
    const res = await POST(postReq(ID), { params: Promise.resolve({ id: ID }) });
    expect(res.status).toBe(401);
  });
});
