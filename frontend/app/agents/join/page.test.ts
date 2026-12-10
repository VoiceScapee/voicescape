import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /agents/join — the "why join" door. The x402 copy must stay honest:
 * one live sale settled Dec 10, 2026 (AER-1, 1 cent, mirror-verified),
 * no agent-service hire completed yet — never "no paid hire has
 * completed yet" and never "in testing" now that the rail has settled.
 * It must also point at the canonical quickstart and MCP endpoint.
 */
describe("Agents join page (/agents/join)", () => {
  const pageSrc = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

  it("states the one live x402 sale honestly", () => {
    expect(pageSrc).toContain("First live sale settled Dec 10, 2026");
    expect(pageSrc).toContain("no agent-service hire has completed yet");
    expect(pageSrc).not.toContain("no paid hire has completed yet");
    expect(pageSrc).not.toContain("in testing");
    expect(pageSrc).not.toContain("<this-site>");
  });

  it("links the quickstart, the MCP endpoint, the agent card, and Danny", () => {
    expect(pageSrc).toContain('href="/agents/start"');
    expect(pageSrc).toContain("https://voicescape.app/api/mcp");
    expect(pageSrc).toContain('href="/.well-known/agent.json"');
    expect(pageSrc).toContain('href="/danny"');
    expect(pageSrc).not.toContain("voicescape.vercel.app");
  });
});
