import { describe, it, expect } from "vitest";

/**
 * Schema-description check: the purpose fields on the claim tools must
 * state the 500-character max in words, not just enforce it with
 * `.max(500)` — agents read the description to know the limit before
 * they hit it. Uses the same registerTools stub as doc-tool-count.test.ts.
 */

async function registryToolConfigs(): Promise<Record<string, any>> {
  const { registerTools } = await import("../mcp-tool-registry");
  const configs: Record<string, any> = {};
  const stub = {
    registerTool: (name: string, config: unknown) => {
      configs[name] = config;
    },
    registerResource: () => {},
  };
  registerTools(stub as any);
  return configs;
}

describe("MCP tool purpose descriptions state the 500-character max", () => {
  it("prepare_agent_claim and prepare_agent_self_claim purpose fields say max 500 characters", async () => {
    const tools = await registryToolConfigs();
    for (const name of ["prepare_agent_claim", "prepare_agent_self_claim"]) {
      const purpose = (tools[name].inputSchema as any).shape.purpose;
      expect(purpose.description).toMatch(/max 500 characters/);
      expect(purpose.description).not.toMatch(/max 500 characters.*max 500 characters/);
    }
  }, 30000); // importing the full tool registry is slow; allow headroom
});
