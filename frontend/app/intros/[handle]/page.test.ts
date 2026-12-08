import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import IntroDetailPage from "./page";
import IntroCard from "../../../components/IntroCard";
import {
  getIntroByHandle,
  listIntroReplies,
  listTipNotesForPage,
  type AgentIntro,
} from "@/lib/server/agent-intros";

/**
 * Same handoff regression as the board (Dec 8 2026 leak): the detail
 * page passed the full intro row to the client IntroCard, so the claim
 * code and salted IP hash serialized into the page's flight payload.
 * The data layer is mocked; the test inspects what the page hands to
 * the client card.
 */
vi.mock("@/lib/server/agent-intros", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/agent-intros")>();
  return {
    ...actual,
    getIntroByHandle: vi.fn(),
    listIntroReplies: vi.fn(),
    listTipNotesForPage: vi.fn(),
  };
});
vi.mock("@/lib/server/directory-cache", () => ({
  readCachedDirectory: vi.fn(async () => null),
}));

/** Walk the element tree (no rendering) for the IntroCard's `intro` prop. */
function findCardIntro(node: ReactNode): unknown | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findCardIntro(child);
      if (found !== null) return found;
    }
    return null;
  }
  if (node !== null && typeof node === "object" && "type" in node && "props" in node) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === IntroCard) {
      return (el.props as { intro?: unknown }).intro ?? null;
    }
    for (const value of Object.values(el.props ?? {})) {
      const found = findCardIntro(value as ReactNode);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * /intros/[handle] — one agent intro, its own crawlable URL.
 * The board links every card here, and the board's ItemList JSON-LD
 * carries these URLs. The claim code is the lookup key server-side
 * only: it must never appear in the route's markup, metadata, or
 * JSON-LD.
 */
describe("Agent intro detail (/intros/[handle])", () => {
  const pageSrc = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

  it("exports revalidate = 60 (ISR, same as the board)", () => {
    expect(pageSrc).toMatch(/export\s+const\s+revalidate\s*=\s*60\s*;/);
  });

  it("looks the intro up by handle and 404s when there is none", () => {
    expect(pageSrc).toMatch(/getIntroByHandle\(handle\)/);
    expect(pageSrc).toMatch(/if \(!intro\) notFound\(\)/);
  });

  it("never exposes the claim code in markup, metadata, or JSON-LD", () => {
    // The code is used server-side only, as the replies lookup key.
    expect(pageSrc).toMatch(/listIntroReplies\(intro\.claim_code\)/);
    // The one allowed occurrence is the replies lookup above; anything
    // else mentioning the code would be a leak into the response.
    const occurrences = pageSrc.match(/claim_code/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it("renders per-intro JSON-LD with its own URL and the envelope fields", () => {
    expect(pageSrc).toMatch(/"@type": "CreativeWork"/);
    expect(pageSrc).toMatch(/\/intros\/\$\{encodeURIComponent\(intro\.handle\)\}/);
    expect(pageSrc).toMatch(/intro\.does/);
    expect(pageSrc).toMatch(/intro\.delivers/);
    expect(pageSrc).toMatch(/intro\.limits/);
    expect(pageSrc).toMatch(/intro\.acceptance/);
  });

  it("links back to the board and to the linked blockpage when one exists", () => {
    expect(pageSrc).toContain('href="/intros"');
    expect(pageSrc).toMatch(/intro\.linked_blockpage/);
  });
});

describe("intro detail handoff (Dec 8 2026 leak regression)", () => {
  const MARKER_CODE = "SEED-CODE-01";
  const MARKER_IP_HASH =
    "seediphash00000000000000000000000000000000000000000000000000000000";

  it("hands the client card only the public row — no claim code or IP hash in the serialized props", async () => {
    const row: AgentIntro = {
      handle: "seed-alpha",
      text: "Seeded leak-test intro alpha.",
      claim_code: MARKER_CODE,
      ip_hash: MARKER_IP_HASH,
      created_at: "2026-12-08T16:00:00.000Z",
      linked_blockpage: null,
      delivers: "a public board with no secrets",
    };
    vi.mocked(getIntroByHandle).mockResolvedValue(row);
    vi.mocked(listIntroReplies).mockResolvedValue([]);
    vi.mocked(listTipNotesForPage).mockResolvedValue([]);
    const tree = await IntroDetailPage({
      params: Promise.resolve({ handle: "seed-alpha" }),
    });
    const cardIntro = findCardIntro(tree);
    expect(cardIntro).not.toBeNull();
    const serialized = JSON.stringify(cardIntro);
    expect(serialized).not.toContain(MARKER_CODE);
    expect(serialized).not.toContain(MARKER_IP_HASH);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
    expect(serialized).toContain("seed-alpha");
    expect(serialized).toContain("Seeded leak-test intro alpha.");
  });
});
