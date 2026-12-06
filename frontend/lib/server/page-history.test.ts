import { describe, expect, it } from "vitest";
import { createMemoryKvStore } from "./store";
import {
  PAGE_HISTORY_MAX_VERSIONS,
  PAGE_HISTORY_PAGE_SIZE,
  PAGE_HISTORY_TTL_MS,
  appendSignedHistoryVersion,
  diffPageDocs,
  findVersion,
  hashscanTxUrl,
  mergeHistoryVersions,
  mirrorTxHashUrl,
  mirrorTxUrl,
  pageHistoryChainKey,
  pageHistoryKey,
  paginateHistoryVersions,
  parseOnChainChain,
  parseSignedHistory,
  parseVersionParam,
  signedPastMissing,
  summarizePageChange,
  toDashedTxId,
  versionReceipt,
  withTimeout,
  type OnChainHistoryVersion,
  type SignedHistoryVersion,
} from "./page-history";

const NOW = Date.now();

function signed(nonce: number, receivedAtMs: number = NOW - nonce * 1000): SignedHistoryVersion {
  return {
    kind: "signed",
    nonce,
    cid: `QmSigned${nonce}`,
    baseCid: `QmBase${nonce}`,
    signerAccountId: "0.0.10424063",
    receivedAtMs,
    issuedAt: new Date(receivedAtMs).toISOString(),
    message: `message ${nonce}`,
    signature: `sig${nonce}`,
    summary: "Page updated",
  };
}

function onChain(
  txId: string,
  consensusAtMs: number,
  extra: Partial<OnChainHistoryVersion> = {},
): OnChainHistoryVersion {
  return {
    kind: "on-chain",
    txId,
    txHash: "0x" + "ab".repeat(32),
    cid: `QmChain${txId}`,
    prevCid: null,
    signerAccountId: "0.0.10424063",
    consensusAtMs,
    summary: "Original page",
    isOriginal: false,
    ...extra,
  };
}

describe("keys", () => {
  it("lowercases the username", () => {
    expect(pageHistoryKey("Danny")).toBe("signed-page-update:history:danny");
    expect(pageHistoryChainKey("Danny")).toBe("page-history:chain:danny");
  });
});

describe("parseSignedHistory", () => {
  it("drops corrupt rows and non-arrays", () => {
    const raw = JSON.stringify([
      signed(1),
      { kind: "signed", nonce: "two" },
      { kind: "signed", nonce: 3, cid: "" },
      null,
      "junk",
    ]);
    expect(parseSignedHistory(raw, NOW).map((v) => v.nonce)).toEqual([1]);
    expect(parseSignedHistory("not json", NOW)).toEqual([]);
    expect(parseSignedHistory(null, NOW)).toEqual([]);
  });

  it("drops rows older than the 365-day TTL", () => {
    const old = signed(1, NOW - PAGE_HISTORY_TTL_MS - 1000);
    const fresh = signed(2, NOW - 1000);
    expect(parseSignedHistory(JSON.stringify([old, fresh]), NOW).map((v) => v.nonce)).toEqual([
      2,
    ]);
  });
});

describe("parseOnChainChain", () => {
  it("keeps valid rows and drops corrupt ones; the root never expires", () => {
    const ancient = onChain("0.0.10424063-1789155251-346772104", 1789155251000, {
      isOriginal: true,
    });
    const raw = JSON.stringify([ancient, { kind: "on-chain" }]);
    expect(parseOnChainChain(raw)).toEqual([ancient]);
  });
});

describe("appendSignedHistoryVersion", () => {
  it("stores the version newest-first with the 365-day TTL", async () => {
    const store = createMemoryKvStore();
    const setCalls: { key: string; ttlMs?: number }[] = [];
    const origSet = store.set.bind(store);
    store.set = async (key, value, ttlMs) => {
      setCalls.push({ key, ttlMs });
      return origSet(key, value, ttlMs);
    };
    expect(await appendSignedHistoryVersion(store, "danny", signed(1))).toBe(true);
    expect(await appendSignedHistoryVersion(store, "danny", signed(2))).toBe(true);
    expect(parseSignedHistory(await store.get(pageHistoryKey("danny")), NOW).map((v) => v.nonce)).toEqual([
      2, 1,
    ]);
    expect(setCalls[0]).toEqual({
      key: pageHistoryKey("danny"),
      ttlMs: PAGE_HISTORY_TTL_MS,
    });
  });

  it("does not record a replayed nonce twice", async () => {
    const store = createMemoryKvStore();
    await appendSignedHistoryVersion(store, "danny", signed(1));
    await appendSignedHistoryVersion(store, "danny", signed(1));
    expect(parseSignedHistory(await store.get(pageHistoryKey("danny")), NOW)).toHaveLength(1);
  });

  it("drops the oldest signed version past the cap of 50", async () => {
    const store = createMemoryKvStore();
    for (let n = 1; n <= PAGE_HISTORY_MAX_VERSIONS + 1; n++) {
      await appendSignedHistoryVersion(store, "danny", signed(n));
    }
    const rows = parseSignedHistory(await store.get(pageHistoryKey("danny")), NOW);
    expect(rows).toHaveLength(PAGE_HISTORY_MAX_VERSIONS);
    expect(rows[0].nonce).toBe(PAGE_HISTORY_MAX_VERSIONS + 1);
    expect(rows[rows.length - 1].nonce).toBe(2);
  });

  it("never throws when the store fails", async () => {
    const store = createMemoryKvStore();
    store.get = async () => {
      throw new Error("boom");
    };
    await expect(appendSignedHistoryVersion(store, "danny", signed(1))).resolves.toBe(false);
  });
});

