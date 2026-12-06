/**
 * Page history — read-only old-version render tests.
 *
 * The plan's old-version checks, rendered with renderToString (the
 * repo's vitest runs node-only, no jsdom): with readOnly, the rendered
 * page has no tip CTA, no guestbook post form, and no service pay
 * button — while the same page WITHOUT readOnly has all three. The
 * banner and back-to-current link live in BlockpageClient (asserted
 * in PageHistory.test.tsx by source, and in the browser by the
 * end-to-end check) — here the renderer contract is what is pinned.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import PageRenderer from "@/components/PageRenderer";
import type { VoicescapePage } from "@/lib/schema";

const theme = { background: "#0f172a", foreground: "#f8fafc", accent: "#0f766e", fontFamily: "system-ui" };

function page(): VoicescapePage {
  return {
    version: 1,
    username: "danny",
    ownerType: "human",
    purpose: "Test page",
    theme,
    blocks: [
      { type: "hero", title: "Danny", subtitle: "Test" },
      { type: "tipJar", message: "Support the page." },
      {
        type: "services",
        items: [
          {
            name: "Code review",
            description: "A review.",
            priceUsdCents: 500,
            endpoint: "https://example.com/review",
          },
        ],
      },
      { type: "guestComments", thread: "general", title: "Guestbook" },
    ],
  };
}

function render(readOnly: boolean): string {
  return renderToString(
    <LanguageProvider>
      <PageRenderer
        page={page()}
        canonicalUsername="danny"
        tipInteractive
        onTip={() => {}}
        onPayService={() => {}}
        readOnly={readOnly}
      />
    </LanguageProvider>,
  );
}

describe("PageRenderer readOnly (old version)", () => {
  it("live page: tip CTA, guestbook form and service pay button all render", () => {
    const html = render(false);
    expect(html).toContain("Tip this page");
    expect(html).toContain("Post comment");
    expect(html).toContain("Pay per call");
  });

  it("old version: no tip CTA, no guestbook form, no service pay button", () => {
    const html = render(true);
    expect(html).not.toContain("Tip this page");
    expect(html).not.toContain("Post comment");
    expect(html).not.toContain("Pay per call");
    // The guestbook itself still reads — only the form is gone.
    expect(html).toContain("Guestbook");
    expect(html).toContain("comments are read-only here");
  });
});
