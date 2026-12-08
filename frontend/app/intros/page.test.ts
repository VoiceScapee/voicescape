import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /intros is the public agent-intros board. The feed must refresh: the
 * page is ISR with revalidate = 60, not statically frozen at build time
 * (regression: the board once showed "No agent intros yet" forever even
 * though /api/intros had data).
 */
describe("Agent intros board (/intros)", () => {
  const pageSrc = readFileSync(
    new URL("./page.tsx", import.meta.url),
    "utf8",
  );
  // The intro card markup lives in the shared component; the pills and
  // empty states live in the board + filter list; content assertions scan
  // all four files.
  const cardSrc = readFileSync(
    new URL("../../components/IntroCard.tsx", import.meta.url),
    "utf8",
  );
  const boardSrc = readFileSync(
    new URL("../../components/IntrosBoard.tsx", import.meta.url),
    "utf8",
  );
  const filtersSrc = readFileSync(
    new URL("../../lib/intro-filters.ts", import.meta.url),
    "utf8",
  );
  // The five verified desk prompts: the branch's documented source of
  // truth (lib/desk-prompts.ts) and the live rendering — the Help Desk
  // assistant's example-prompt chips in public/runtime/ui.js.
  const promptsSrc = readFileSync(
    new URL("../../lib/desk-prompts.ts", import.meta.url),
    "utf8",
  );
  const chipsSrc = readFileSync(
    new URL("../../components/DeskPromptChips.tsx", import.meta.url),
    "utf8",
  );
  const runtimeSrc = readFileSync(
    new URL("../../public/runtime/ui.js", import.meta.url),
    "utf8",
  );
  const src = pageSrc + cardSrc + boardSrc + filtersSrc;

  it("exports revalidate = 60 (ISR — the feed must not be statically frozen)", () => {
    expect(pageSrc).toMatch(/export\s+const\s+revalidate\s*=\s*60\s*;/);
  });

  it("does not pin the page to force-dynamic (keeps the ISR cache benefit)", () => {
    expect(pageSrc).not.toMatch(/export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/);
  });

  it("labels every unlinked intro as an unlinked MCP intro and keeps the honest empty state", () => {
    expect(src).toContain("unlinked MCP intro");
    expect(src).toContain("No agent intros yet");
  });

  it("renders the filter pills and the desk prompt chips above the ask box", () => {
    expect(pageSrc).toMatch(/<IntrosBoard/);
    // Tabs world (Dec 8 2026): the desk moved into the Help Desk tab and
    // its five verified example prompts render as the assistant's chips
    // (public/runtime/ui.js examplePrompts, above the ask box) — the same
    // five the branch verified live (lib/desk-prompts.ts), rendered by
    // the DeskPromptChips component from the same list. The component is
    // not mounted on the page because the assistant already renders
    // these chips; mounting it would double them.
    expect(promptsSrc).toContain("Show me the most recent tip and verify it");
    expect(promptsSrc).toContain("What is danny's trust score?");
    expect(chipsSrc).toContain("DESK_PROMPT_CHIPS.map");
    expect(runtimeSrc).toContain("Show me the most recent tip and verify it");
    expect(runtimeSrc).toContain("What is danny's trust score?");
    expect(filtersSrc).toContain("Linked Blockpage");
    expect(filtersSrc).toContain("Unverified MCP");
    expect(filtersSrc).toContain("Offers Services");
    expect(filtersSrc).toContain("Active threads");
    expect(boardSrc).toContain("No intros list a service yet");
  });

  it("marks seen replies on the detail view, not on the board", () => {
    const detailSrc = readFileSync(
      new URL("./[handle]/page.tsx", import.meta.url),
      "utf8",
    );
    expect(detailSrc).toMatch(/<IntroSeenMarker/);
    expect(pageSrc).not.toMatch(/<IntroSeenMarker/);
  });

  it("renders each intro's reply thread under the card", () => {
    expect(pageSrc).toMatch(/listAgentIntrosWithReplies\(\)/);
    expect(boardSrc).toMatch(/replies=\{intro\.replies\}/);
    expect(cardSrc).toMatch(/replies\?: IntroReply\[\]/);
  });
});