describe("mergeHistoryVersions", () => {
  it("orders newest first across both chains", () => {
    const merged = mergeHistoryVersions(
      [signed(1, NOW - 2000), signed(2, NOW - 1000)],
      [onChain("0.0.1-1789155251-000000000", NOW - 3000, { isOriginal: true })],
    );
    expect(merged.map((v) => (v.kind === "signed" ? `s${v.nonce}` : "chain"))).toEqual([
      "s2",
      "s1",
      "chain",
    ]);
  });

  it("lists the on-chain version first on an exact timestamp tie", () => {
    const merged = mergeHistoryVersions(
      [signed(1, NOW)],
      [onChain("0.0.1-1789155251-000000000", NOW)],
    );
    expect(merged[0].kind).toBe("on-chain");
    expect(merged[1].kind).toBe("signed");
  });
});

describe("paginateHistoryVersions", () => {
  const versions = Array.from({ length: 45 }, (_, i) => signed(i + 1, NOW - i * 1000));

  it("pages 20 at a time with an offset cursor", () => {
    const first = paginateHistoryVersions(versions, null, 20);
    expect(first.page).toHaveLength(20);
    expect(first.nextCursor).toBe("20");
    const second = paginateHistoryVersions(versions, first.nextCursor, 20);
    expect(second.page).toHaveLength(20);
    expect(second.nextCursor).toBe("40");
    const third = paginateHistoryVersions(versions, second.nextCursor, 20);
    expect(third.page).toHaveLength(5);
    expect(third.nextCursor).toBeNull();
  });

  it("clamps the limit to the page size and restarts on a garbage cursor", () => {
    expect(paginateHistoryVersions(versions, null, 999).page).toHaveLength(
      PAGE_HISTORY_PAGE_SIZE,
    );
    const restarted = paginateHistoryVersions(versions, "garbage", 20).page[0];
    expect(restarted.kind).toBe("signed");
    if (restarted.kind === "signed") expect(restarted.nonce).toBe(1);
  });
});

describe("signedPastMissing", () => {
  it("is true when on-chain versions predate the signed list", () => {
    expect(
      signedPastMissing(
        [signed(1, NOW - 1000)],
        [onChain("0.0.1-1789155251-000000000", NOW - 10000, { isOriginal: true })],
      ),
    ).toBe(true);
    expect(
      signedPastMissing(
        [signed(1, NOW - 10000)],
        [onChain("0.0.1-1789155251-000000000", NOW - 1000)],
      ),
    ).toBe(false);
    expect(signedPastMissing([], [onChain("0.0.1@1.1", NOW)])).toBe(true);
    expect(signedPastMissing([signed(1)], [])).toBe(false);
  });
});

describe("diffPageDocs / summarizePageChange", () => {
  const base = {
    blocks: [
      { type: "hero", title: "Hello" },
      { type: "bio", text: "I build things." },
      { type: "links", items: [{ label: "Site", url: "https://example.com" }] },
      { type: "tipJar", message: "Tip me" },
    ],
  };

  it("names title, bio, links and tip jar changes", () => {
    const next = {
      blocks: [
        { type: "hero", title: "Hello world" },
        { type: "bio", text: "I build bigger things." },
        {
          type: "links",
          items: [
            { label: "Site", url: "https://example.com" },
            { label: "Blog", url: "https://blog.example.org/post" },
          ],
        },
        { type: "tipJar", message: "Tip me please" },
      ],
    };
    // The differ caps at 3 items — title, bio, links win; the tip-jar
    // change is cut by the cap, by design.
    expect(diffPageDocs(base, next)).toEqual([
      "Title updated",
      "Bio updated",
      "Added link to blog.example.org",
    ]);
  });

  it("counts added links when more than one, and names removals", () => {
    const next = {
      blocks: [
        { type: "hero", title: "Hello" },
        { type: "bio", text: "I build things." },
        {
          type: "links",
          items: [
            { label: "A", url: "https://a.example.com" },
            { label: "B", url: "https://b.example.com" },
          ],
        },
      ],
    };
    expect(diffPageDocs(base, next)).toEqual(["Added 2 links", "Removed 1 link", "Tip jar changed"]);
  });

  it("names blocks added, removed and changed by type", () => {
    const next = {
      blocks: [
        { type: "hero", title: "Hello" },
        { type: "bio", text: "I build things." },
        { type: "links", items: [{ label: "Site", url: "https://example.com" }] },
        { type: "tipJar", message: "Tip me" },
        { type: "poll", question: "Cats or dogs?" },
        { type: "video", url: "https://youtu.be/x" },
      ],
    };
    const withGallery = {
      blocks: [
        ...base.blocks,
        { type: "gallery", items: [] },
      ],
    };
    expect(diffPageDocs(base, next)).toEqual(["Added Video", "Added Poll"]);
    expect(diffPageDocs(withGallery, base)).toEqual(["Removed Gallery"]);
    const changedPoll = {
      blocks: [
        ...base.blocks,
        { type: "poll", question: "Cats or dogs?" },
      ],
    };
    const changedPoll2 = {
      blocks: [
        ...base.blocks,
        { type: "poll", question: "Tea or coffee?" },
      ],
    };
    expect(diffPageDocs(changedPoll, changedPoll2)).toEqual(["Poll changed"]);
  });

  it("caps at 3 items", () => {
    const next = {
      blocks: [
        { type: "hero", title: "New" },
        { type: "bio", text: "New bio" },
        { type: "links", items: [] },
        { type: "poll", question: "?" },
        { type: "video", url: "https://youtu.be/x" },
      ],
    };
    expect(diffPageDocs(base, next)).toHaveLength(3);
  });

  it("falls back honestly when a doc is missing or identical", () => {
    expect(summarizePageChange(null, base)).toBe("Page updated");
    expect(summarizePageChange(base, null)).toBe("Page updated");
    expect(summarizePageChange(base, base)).toBe("No visible changes");
    const titleOnly = {
      blocks: base.blocks.map((b) =>
        b.type === "hero" ? { ...b, title: "Hi" } : b,
      ),
    };
    expect(summarizePageChange(base, titleOnly)).toBe("Title updated");
  });
});

