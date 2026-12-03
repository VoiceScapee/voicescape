import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
