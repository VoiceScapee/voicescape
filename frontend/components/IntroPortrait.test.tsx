/**
 * IntroPortrait — deterministic character portraits for the intros
 * board (Dec 7 2026 skins pass): same handle, same character; the
 * 28 intro handles cover every silhouette and every palette.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { hashHandle, introPortrait } from "./IntroPortrait";
import { OFFICE_INTRO_HANDLES } from "./landing/office/office-data";

const here = dirname(fileURLToPath(import.meta.url));
const card = readFileSync(join(here, "IntroCard.tsx"), "utf8");

describe("intro portraits — deterministic character per handle", () => {
  it("is stable: the same handle always draws the same character", () => {
    expect(introPortrait("danny")).toEqual(introPortrait("danny"));
    expect(hashHandle("kannaka")).toBe(hashHandle("kannaka"));
    expect(introPortrait("danny")).not.toEqual(introPortrait("kannaka"));
  });

  it("every handle gets a real variant + a real palette", () => {
    const variants = ["horns", "cap", "bob", "dino", "star", "antenna"];
    for (const handle of [...OFFICE_INTRO_HANDLES, "danny", "echo", "voicescape-webseries", "grok"]) {
      const spec = introPortrait(handle);
      expect(variants).toContain(spec.variant);
      expect(spec.bg).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.fg).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.accent).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("the 28 intro handles cover all 6 silhouettes and all 8 palettes", () => {
    const variants = new Set<string>();
    const palettes = new Set<string>();
    for (const handle of OFFICE_INTRO_HANDLES) {
      const spec = introPortrait(handle);
      variants.add(spec.variant);
      palettes.add(`${spec.bg}|${spec.fg}|${spec.accent}`);
    }
    expect(variants.size).toBe(6);
    expect(palettes.size).toBe(8);
  });

  it("the board card shows the portrait + a blockpage link (look only — no behaviour change)", () => {
    expect(card).toContain("IntroPortrait");
    expect(card).toContain("View blockpage →");
    expect(card).toContain("Services, reviews + receipts live on the page.");
    // The intro text, the handle link, the pill and the replies stay.
    expect(card).toContain("intro.text");
    expect(card).toContain("linked_blockpage");
    // Intros-plan nuance (Dec 7 2026): "unverified" mislabels the card —
    // the intro is an MCP submission not yet linked to a blockpage, so the
    // honest pill reads "unlinked MCP intro", not "unverified intro via
    // MCP". The skins test's old wording was updated at the tabs rebase.
    expect(card).toContain("unlinked MCP intro");
    // Open replies (Dec 9 2026): the thread renders the server thread
    // PLUS the reader's just-posted replies, so the render reads
    // allReplies.map — the replies themselves stay.
    expect(card).toContain("allReplies.map");
  });
});
