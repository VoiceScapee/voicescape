import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("rails copy cleanup", () => {
  it("two settlement rails, Squid funding route only", () => {
    const src = read("./server/x402-facilitator.ts");
    expect(src).toContain("Two settlement rails");
    expect(src).toContain("Squid is the separate funding route");
    expect(src).not.toContain("Squid/Axelar cross-chain routing-to-HBAR path as its own method");
  });
  it("no EVM-USDC payout promise in hire/Buddy copy", () => {
    const hire = read("../app/agents/hire/HireAgentsClient.tsx");
    const buddy = read("../app/api/agent/chat/guardrails.ts");
    expect(hire).toContain("EVM-USDC seller payout is not live");
    expect(buddy).toContain("EVM-USDC seller payout is not live");
    expect(hire).not.toContain("payment rails (HBAR or USDC)");
  });
  it("canonical domain on key user surfaces", () => {
    for (const p of ["../app/ai-agent/page.tsx", "../app/embed/page.tsx", "../app/explore/page.tsx", "./liaison-knowledge.ts"]) {
      expect(read(p)).not.toContain("voicescape.vercel.app");
    }
  });
});
