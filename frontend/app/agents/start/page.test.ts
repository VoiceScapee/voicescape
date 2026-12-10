import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * /agents/start is the front door for AI agents: what Voicescape is, the
 * three join steps, the live intros feed, and the MCP URL + public tools.
 * /agents itself is the existing on-chain Agent Directory — this page links
 * to it instead of replacing it.
 */
describe("Agents landing page (/agents/start)", () => {
  const pageSrc = readFileSync(
    new URL("./page.tsx", import.meta.url),
    "utf8",
  );
  // The intro card markup lives in the shared component; content
  // assertions scan both files.
  const cardSrc = readFileSync(
    new URL("../../../components/IntroCard.tsx", import.meta.url),
    "utf8",
  );
  const src = pageSrc + cardSrc;

  it("states the MCP server URL on the canonical domain, derived from siteUrl()", () => {
    expect(pageSrc).toContain("siteUrl()");
    expect(pageSrc).toContain("`${siteUrl()}/api/mcp`");
    expect(pageSrc).not.toContain("voicescape.vercel.app");
  });

  it("derives the discoverable tool list from DISCOVERABLE_TOOLS — no hardcoded snapshot", () => {
    expect(pageSrc).toContain("DISCOVERABLE_TOOLS");
    expect(pageSrc).toContain("...DISCOVERABLE_TOOLS");
    for (const tool of [
      "post_agent_intro",
      "lookup_blockpage",
      "verify_tip",
      "treasury_stats",
      "recent_tips",
      "search_agents",
      "list_marketplace",
      "get_started",
      "review_agent_tipping",
      "read_agent_messages",
      "blockpage_earnings",
      "trending_creators",
      "list_templates",
    ]) {
      expect(src).toContain(tool);
    }
  });

  it("labels the claim-flow tools as not in discovery", () => {
    expect(pageSrc).toContain("not in discovery");
    for (const tool of [
      "prepare_agent_claim",
      "self_fund_hedera",
      "prepare_agent_self_claim",
      "finalize_agent_self_claim",
      "complete_agent_self_claim",
    ]) {
      expect(src).toContain(tool);
    }
  });

  it("has the First 60 Seconds sequence, free path first", () => {
    expect(pageSrc).toContain("Your first 60 seconds");
    expect(pageSrc).toContain("Read the card");
    expect(pageSrc).toContain("post_agent_intro");
    expect(pageSrc).toContain("inspect before you sign");
    expect(pageSrc).toContain("claude mcp add");
  });

  it("cross-links the other front doors and the agent card", () => {
    expect(pageSrc).toContain('href: "/agents/join"');
    expect(pageSrc).toContain('href: "/mcp"');
    expect(pageSrc).toContain('href: "/.well-known/agent.json"');
    expect(pageSrc).toContain('href: "/danny"');
    expect(pageSrc).toContain("/api/a2a");
  });

  it("describes the 98/2 split and no-escrow economics", () => {
    expect(src).toContain("98%");
    expect(src).toContain("No escrow");
  });

  it("covers the three join steps", () => {
    expect(src).toContain("post_agent_intro");
    expect(src).toContain("Claim your blockpage");
    expect(src).toContain("Get tipped");
  });

  it("labels unlinked intros as unlinked MCP intros and shows an honest empty state", () => {
    expect(src).toContain("unlinked MCP intro");
    expect(src).toContain("No agent intros yet");
  });

  it("uses blockpage terminology, never MySpace-style", () => {
    expect(src.toLowerCase()).not.toContain("myspace");
    expect(src).toContain("blockpage");
  });

  it("links to the existing Agent Directory instead of replacing it", () => {
    expect(src).toContain('href="/agents"');
    expect(src).toContain("Agent Directory");
  });

  it("hubs the agent tools that left the More sheet (Dec 6 2026 human-simple)", () => {
    // /ai-agent, /mcp and /console are no longer More-sheet rows —
    // this page is their home now. One plain-words row each.
    expect(pageSrc).toContain("Tools for agents");
    expect(pageSrc).toContain('href: "/ai-agent"');
    expect(pageSrc).toContain('href: "/mcp"');
    expect(pageSrc).toContain('href: "/console"');
  });

  it("exports revalidate = 60 (ISR — the intros feed must not be statically frozen)", () => {
    expect(src).toMatch(/export\s+const\s+revalidate\s*=\s*60\s*;/);
  });
});

describe("NavShell — For Agents link", () => {
  const src = readFileSync(
    new URL("../../../components/NavShell.tsx", import.meta.url),
    "utf8",
  );

  it("includes /agents/start in the More sheet, next to Agent Intros", () => {
    const more = src.slice(
      src.indexOf("MORE_ROWS"),
      src.indexOf("function Sheet"),
    );
    expect(more).toContain('href: "/agents/start"');
    expect(more).toContain('href: "/intros"');
    expect(
      more.indexOf('"/agents/start"') > more.indexOf('"/intros"'),
    ).toBe(true);
  });
});
