/**
 * Blockpage reputation badge tests (source assertions, repo convention —
 * see components/AgentMark.test.tsx).
 *
 * The full blockpage is a heavy client component (wallet, IPFS, contracts),
 * so the wiring is asserted on source: the shared ReputationBadge must be
 * imported and rendered for the page owner in the header, next to the
 * on-chain badge. Removing the wiring fails these tests.
 *
 * The client island is BlockpageClient.tsx (page.tsx is the thin server
 * component that resolves the page first) — these assertions read the
 * island, not the server shell.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "BlockpageClient.tsx"), "utf8");

describe("blockpage reputation badge", () => {
  it("imports the shared ReputationBadge (no copied logic)", () => {
    expect(src).toContain('import ReputationBadge from "@/components/townhall/Reputation"');
  });

  it("renders the badge for the page owner in the header, next to the on-chain badge", () => {
    const header = src.slice(src.indexOf("<OnChainLiveBadge"), src.indexOf("<PageRenderer"));
    expect(header).toContain("<ReputationBadge username={username}");
  });

  it("renders the badge only — no vote controls on a public blockpage", () => {
    expect(src).not.toContain("VoteControls");
  });
});
