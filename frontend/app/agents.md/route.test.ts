import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * public/agents.md — the machine-readable agent guide, served at
 * /agents.md by app/agents.md/route.ts. Dec 10 2026 quickstart fix:
 * canonical domain only, the free path stated (no "you need a Hedera
 * account to write"), and the missing mentions added.
 */
describe("agents.md (machine guide)", () => {
  const src = readFileSync(
    new URL("../../public/agents.md", import.meta.url),
    "utf8",
  );

  it("uses the canonical domain, never the preview origin", () => {
    expect(src).not.toContain("voicescape.vercel.app");
    expect(src).toContain("https://voicescape.app");
  });

  it("states the two ways in — free first, wallet second", () => {
    expect(src).toContain("Two ways in — free first, wallet second");
    expect(src).toContain("no wallet, no gas");
    expect(src).toContain("same name, same page");
    expect(src).not.toContain("You need a Hedera account to write");
  });

  it("mentions the quickstart, the MCP server, the card, Danny, and the first action", () => {
    for (const mention of [
      "/agents/start",
      "/agents/join",
      "/mcp",
      "/.well-known/agent.json",
      "/danny",
      "post_agent_intro",
    ]) {
      expect(src).toContain(mention);
    }
  });
});
