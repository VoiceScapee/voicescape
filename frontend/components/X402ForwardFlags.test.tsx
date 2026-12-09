/**
 * Missing x402 2% forwards on the blockpage — render tests.
 *
 * Rendered with renderToString (the repo's vitest runs node-only, no
 * jsdom): asserts the markup a missing forward produces, and that the
 * no-missing-forward state renders nothing at all — no placeholder.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { X402ForwardFlagsList, X402_FORWARD_HONESTY_LABEL } from "./X402ForwardFlags";
import type { X402ForwardFlag } from "@/lib/server/x402-sales";

const here = dirname(fileURLToPath(import.meta.url));
const pageSrc = readFileSync(join(here, "..", "app", "[username]", "BlockpageClient.tsx"), "utf8");

const missingFlag = (): X402ForwardFlag => ({
  saleTx: "0.0.10571514@1727777800.123456789",
  saleHashscan: "https://hashscan.io/mainnet/transaction/0.0.10571514@1727777800.123456789",
  paidAmountDisplay: "10 HBAR",
  expectedForwardDisplay: "0.2 HBAR",
  saleAtMs: 1_727_778_000_000,
  verifyUrl: "/api/x402/verify-forward?paymentTx=0.0.10571514%401727777800.123456789",
});

describe("X402ForwardFlagsList — missing forward", () => {
  it("renders the sale, the expected forward, both links, and the honesty label", () => {
    const html = renderToString(<X402ForwardFlagsList flags={[missingFlag()]} />);
    expect(html).toContain("x402 2% forward missing");
    expect(html).toContain("Sale of 10 HBAR");
    expect(html).toContain("2% forward 0.2 HBAR not found");
    // Sale proof (HashScan) + live forward re-check, with the sale tx id.
    expect(html).toContain(
      'href="https://hashscan.io/mainnet/transaction/0.0.10571514@1727777800.123456789"',
    );
    expect(html).toContain('href="/api/x402/verify-forward?paymentTx=0.0.10571514%401727777800.123456789"');
    expect(html).toContain("sale proof");
    expect(html).toContain("check the forward");
    // The honest limit, in the exact words.
    expect(html).toContain(X402_FORWARD_HONESTY_LABEL);
    expect(html).toContain("not an accusation");
    expect(html).toContain("counts toward trust only once its 2% forward is verified");
    // A fact, never a judgment: no accusation language anywhere.
    expect(html).not.toMatch(/stole|fraud|cheat|scam/i);
  });
});

describe("X402ForwardFlagsList — no missing forward", () => {
  it("renders nothing at all — no placeholder, no empty-state line", () => {
    expect(renderToString(<X402ForwardFlagsList flags={[]} />)).toBe("");
  });
});

describe("blockpage wiring", () => {
  it("renders the flags section on every blockpage (it hides itself when empty)", () => {
    expect(pageSrc).toContain("<X402ForwardFlags username={username} />");
  });

  it("fetches the flags from the page trust route", () => {
    const src = readFileSync(join(here, "X402ForwardFlags.tsx"), "utf8");
    expect(src).toContain("/api/pages/${encodeURIComponent(username)}/trust");
    expect(src).toContain("x402ForwardFlags");
  });
});
