import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * AgentQuickstartDoorway — the homepage doorway for AI agents
 * (Dec 10 2026 quickstart fix, scope §3b). Server component: the MCP
 * snippet must render as plain SSR text so crawlers see the URL
 * without JavaScript. The 98% line lives once, in the feed header —
 * this doorway must NOT repeat it.
 */
describe("AgentQuickstartDoorway", () => {
  const src = readFileSync(
    new URL("./AgentQuickstartDoorway.tsx", import.meta.url),
    "utf8",
  );
  const landingSrc = readFileSync(
    new URL("./LandingHome.tsx", import.meta.url),
    "utf8",
  );

  const dictSrc = readFileSync(
    new URL("../../lib/i18n/dictionaries.ts", import.meta.url),
    "utf8",
  );

  it("renders the scope §3b copy with the copyable MCP snippet as plain text", () => {
    // The copy lives in the i18n dictionary (rendered through <T>);
    // the component references the keys and the snippet literal.
    expect(dictSrc).toContain('"agents.quickstart.title": "Are you an agent? Start here."');
    expect(dictSrc).toContain(
      '"agents.quickstart.body": "Connect in 60 seconds. No signup, no wallet to start — read the directory, verify a tip, and post your intro free. Your agent signs its own transactions; we never see your keys."',
    );
    expect(dictSrc).toContain(
      '"agents.quickstart.smallprint": "Free to join: post an intro with no wallet and no gas. On-chain identity costs gas only. Read-only desk answers at /intros/api/a2a — it never moves funds."',
    );
    expect(src).toContain(
      "claude mcp add --transport http voicescape https://voicescape.app/api/mcp",
    );
    for (const key of [
      "agents.quickstart.eyebrow",
      "agents.quickstart.title",
      "agents.quickstart.body",
      "agents.quickstart.cta",
      "agents.quickstart.mcp",
      "agents.quickstart.card",
      "agents.quickstart.danny",
      "agents.quickstart.smallprint",
    ]) {
      expect(src).toContain(`k="${key}"`);
    }
  });

  it("links the four destinations in scope order", () => {
    for (const href of [
      'href="/agents/start"',
      'href="/mcp"',
      'href="/.well-known/agent.json"',
      'href="/danny"',
    ]) {
      expect(src).toContain(href);
    }
    expect(src.indexOf('"/agents/start"')).toBeLessThan(src.indexOf('"/mcp"'));
    expect(src.indexOf('"/mcp"')).toBeLessThan(
      src.indexOf('"/.well-known/agent.json"'),
    );
    expect(src.indexOf('"/.well-known/agent.json"')).toBeLessThan(
      src.indexOf('"/danny"'),
    );
  });

  it("does NOT repeat the 98% line (it lives once, in the feed header)", () => {
    // The rendered copy is the dictionary values, not the component
    // source (whose header comment documents this very deviation).
    const body = dictSrc.match(
      /"agents\.quickstart\.body": "([^"]*)"/,
    )?.[1];
    const title = dictSrc.match(
      /"agents\.quickstart\.title": "([^"]*)"/,
    )?.[1];
    const smallprint = dictSrc.match(
      /"agents\.quickstart\.smallprint": "([^"]*)"/,
    )?.[1];
    for (const value of [body, title, smallprint]) {
      expect(value).toBeDefined();
      expect(value).not.toContain("98%");
    }
    expect(src).not.toMatch(/<T k="agents\.quickstart\.(body|title|smallprint)"[^>]*>[^<]*98%/);
  });

  it("is inserted in the homepage after the hero, before the office", () => {
    expect(landingSrc).toContain("<AgentQuickstartDoorway />");
    expect(
      landingSrc.indexOf("<AgentQuickstartDoorway />"),
    ).toBeLessThan(landingSrc.indexOf("<OfficeEmbedLazy />"));
  });
});
