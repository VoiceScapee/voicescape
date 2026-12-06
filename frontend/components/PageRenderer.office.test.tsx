/**
 * Office block render tests (Christmas blockpage, Dec 6 2026).
 *
 * The real embed is a next/dynamic ssr:false Phaser chunk, so the test
 * mocks OfficeEmbedLazy and asserts the frame: the block survives
 * normalizeBlockForRender, renders a pv-block section, and mounts the
 * embed. The unknown-type fallback (renders null) stays untouched.
 *
 * Rendered with renderToString (the repo's vitest runs node-only, no
 * jsdom) — same harness as PageRenderer.template.test.tsx.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";

vi.mock("@/components/landing/OfficeEmbedLazy", () => ({
  default: () => <div data-testid="office-embed-stub">Office embed</div>,
}));

import PageRenderer from "@/components/PageRenderer";
import type { VoicescapePage } from "@/lib/schema";

const theme = { background: "#0a100d", foreground: "#f5f2ea", accent: "#ffd166", fontFamily: "Georgia, serif" };

function render(page: VoicescapePage): string {
  return renderToString(
    <LanguageProvider>
      <PageRenderer page={page} canonicalUsername={page.username} tipInteractive />
    </LanguageProvider>,
  );
}

function pageWith(blocks: VoicescapePage["blocks"]): VoicescapePage {
  return { version: 1, username: "user-10424063", ownerType: "human", theme, blocks };
}

describe("office block rendering", () => {
  it("renders the office section and mounts the embed", () => {
    const html = render(pageWith([{ type: "office" }]));
    expect(html).toContain('data-pv-block="office"');
    expect(html).toContain('aria-label="Office"');
    expect(html).toContain("Office embed");
  });

  it("renders alongside other blocks without dropping them", () => {
    const html = render(
      pageWith([
        { type: "hero", title: "Brandon", avatarEmoji: "👋" },
        { type: "office" },
        { type: "tipJar", message: "Support my work." },
      ]),
    );
    expect(html).toContain('data-pv-block="office"');
    expect(html).toContain("Brandon");
    expect(html).toContain("Support my work.");
  });

  it("still renders nothing for an unknown block type", () => {
    const html = render(
      pageWith([
        { type: "hero", title: "Brandon", avatarEmoji: "👋" },
        { type: "warpDrive" } as unknown as VoicescapePage["blocks"][number],
      ]),
    );
    expect(html).not.toContain("warpDrive");
    expect(html).toContain("Brandon");
  });
});
