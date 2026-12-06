/**
 * Page history list — render tests.
 *
 * Rendered with renderToString (the repo's vitest runs node-only, no
 * jsdom): asserts the list a mixed history produces — date labels by
 * source (signed date, never server received-at, never chain time),
 * the current-version mark, receipt links, and the honest notes when
 * the on-chain chain is missing or the signed past is gone.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PageHistoryList } from "./PageHistory";
import type { HistoryVersionView } from "@/lib/server/page-history";

const here = dirname(fileURLToPath(import.meta.url));
const pageSrc = readFileSync(join(here, "..", "app", "[username]", "BlockpageClient.tsx"), "utf8");

const signedVersion = (): HistoryVersionView => ({
  kind: "signed",
  nonce: 3,
  cid: "QmSigned3",
  baseCid: "QmSigned2",
  signerAccountId: "0.0.10424063",
  // Server received-at (Dec 6) is a different day from the signed time
  // (Dec 5) on purpose — the list must show the SIGNED date.
  receivedAtMs: Date.parse("2026-12-06T10:00:00.000Z"),
  issuedAt: "2026-12-05T22:00:00.000Z",
  message: "vs-update:user-10424063:3:QmSigned3:QmSigned2:2026-12-05T22:00:00.000Z",
  signature: "ab".repeat(32),
  summary: "Title updated",
  receipt: null,
});

const chainVersion = (): HistoryVersionView => ({
  kind: "on-chain",
  txId: "0.0.10424063-1789155251-346772104",
  txHash: "0x" + "cd".repeat(32),
  cid: "QmChain1",
  prevCid: null,
  signerAccountId: "0.0.10424063",
  consensusAtMs: Date.parse("2026-09-11T12:00:00.000Z"),
  summary: "Original page",
  isOriginal: true,
  receipt: {
    hashscanUrl: "https://hashscan.io/mainnet/transaction/0.0.10424063-1789155251-346772104",
    mirrorUrl:
      "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10424063-1789155251-346772104",
  },
});

describe("PageHistoryList", () => {
  it("renders signed and on-chain versions, newest first, with the current mark", () => {
    const html = renderToString(
      <PageHistoryList
        versions={[signedVersion(), chainVersion()]}
        total={2}
        signedPastMissing={false}
        chainAvailable={true}
        username="user-10424063"
      />,
    );
    expect(html).toContain("Signed update");
    expect(html).toContain("On-chain");
    expect(html).toContain("Title updated");
    expect(html).toContain("Original page");
    expect(html).toContain("Current");
    expect(html).toContain("#3");
    // The signed row links to ?v=<nonce>; the on-chain row to ?v=<tx id>.
    expect(html).toContain("/user-10424063?v=3");
    expect(html).toContain(
      "/user-10424063?v=0.0.10424063-1789155251-346772104",
    );
    // Receipt links only on the on-chain row.
    expect(html).toContain("HashScan");
    expect(html).toContain("Mirror node");
    expect(html).toContain("hashscan.io/mainnet/transaction/0.0.10424063-1789155251-346772104");
  });

  it("labels a signed version by its signed date, never the server received-at", () => {
    const html = renderToString(
      <PageHistoryList
        versions={[signedVersion()]}
        total={1}
        signedPastMissing={false}
        chainAvailable={true}
        username="user-10424063"
      />,
    );
    // Signed Dec 5 (the owner's issuedAt), not Dec 6 (server received-at).
    expect(html).toContain("Signed Dec 5, 2026");
    expect(html).not.toContain("Signed Dec 6, 2026");
    // The received time is not rendered in the collapsed row at all —
    // it belongs in the detail panel, behind the Details button.
    expect(html).not.toContain("Received");
  });

  it("shows the honest notes when the chain is missing and the signed past is gone", () => {
    const html = renderToString(
      <PageHistoryList
        versions={[signedVersion()]}
        total={1}
        signedPastMissing={true}
        chainAvailable={false}
        username="user-10424063"
      />,
    );
    expect(html).toContain("showing signed versions only");
    expect(html).toContain("Signed history starts when this feature shipped");
  });

  it("renders nothing for an empty list", () => {
    const html = renderToString(
      <PageHistoryList
        versions={[]}
        total={0}
        signedPastMissing={false}
        chainAvailable={true}
        username="user-10424063"
      />,
    );
    expect(html).toBe("");
  });
});

describe("BlockpageClient — history wiring", () => {
  it("mounts PageHistory after DeliveryReceipts and gates the old-version fast path on ?v=", () => {
    expect(pageSrc).toContain("<PageHistory username={username} />");
    const historyAt = pageSrc.indexOf("<PageHistory");
    const receiptsAt = pageSrc.indexOf("<DeliveryReceipts");
    expect(historyAt).toBeGreaterThan(receiptsAt);
    // The initialPage fast path must not fire when ?v= is present.
    expect(pageSrc).toContain("!vParam");
  });

  it("passes readOnly to the page-level comment wall on old versions", () => {
    // The banner promises comments are off — the wall composer is a
    // second commenting surface (not the guestbook block), and it posts
    // to the LIVE wall, so it must be gated too.
    expect(pageSrc).toContain("readOnly={Boolean(state.oldVersion)}");
  });
});
