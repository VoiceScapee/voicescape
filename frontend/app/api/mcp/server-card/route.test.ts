import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /api/mcp/server-card — MCP Server Card (SEP-2127, Final).
 * Static pre-connection discovery: identity, transport, protocol
 * versions. No tool list (SEP-2127 safety property — clients get tools
 * from tools/list after connecting). Version and protocol must match
 * what POST /api/mcp initialize returns (1.1.0 / 2025-03-26).
 */
describe("MCP Server Card (/api/mcp/server-card)", () => {
  const src = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

  it("serves the SEP-2127 media type, CORS-open, with ETag + cache", () => {
    expect(src).toContain(
      '"Content-Type": "application/mcp-server-card+json"',
    );
    expect(src).toContain('"Access-Control-Allow-Origin": "*"');
    expect(src).toContain('"Cache-Control": "public, max-age=3600"');
    expect(src).toContain("ETag");
  });

  it("names the server reverse-DNS with the live version and protocol", () => {
    // Dec 10 2026: the name is derived from siteUrl() (canonical
    // voicescape.app), not hardcoded — the old "app.vercel.voicescape"
    // literal is gone. The runtime half of this test checks the served
    // name below.
    expect(src).toContain("REVERSE_DNS_NAME");
    expect(src).toContain("siteUrl()");
    expect(src).toContain('name: REVERSE_DNS_NAME');
    expect(src).toContain('version: "1.1.0"');
    expect(src).toContain('"2025-03-26"');
    expect(src).toContain('transport: "streamable-http"');
    expect(src).not.toContain("voicescape.vercel.app");
  });

  it("serves name app.voicescape on the canonical origin", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe("app.voicescape");
    expect(body.website).toBe("https://voicescape.app");
    const remotes = body.remotes as Array<{ url?: string }>;
    expect(remotes[0]?.url).toBe("https://voicescape.app/api/mcp");
  });

  it("keeps the description within the schema's 100-character cap", () => {
    const m = src.match(/description:\s*"([^"]+)"/);
    expect(m).not.toBeNull();
    expect(m![1].length).toBeLessThanOrEqual(100);
  });

  it("lists no tools — the card never carries the tool list", () => {
    // The CARD literal itself (not the explanatory comments) must not
    // name tools at all: SEP-2127 leaves them out on purpose.
    const start = src.indexOf("const CARD = {");
    const card = src.slice(start, src.indexOf("};", start));
    expect(card).not.toMatch(/\btools\b/);
  });

  it("states the keyless, uniform tool set — no per-user variance claim", () => {
    // /api/mcp has no auth and tools/list is identical for every caller:
    // the old "tools can differ per signed-in user" copy was an overclaim.
    expect(src).not.toContain("differ per signed-in user");
    expect(src).toContain("identical");
    expect(src).toContain("for every caller");
  });
});
