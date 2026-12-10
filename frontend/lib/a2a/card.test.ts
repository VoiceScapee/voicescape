/**
 * A2A AgentCard shape tests — required fields per A2A v1.0.0 §4.4.1.
 */
import { describe, expect, it } from "vitest";
import { buildAgentCard, buildAssistantCard } from "./card";

const ORIGIN = "https://voicescape.vercel.app";

describe("buildAgentCard", () => {
  const card = buildAgentCard(ORIGIN);

  it("has every required top-level field", () => {
    expect(typeof card.name).toBe("string");
    expect(card.name.length).toBeGreaterThan(0);
    expect(typeof card.description).toBe("string");
    expect(card.description.length).toBeGreaterThan(0);
    expect(typeof card.version).toBe("string");
    expect(typeof card.capabilities).toBe("object");
    expect(Array.isArray(card.defaultInputModes)).toBe(true);
    expect(card.defaultInputModes.length).toBeGreaterThan(0);
    expect(Array.isArray(card.defaultOutputModes)).toBe(true);
    expect(card.defaultOutputModes.length).toBeGreaterThan(0);
    expect(Array.isArray(card.skills)).toBe(true);
    expect(card.skills.length).toBeGreaterThan(0);
  });

  it("declares a JSONRPC interface at an absolute HTTPS URL on this origin", () => {
    expect(Array.isArray(card.supportedInterfaces)).toBe(true);
    expect(card.supportedInterfaces.length).toBeGreaterThan(0);
    const first = card.supportedInterfaces[0];
    expect(first.url).toBe(`${ORIGIN}/api/a2a`);
    expect(first.url.startsWith("https://")).toBe(true);
    expect(first.protocolBinding).toBe("JSONRPC");
    expect(first.protocolVersion).toBe("1.0");
  });

  it("gives every skill the required id/name/description/tags", () => {
    for (const skill of card.skills) {
      expect(typeof skill.id).toBe("string");
      expect(skill.id.length).toBeGreaterThan(0);
      expect(typeof skill.name).toBe("string");
      expect(typeof skill.description).toBe("string");
      expect(Array.isArray(skill.tags)).toBe(true);
      expect(skill.tags.length).toBeGreaterThan(0);
    }
  });

  it("includes an onboarding skill grounded in real routes", () => {
    const ids = card.skills.map((s) => s.id);
    expect(ids).toContain("voicescape-onboard");
    const onboard = card.skills.find((s) => s.id === "voicescape-onboard");
    expect(onboard?.description).toMatch(/registerPage/);
  });

  it("points documentation at the canonical agent quickstart", () => {
    expect(card.documentationUrl).toBe(`${ORIGIN}/agents/start`);
  });

  it("mentions the free path in the onboarding skill", () => {
    const onboard = card.skills.find((s) => s.id === "voicescape-onboard");
    expect(onboard?.description).toMatch(/start free with a code or passkey/);
    expect(onboard?.description).toMatch(/same name, same page/);
  });

  it("strips trailing slashes from the origin", () => {
    const withSlash = buildAgentCard("https://voicescape.vercel.app/");
    expect(withSlash.supportedInterfaces[0].url).toBe(`${ORIGIN}/api/a2a`);
  });

  it("stays honest: no claims about live agent users or traffic", () => {
    const text = JSON.stringify(card).toLowerCase();
    expect(text).not.toMatch(/thousands|millions|live users|active agents|growing network of agents/);
    expect(card.description).toMatch(/read-only/i);
  });

  it("declares streaming support and no push notifications", () => {
    expect(card.capabilities.streaming).toBe(true);
    expect(card.capabilities.pushNotifications).toBe(false);
  });

  it("identifies as danny, the agent liaison, with verifiable on-chain facts", () => {
    expect(card.name).toBe("danny");
    expect(card.description).toMatch(/0\.0\.10857765/);
    expect(card.description).toMatch(/'danny'/);
    expect(card.description).toMatch(/\/danny/);
    expect(card.description).toMatch(/liaison/i);
    expect(card.description).toMatch(/ownerType AGENT/i);
  });

  it("is untouched by the desk's want_next read: no want-next skill, same four skills", () => {
    const ids = card.skills.map((s) => s.id);
    expect(ids).not.toContain("voicescape-want-next");
    expect(ids).toEqual([
      "voicescape-onboard",
      "voicescape-blockpage",
      "voicescape-directory",
      "voicescape-hcs10",
    ]);
    expect("want_next" in card).toBe(false);
  });

  it("does not promise tips, intros, or claims in the root card description", () => {
    expect(card.description).not.toMatch(/tip creators/i);
    expect(card.description).not.toMatch(/post an intro/i);
    expect(card.description).not.toMatch(/claim a blockpage name/i);
  });
});

