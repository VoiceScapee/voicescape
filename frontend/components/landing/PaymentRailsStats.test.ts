/**
 * PaymentRailsStats tests (source assertions, repo convention).
 *
 * The card shows settled transactions by payment method, all live,
 * every rail in its own row — nothing folded into a combined bucket:
 *   tips = tipPage calls straight through the Tips contract;
 *   purchases = buyListing calls (badges & listings) through the
 *   same contract; x402 = recorded x402 payments; total = tips +
 *   purchases + x402. No count is ever hardcoded — the component
 *   renders only what /api/chain/stats returns, shows "—" while
 *   loading, and hides entirely when any lane is null or the fetch
 *   fails.
 *
 * The HashScan links must use the house format (contract/<id> for the
 * Tips contract, account/<id> for the treasury) — never the placeholder
 * paths (topics/tips, accounts/treasury) that 404.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "PaymentRailsStats.tsx"), "utf8");

describe("PaymentRailsStats — live counts, never hardcoded", () => {
  it("fetches the shared chain-stats endpoint (mirror + x402 store)", () => {
    expect(src).toContain('fetch("/api/chain/stats"');
  });

  it("derives total = tips + purchases + x402 from the fetched lanes, with no combined bucket", () => {
    expect(src).toContain("stats.tips + stats.purchases + stats.x402");
    // No combined "direct" bucket anywhere (word-boundary: the
    // "directory cache" comment in the fetch handler is not a bucket).
    expect(src).not.toMatch(/\bdirect\b/);
  });

  it("renders every rail in its own row, each bound to its own fetched lane", () => {
    // Mocked payload shape the rows render from: tips 42, purchases 4,
    // x402 1 → total 47. Each row shows exactly its own lane — never a
    // sum, never a hardcoded count.
    expect(src).toContain('landing.railsTips');
    expect(src).toContain("value(stats?.tips ?? null)");
    expect(src).toContain('landing.railsPurchases');
    expect(src).toContain("value(stats?.purchases ?? null)");
    expect(src).toContain('landing.railsX402');
    expect(src).toContain("value(stats?.x402 ?? null)");
    // The old combined "Direct" row is gone.
    expect(src).not.toContain("railsDirect");
    expect(src).not.toContain("Direct");
  });

  it("hides the whole card on error or when any lane is null, never fabricating numbers", () => {
    expect(src).toContain("if (failed) return null;");
    expect(src).toContain("json.tips == null || json.purchases == null || json.x402 == null");
    expect(src).toContain("setFailed(true)");
  });

  it("shows an honest loading state and keeps the LIVE badge off while loading", () => {
    expect(src).toContain('value(total)');
    expect(src).toContain("vs-anim-shimmer");
    expect(src).toContain("!loading && (");
  });

  it("links the Tips contract and the treasury with the house HashScan format", () => {
    expect(src).toContain(
      "https://hashscan.io/mainnet/contract/${TIPS_ID}",
    );
    expect(src).toContain(
      "https://hashscan.io/mainnet/account/${TREASURY_ID}",
    );
    expect(src).not.toContain("topics/tips");
    expect(src).not.toContain("accounts/treasury");
  });

  it("renders every rail label through i18n (no hardcoded copy)", () => {
    for (const key of [
      "landing.railsLabel",
      "landing.railsLive",
      "landing.railsTotal",
      "landing.railsTips",
      "landing.railsPurchases",
      "landing.railsX402",
      "landing.railsSplit",
      "landing.railsTipsLink",
      "landing.railsTreasuryLink",
    ]) {
      expect(src).toContain(key);
    }
  });

  it("contains no hardcoded count anywhere in the component", () => {
    // The live counts today are 42 tips + 4 purchases + 1 x402 = 47
    // total; the component must compute them from the endpoint, never
    // carry them as literals. (The regex also guards the wrong
    // Gemini-derived 43/41 totals.)
    expect(src).not.toMatch(/\b(41|42|43|47)\b/);
  });
});
