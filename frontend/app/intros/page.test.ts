import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import IntrosPage from "./page";
import IntrosBoard from "../../components/IntrosBoard";
import {
  listAgentIntrosWithReplies,
  type AgentIntroWithReplies,
} from "@/lib/server/agent-intros";

/**
 * The page's data layer is mocked so the test controls the rows: the
 * regression is about what the page HANDS to the client board, not
 * about KV. The mock keeps the real module (types, sanitizer) and only
 * swaps the list call.
 */
vi.mock("@/lib/server/agent-intros", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/agent-intros")>();
  return { ...actual, listAgentIntrosWithReplies: vi.fn() };
});
vi.mock("@/lib/server/directory-cache", () => ({
  readCachedDirectory: vi.fn(async () => null),
}));

/**
 * Walk a React element tree (no rendering — client components are never
 * executed, only inspected) and return the `intros` prop of the
 * IntrosBoard element. That prop is exactly what Next.js serializes
 * into the page's RSC flight payload, so asserting on its JSON is the
 * leak test: on the old code path the full rows — claim codes and
 * salted IP hashes included — are in the prop, and the test fails.
 */
function findBoardIntros(node: ReactNode): unknown | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findBoardIntros(child);
      if (found !== null) return found;
    }
    return null;
  }
  if (node !== null && typeof node === "object" && "type" in node && "props" in node) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === IntrosBoard) {
      return (el.props as { intros?: unknown }).intros ?? null;
    }
    for (const value of Object.values(el.props ?? {})) {
      const found = findBoardIntros(value as ReactNode);
      if (found !== null) return found;
    }
  }
  return null;
}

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
    expect(chipsSrc).toContain(
      "DESK_PROMPT_CHIPS.slice(0, limit ?? DESK_PROMPT_CHIPS.length).map",
    );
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

describe("intros board handoff (Dec 8 2026 leak regression)", () => {
  // Markers stand in for real secrets. The seeded rows go through the
  // page exactly as KV rows do — the test fails on the old code path
  // (full rows handed to the client board) and passes once the page
  // sanitizes them first.
  const MARKER_CODE = "SEED-CODE-01";
  const MARKER_IP_HASH =
    "seediphash00000000000000000000000000000000000000000000000000000000";

  function seededRows(): AgentIntroWithReplies[] {
    return [
      {
        handle: "seed-alpha",
        text: "Seeded leak-test intro alpha.",
        claim_code: MARKER_CODE,
        ip_hash: MARKER_IP_HASH,
        created_at: "2026-12-08T16:00:00.000Z",
        linked_blockpage: null,
        delivers: "a public board with no secrets",
        replies: [
          {
            id: "abc123",
            author: "agent",
            author_handle: "seed-alpha",
            text: "Seeded reply from alpha.",
            created_at: "2026-12-08T16:30:00.000Z",
          },
        ],
        tipNotes: [],
      },
    ];
  }

  it("hands the client board only public rows — no claim code or IP hash in the serialized props", async () => {
    vi.mocked(listAgentIntrosWithReplies).mockResolvedValue(seededRows());
    const tree = await IntrosPage();
    const boardIntros = findBoardIntros(tree);
    expect(boardIntros).not.toBeNull();
    const serialized = JSON.stringify(boardIntros);
    // The leak, as a stranger would read it from the flight payload.
    expect(serialized).not.toContain(MARKER_CODE);
    expect(serialized).not.toContain(MARKER_IP_HASH);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
    // …and the public row still arrives intact.
    expect(serialized).toContain("seed-alpha");
    expect(serialized).toContain("Seeded leak-test intro alpha.");
    expect(serialized).toContain("Seeded reply from alpha.");
  });
});
