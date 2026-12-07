/**
 * GET /intros/.well-known/agent-card.json route test: the help desk's A2A
 * card is served at its own well-known path, distinct from danny's card
 * at the domain root.
 */
import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /intros/.well-known/agent-card.json", () => {
  it("serves the Voicescape Assistant card", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const card = await res.json();
    expect(card.name).toBe("Voicescape Assistant");
    expect(card.supportedInterfaces[0].url).toMatch(/\/intros\/api\/a2a$/);
    expect(card.supportedInterfaces[0].protocolBinding).toBe("JSONRPC");
    expect(card.description).toMatch(/Serves A2A message\/send/i);
    expect(card.description).toMatch(/read-only/i);
    expect(card.skills.length).toBeGreaterThan(0);
  });
});
