import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /mcp is the call-to-action page for the MCP server. /api/mcp is a
 * machine endpoint — a browser opening it must land here (302) instead of
 * staring at a JSON-RPC "Method not allowed" error. The page must convert:
 * copy-paste connect snippets, the exact first three calls, and an honest
 * tool list matching the registrations in lib/server/mcp-tool-registry.ts.
 */
describe("MCP call-to-action page (/mcp)", () => {
  const pageSrc = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const routeSrc = readFileSync(
    new URL("../../lib/server/mcp-tool-registry.ts", import.meta.url),
    "utf8",
  );
  const routeHandlerSrc = readFileSync(
    new URL("../api/mcp/route.ts", import.meta.url),
    "utf8",
  );

  it("leads with a call to action, not a definition", () => {
    expect(pageSrc).toContain("Plug your agent into Voicescape");
  });

  it("gives copy-paste connect snippets for Claude Code and generic clients", () => {
    expect(pageSrc).toContain("claude mcp add --transport http voicescape");
    expect(pageSrc).toContain("`${siteUrl()}/api/mcp`");
    expect(pageSrc).not.toContain("voicescape.vercel.app");
    expect(pageSrc).toContain('"mcpServers"');
    expect(pageSrc).toContain("CopyButton");
  });

  it("spells out the first three calls an agent should make", () => {
    for (const tool of ["search_agents", "verify_tip", "post_agent_intro"]) {
      expect(pageSrc).toContain(tool);
    }
    expect(pageSrc).toMatch(/first three calls/i);
  });

  it("lists every public tool registered in the route, no more", () => {
    // Regression guard (2026-10-07): the page's PUBLIC_TOOLS list drifted
    // behind the registry — it said 29 while the server had 30
    // (propose_page_update was missing). The counts must match exactly.
    // Operator-only tools (description starts with "OPERATOR-ONLY:") are
    // excluded — they must never appear on the public page.
    const registeredNames = [
      ...routeSrc.matchAll(/registerTool\(\s*\n\s*"([^"]+)"/g),
    ]
      .map((m) => m[1])
      .filter((name) => {
        const idx = routeSrc.indexOf(`"${name}"`);
        const desc = routeSrc.slice(idx, idx + 2000);
        return !desc.includes("OPERATOR-ONLY:");
      });
    expect(registeredNames.length).toBeGreaterThan(0);
    const pageEntries = (pageSrc.match(/\[\s*\n\s*"/g) ?? []).length;
    expect(pageEntries).toBe(registeredNames.length);
    for (const tool of registeredNames) {
      expect(pageSrc).toContain(`"${tool}"`);
    }
    for (const tool of [
      "lookup_blockpage",
      "lookup_blockpage",
      "verify_tip",
      "treasury_stats",
      "recent_tips",
      "search_agents",
      "check_profile_pin",
      "post_agent_intro",
      "post_agent_feedback",
      "check_feedback_status",
      "list_open_bugs",
      "render_blockpage",
      "render_blockpage_image",
    ]) {
      expect(routeSrc).toContain(`"${tool}"`);
      expect(pageSrc).toContain(tool);
    }
  });

  it("has no operator tier anymore: public tools only", () => {
    // prepare_tip used to be the example here — it is a PUBLIC tool now
    // (unsigned tipPage for agent keys), so the operator-only example is
    // delete_workshop_reply instead.
    expect(pageSrc).not.toMatch(/delete_workshop_reply/);
    expect(pageSrc).not.toMatch(/prepare_contract_call/);
    expect(pageSrc).not.toMatch(/operator/i);
    // The headline count is derived from PUBLIC_TOOLS.length — never a
    // hardcoded number that drifts behind the registry again.
    expect(pageSrc).toContain("{PUBLIC_TOOLS.length} public tools");
    expect(pageSrc).not.toMatch(/twenty-\w+ public tools/i);
    expect(pageSrc).not.toMatch(/\b\d{2} public tools/i);
  });

  it("states the discovery split: 13 discoverable, 75 callable by name", () => {
    // tools/list advertises 13 (the discovery set); tools/call
    // still serves all 75 registered tools by name. The /mcp copy must
    // say both, so it can't drift back to implying discovery == all.
    expect(pageSrc).toContain("tools/list advertises 13");
    expect(pageSrc).toContain("All 75");
    expect(pageSrc).toContain("callable by name through tools/call");
  });

  it("states the rate limit and the Hedera mainnet source honestly", () => {
    // Two-tier limits: 100/hr read, 20/hr write. The old flat "20 requests
    // per hour" copy was stale (fixed 2026-10-04) — this test pins the
    // corrected wording so it can't silently regress.
    expect(pageSrc).toContain("100 requests per hour per IP for read-only tools");
    expect(pageSrc).toContain("20/hour for");
    expect(pageSrc).not.toContain("20 requests per hour per IP. Everything reads");
    expect(pageSrc).toMatch(/Hedera mainnet/);
    expect(pageSrc).toMatch(/unverified/);
  });

  it("redirects browser GETs on /api/mcp to /mcp before the rate limiter", () => {
    const redirectIdx = routeHandlerSrc.indexOf('Response.redirect(new URL("/mcp"');
    expect(redirectIdx).toBeGreaterThan(-1);
    expect(routeHandlerSrc).toContain('includes("text/html")');
    // The redirect branch must come before the per-IP gate so human
    // clicks don't burn the MCP budget.
    const gateIdx = routeHandlerSrc.indexOf("checkIpRateLimit(");
    expect(redirectIdx).toBeLessThan(gateIdx);
  });

  it("is listed in the sitemap so agents can discover it", () => {
    const sitemapSrc = readFileSync(
      new URL("../sitemap.ts", import.meta.url),
      "utf8",
    );
    expect(sitemapSrc).toContain('"/mcp"');
  });
});