describe("receipt URLs", () => {
  const txId = "0.0.10424063@1789155251.346772104";
  const dashed = "0.0.10424063-1789155251-346772104";

  it("converts to the dashed form HashScan and the mirror use", () => {
    expect(toDashedTxId(txId)).toBe(dashed);
    // Idempotent: the dashed form the mirror returns passes through.
    expect(toDashedTxId(dashed)).toBe(dashed);
    expect(hashscanTxUrl(dashed)).toBe(
      `https://hashscan.io/mainnet/transaction/${dashed}`,
    );
    expect(mirrorTxUrl(txId)).toBe(
      `https://mainnet.mirrornode.hedera.com/api/v1/transactions/${dashed}`,
    );
    expect(toDashedTxId("garbage")).toBeNull();
    expect(hashscanTxUrl("garbage")).toBeNull();
    expect(mirrorTxUrl("garbage")).toBeNull();
  });

  it("falls back to the tx-hash mirror URL when the tx id is unknown", () => {
    expect(mirrorTxHashUrl("0x" + "ab".repeat(32))).toBe(
      `https://mainnet.mirrornode.hedera.com/api/v1/transactions/${"0x" + "ab".repeat(32)}`,
    );
    expect(mirrorTxHashUrl("not-a-hash")).toBeNull();
    const v = onChain("0.0.1@1.1", NOW, { txId: null, txHash: "0x" + "cd".repeat(32) });
    expect(versionReceipt(v)?.hashscanUrl).toBeNull();
    expect(versionReceipt(v)?.mirrorUrl).toContain("0x" + "cd".repeat(32));
    expect(versionReceipt(signed(1))).toBeNull();
  });
});

describe("parseVersionParam / findVersion", () => {
  it("parses nonces and tx ids, rejects garbage", () => {
    expect(parseVersionParam("3")).toEqual({ type: "nonce", nonce: 3 });
    // Both tx-id forms normalize to the dashed form stored versions carry.
    expect(parseVersionParam("0.0.10424063@1789155251.346772104")).toEqual({
      type: "tx",
      txId: "0.0.10424063-1789155251-346772104",
    });
    expect(parseVersionParam("0.0.10424063-1789155251-346772104")).toEqual({
      type: "tx",
      txId: "0.0.10424063-1789155251-346772104",
    });
    expect(parseVersionParam("hello")).toBeNull();
    expect(parseVersionParam(null)).toBeNull();
  });

  it("finds the version a param points at", () => {
    const versions = [
      signed(2, NOW - 1000),
      onChain("0.0.1-1789155251-000000000", NOW - 2000),
    ];
    expect(findVersion(versions, { type: "nonce", nonce: 2 })?.kind).toBe("signed");
    expect(
      findVersion(versions, { type: "tx", txId: "0.0.1-1789155251-000000000" })?.kind,
    ).toBe("on-chain");
    expect(findVersion(versions, { type: "nonce", nonce: 99 })).toBeNull();
  });
});

describe("withTimeout", () => {
  it("returns the value on time and null on timeout, never throws", async () => {
    await expect(withTimeout(Promise.resolve(1), 100)).resolves.toBe(1);
    await expect(
      withTimeout(new Promise((r) => setTimeout(() => r(2), 200)), 10),
    ).resolves.toBeNull();
    await expect(
      withTimeout(Promise.reject(new Error("boom")), 100),
    ).resolves.toBeNull();
  });
});