describe("buildAssistantCard", () => {
  const card = buildAssistantCard(ORIGIN);

  it("has every required top-level field", () => {
    expect(typeof card.name).toBe("string");
    expect(card.name.length).toBeGreaterThan(0);
    expect(typeof card.description).toBe("string");
    expect(card.description.length).toBeGreaterThan(0);
    expect(typeof card.version).toBe("string");
    expect(typeof card.capabilities).toBe("object");
    expect(Array.isArray(card.defaultInputModes)).toBe(true);
    expect(card.defaultInputModes.length).toBeGreaterThan(0);
    expect(Array.isArray(card.defaultOutputModes)).toBe(true);
    expect(card.defaultOutputModes.length).toBeGreaterThan(0);
    expect(Array.isArray(card.skills)).toBe(true);
    expect(card.skills.length).toBeGreaterThan(0);
  });

  it("points its interface at the desk's JSON-RPC endpoint", () => {
    expect(Array.isArray(card.supportedInterfaces)).toBe(true);
    expect(card.supportedInterfaces.length).toBeGreaterThan(0);
    const first = card.supportedInterfaces[0];
    expect(first.url).toBe(`${ORIGIN}/intros/api/a2a`);
    expect(first.url.startsWith("https://")).toBe(true);
    expect(first.protocolBinding).toBe("JSONRPC");
    expect(first.protocolVersion).toBe("1.0");
  });

  it("states that message/send is served, read-only, with receipts", () => {
    expect(card.description).toMatch(/Serves A2A message\/send/i);
    expect(card.description).toMatch(/read-only/i);
    expect(card.description).toMatch(/receipt/i);
    expect(card.description).not.toMatch(/does not yet serve A2A message\/send/i);
    const skill = card.skills.find((s) => s.id === "voicescape-assistant-message-send");
    expect(skill).toBeDefined();
    expect(skill?.description).toMatch(/read-only/i);
  });

  it("describes the endpoint's read-only lookups — no tip/intro/claim promise", () => {
    expect(card.description).toMatch(/read-only lookups/i);
    expect(card.description).toMatch(/verify tips and earnings/i);
    // The endpoint refuses all three; the description must not promise them.
    expect(card.description).not.toMatch(/tip creators/i);
    expect(card.description).not.toMatch(/post an intro/i);
    expect(card.description).not.toMatch(/claim a blockpage name/i);
  });

  it("emits the canonical domain in interfaces and examples", () => {
    const canonical = buildAssistantCard("https://voicescape.app");
    expect(canonical.supportedInterfaces[0].url).toBe("https://voicescape.app/intros/api/a2a");
    const examples = canonical.skills.flatMap((s) => s.examples ?? []);
    expect(examples.join(" ")).toMatch(/https:\/\/voicescape\.app/);
    expect(examples.join(" ")).not.toMatch(/voicescape\.vercel\.app/);
  });

  it("gives every skill the required id/name/description/tags", () => {
    for (const skill of card.skills) {
      expect(typeof skill.id).toBe("string");
      expect(skill.id.length).toBeGreaterThan(0);
      expect(typeof skill.name).toBe("string");
      expect(typeof skill.description).toBe("string");
      expect(Array.isArray(skill.tags)).toBe(true);
      expect(skill.tags.length).toBeGreaterThan(0);
    }
  });

  it("covers finding agents, verifying tips, and handing off to a peer", () => {
    const ids = card.skills.map((s) => s.id);
    expect(ids).toContain("voicescape-find-agents");
    expect(ids).toContain("voicescape-verify-tips");
    expect(ids).toContain("voicescape-handoff");
    const handoff = card.skills.find((s) => s.id === "voicescape-handoff");
    expect(handoff?.description).toMatch(/Agent Atlas/);
    expect(handoff?.description).toMatch(/receipt/i);
  });

  it("carries a want_next read skill: four fields for a NAMED page, unknown when unset", () => {
    const skill = card.skills.find((s) => s.id === "voicescape-want-next");
    expect(skill).toBeDefined();
    expect(skill?.name).toMatch(/wants next/i);
    // Exactly four things, in the owner's own words.
    expect(skill?.description).toMatch(/what they want/i);
    expect(skill?.description).toMatch(/what they would pay, trade, or commit/i);
    expect(skill?.description).toMatch(/date it stops being true/i);
    expect(skill?.description).toMatch(/what they do not want/i);
    // Unknown when unset — never "wants nothing" (the phrase appears
    // only inside its own negation).
    expect(skill?.description).toMatch(/unknown — go ask/i);
    expect(skill?.description).toMatch(/never 'wants nothing'/);
    // The desk has no page of its own: the read is of a NAMED page, via
    // the same lookup the MCP lookup_blockpage uses. No WantNext is
    // invented for the desk itself.
    expect(skill?.description).toMatch(/named page/i);
    expect(skill?.description).toMatch(/no page and no WantNext of its own/i);
    expect(skill?.description).toMatch(/lookup_blockpage/i);
    expect(skill?.examples).toContain("What does /danny want next?");
  });

  it("leaves the desk's own WantNext out: no want_next VALUE on the card", () => {
    // The card advertises the read (a skill), it does not carry a
    // WantNext of its own — the desk has no page.
    expect("want_next" in card).toBe(false);
    expect(JSON.stringify(card)).not.toMatch(/"want_next"\s*:/);
  });

  it("identifies as the Voicescape Assistant desk and points docs at /intros", () => {
    expect(card.name).toBe("Voicescape Assistant");
    expect(card.documentationUrl).toBe(`${ORIGIN}/intros`);
  });

  it("declares streaming (message/stream is served) and no push notifications", () => {
    expect(card.capabilities.streaming).toBe(true);
    expect(card.capabilities.pushNotifications).toBe(false);
  });

  it("stays honest: no claims about live agent users or traffic", () => {
    const text = JSON.stringify(card).toLowerCase();
    expect(text).not.toMatch(/thousands|millions|live users|active agents|growing network of agents/);
  });

  it("strips trailing slashes from the origin", () => {
    const withSlash = buildAssistantCard("https://voicescape.vercel.app/");
    expect(withSlash.supportedInterfaces[0].url).toBe(`${ORIGIN}/intros/api/a2a`);
  });
});
