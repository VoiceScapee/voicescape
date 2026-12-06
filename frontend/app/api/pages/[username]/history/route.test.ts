/**
 * GET /api/pages/:username/history route tests.
 *
 * The service (getPageHistory) is exercised with an injected memory
 * store and a stubbed chain builder — no mirror network. The GET
 * handler is exercised for its guardrails (bad username, unknown
 * version). Covers: newest-first list + receipts, single-version
 * lookup by nonce and by tx id, pagination, the 50-version cap,
 * fail-open to signed-only history when the chain cannot be built,
 * and the signed-past-missing note.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createMemoryKvStore } from "@/lib/server/store";
import {
  appendSignedHistoryVersion,
  parseSignedHistory,
} from "@/lib/server/page-history";
import { writeCachedChain } from "@/lib/server/page-history-chain";
import { GET } from "./route";
import { getPageHistory } from "@/lib/server/page-history-service";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function signedInput(nonce: number) {
  // Times increase with the nonce (a later version is a later time) —
  // the merge sorts by time, so an inverted fixture would sort wrong.
  const atMs = NOW - (50 - nonce) * 1000;
  return {
    kind: "signed" as const,
    nonce,
    cid: `QmSigned${nonce}`,
    baseCid: `QmBase${nonce}`,
    signerAccountId: "0.0.10424063",
    receivedAtMs: atMs,
    issuedAt: new Date(atMs).toISOString(),
    message: `vs-update:user-10424063:${nonce}:QmSigned${nonce}`,
    signature: "ab".repeat(32),
    summary: `Update ${nonce}`,
  };
}

function chainVersions() {
  return [
    {
      kind: "on-chain" as const,
      txId: "0.0.10424063-1789155251-346772104",
      txHash: "0x" + "cd".repeat(32),
      cid: "QmChain1",
      prevCid: null,
      signerAccountId: "0.0.10424063",
      consensusAtMs: Date.parse("2026-09-11T12:00:00.000Z"),
      summary: "Original page",
      isOriginal: true,
    },
  ];
}

function paramsFor(username: string) {
  return { params: Promise.resolve({ username }) };
}

function getReq(username: string, query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/pages/${username}/history${query}`, {
    method: "GET",
  });
}

describe("getPageHistory — list", () => {
  it("merges signed + on-chain newest first, with receipt links on the on-chain row", async () => {
    const store = createMemoryKvStore();
    await appendSignedHistoryVersion(store, "danny", signedInput(2));
    await appendSignedHistoryVersion(store, "danny", signedInput(1));
    await writeCachedChain(store, "danny", chainVersions(), true);
    const res = await getPageHistory(
      "danny",
      {},
      { store, registryAddress: "0.0.10854058", nowMs: () => NOW },
    );
    expect(res.kind).toBe("list");
    if (res.kind !== "list") return;
    expect(res.list.total).toBe(3);
    expect(res.list.chainAvailable).toBe(true);
    expect(res.list.signedPastMissing).toBe(true);
    expect(res.list.versions.map((v) => (v.kind === "signed" ? `s${v.nonce}` : "chain"))).toEqual([
      "s2",
      "s1",
      "chain",
    ]);
    const chain = res.list.versions[2];
    expect(chain.kind).toBe("on-chain");
    if (chain.kind !== "on-chain") return;
    expect(chain.receipt?.hashscanUrl).toBe(
      "https://hashscan.io/mainnet/transaction/0.0.10424063-1789155251-346772104",
    );
    expect(chain.receipt?.mirrorUrl).toContain("mainnet.mirrornode.hedera.com");
    expect(res.list.versions[0].receipt).toBeNull();
  });

  it("pages 20 at a time", async () => {
    const store = createMemoryKvStore();
    for (let n = 1; n <= 25; n++) {
      await appendSignedHistoryVersion(store, "danny", signedInput(n));
    }
    const first = await getPageHistory(
      "danny",
      {},
      { store, registryAddress: null, nowMs: () => NOW },
    );
    expect(first.kind).toBe("list");
    if (first.kind !== "list") return;
    expect(first.list.total).toBe(25);
    expect(first.list.versions).toHaveLength(20);
    expect(first.list.nextCursor).toBe("20");
    const second = await getPageHistory(
      "danny",
      { cursor: first.list.nextCursor },
      { store, registryAddress: null, nowMs: () => NOW },
    );
    expect(second.kind).toBe("list");
    if (second.kind !== "list") return;
    expect(second.list.versions).toHaveLength(5);
    expect(second.list.nextCursor).toBeNull();
  });

  it("caps the stored signed list at 50 — the 51st drops the oldest", async () => {
    const store = createMemoryKvStore();
    for (let n = 1; n <= 51; n++) {
      await appendSignedHistoryVersion(store, "danny", signedInput(n));
    }
    const stored = parseSignedHistory(
      await store.get("signed-page-update:history:danny"),
      NOW,
    );
    expect(stored).toHaveLength(50);
    expect(stored.map((v) => (v.kind === "signed" ? v.nonce : -1))).not.toContain(1);
    expect(stored[0].kind).toBe("signed");
    if (stored[0].kind === "signed") expect(stored[0].nonce).toBe(51);
  });

  it("fails open to signed-only history when the chain cannot be built", async () => {
    const store = createMemoryKvStore();
    await appendSignedHistoryVersion(store, "danny", signedInput(1));
    const res = await getPageHistory(
      "danny",
      {},
      {
        store,
        registryAddress: "0.0.10854058",
        buildChain: async () => {
          throw new Error("mirror down");
        },
        nowMs: () => NOW,
      },
    );
    expect(res.kind).toBe("list");
    if (res.kind !== "list") return;
    expect(res.list.total).toBe(1);
    expect(res.list.chainAvailable).toBe(false);
    expect(res.list.signedPastMissing).toBe(false);
  });

  it("builds and caches the chain on a miss when the builder succeeds", async () => {
    const store = createMemoryKvStore();
    const res = await getPageHistory(
      "danny",
      {},
      {
        store,
        registryAddress: "0.0.10854058",
        buildChain: async () => ({ versions: chainVersions(), complete: true }),
        nowMs: () => NOW,
      },
    );
    expect(res.kind).toBe("list");
    if (res.kind !== "list") return;
    expect(res.list.total).toBe(1);
    expect(res.list.chainAvailable).toBe(true);
    // The complete scan was cached — a second load serves it without
    // calling the builder again.
    let calls = 0;
    const again = await getPageHistory(
      "danny",
      {},
      {
        store,
        registryAddress: "0.0.10854058",
        buildChain: async () => {
          calls += 1;
          return { versions: [], complete: true };
        },
        nowMs: () => NOW,
      },
    );
    expect(calls).toBe(0);
    expect(again.kind).toBe("list");
    if (again.kind !== "list") return;
    expect(again.list.total).toBe(1);
  });
});

describe("getPageHistory — single version (?v=)", () => {
  it("finds a signed version by nonce and an on-chain version by tx id", async () => {
    const store = createMemoryKvStore();
    await appendSignedHistoryVersion(store, "danny", signedInput(3));
    await writeCachedChain(store, "danny", chainVersions(), true);
    const byNonce = await getPageHistory(
      "danny",
      { version: "3" },
      { store, registryAddress: "0.0.10854058", nowMs: () => NOW },
    );
    expect(byNonce.kind).toBe("version");
    if (byNonce.kind !== "version") return;
    expect(byNonce.version.kind).toBe("signed");
    const byTx = await getPageHistory(
      "danny",
      { version: "0.0.10424063-1789155251-346772104" },
      { store, registryAddress: "0.0.10854058", nowMs: () => NOW },
    );
    expect(byTx.kind).toBe("version");
    if (byTx.kind !== "version") return;
    expect(byTx.version.kind).toBe("on-chain");
  });

  it("returns not-found for an unknown nonce, tx id, or garbage", async () => {
    const store = createMemoryKvStore();
    await appendSignedHistoryVersion(store, "danny", signedInput(1));
    for (const v of ["99", "0.0.1-1-1", "hello"]) {
      const res = await getPageHistory(
        "danny",
        { version: v },
        { store, registryAddress: null, nowMs: () => NOW },
      );
      expect(res.kind).toBe("not-found");
    }
  });
});

describe("GET /api/pages/:username/history", () => {
  it("404s on an invalid username", async () => {
    const res = await GET(getReq("BAD!!"), paramsFor("BAD!!"));
    expect(res.status).toBe(404);
  });

  it("404s for an unknown version", async () => {
    // Seed the process-wide store with an empty cached chain so the
    // handler serves the cache and never touches the live mirror.
    const { getKvStore } = await import("@/lib/server/store");
    await writeCachedChain(getKvStore(), "historytest", [], true);
    const res = await GET(getReq("historytest", "?v=99"), paramsFor("historytest"));
    expect(res.status).toBe(404);
  });

  it("serves the seeded list and single version through the handler", async () => {
    const { getKvStore } = await import("@/lib/server/store");
    const store = getKvStore();
    await appendSignedHistoryVersion(store, "historytest", signedInput(1));
    await writeCachedChain(store, "historytest", chainVersions(), true);
    const list = await GET(getReq("historytest"), paramsFor("historytest"));
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(body.ok).toBe(true);
    expect(body.total).toBe(2);
    expect(body.versions[0].kind).toBe("signed");
    expect(body.versions[1].receipt.hashscanUrl).toContain("hashscan.io");
    const one = await GET(getReq("historytest", "?v=1"), paramsFor("historytest"));
    expect(one.status).toBe(200);
    const oneBody = await one.json();
    expect(oneBody.version.kind).toBe("signed");
  });
});
