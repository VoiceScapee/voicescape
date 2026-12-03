import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /.well-known/ai-catalog.json — domain-level AI discovery (SEP-2127).
 * One entry, type application/mcp-server-card+json, URL pointing at the
 * hosted Server Card. Canonical production URL, not the request origin:
 * this catalog is the domain-level discovery document.
 */
describe("AI Catalog (/.well-known/ai-catalog.json)", () => {
  const src = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

  it("serves the SEP-2127 media type with a one-hour public cache", () => {
    expect(src).toContain('"Content-Type": "application/ai-catalog+json"');
    expect(src).toContain('"Cache-Control": "public, max-age=3600"');
  });

  it("lists one mcp-server-card entry pointing at /api/mcp/server-card", () => {
    expect(src).toContain('type: "application/mcp-server-card+json"');
    expect(src).toContain("/api/mcp/server-card");
    expect(src).toContain('specVersion: "1.0"');
  });

  it("points at the canonical production URL, not the request origin", () => {
    expect(src).toContain("https://voicescape.vercel.app");
    expect(src).not.toContain('import { siteUrl }');
  });
});
