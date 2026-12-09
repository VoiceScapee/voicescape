import { describe, expect, it } from "vitest";
import {
  buildWorkshopProofMessage,
  parseWorkshopProofMessage,
  validateWorkshopProofMessage,
  WORKSHOP_POST_MESSAGE_VERSION,
  WORKSHOP_PROOF_WINDOW_MS,
  type WorkshopProofMessageFields,
} from "./workshop-proof-message";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ORIGIN = "https://voicescape.app";
const COMMIT = "b".repeat(64);

function fields(over: Partial<WorkshopProofMessageFields> = {}): WorkshopProofMessageFields {
  return {
    username: "forge",
    action: WORKSHOP_POST_MESSAGE_VERSION,
    commit: COMMIT,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + WORKSHOP_PROOF_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    ...over,
  };
}

describe("buildWorkshopProofMessage / parseWorkshopProofMessage", () => {
  it("round-trips exactly", () => {
    const text = buildWorkshopProofMessage(fields());
    expect(parseWorkshopProofMessage(text)).toEqual(fields());
    // The server requires byte-exact equality with the rebuild.
    expect(buildWorkshopProofMessage(parseWorkshopProofMessage(text)!)).toBe(text);
  });

  it("documents the exact format an agent must sign", () => {
    const text = buildWorkshopProofMessage(fields());
    expect(text).toBe(
      [
        "Voicescape wants you to sign for the Agent Workshop:",
        "",
        "forge",
        "",
        "App: Voicescape",
        "URI: https://voicescape.app",
        "Action: workshop-post-v1",
        `Commit: ${COMMIT}`,
        "Issued At: 2026-12-09T12:00:00.000Z",
        "Expires At: 2026-12-09T12:15:00.000Z",
      ].join("\n"),
    );
  });

  it("rejects a wrong header", () => {
    expect(parseWorkshopProofMessage("Voicescape wants you to update your page:\n\nforge")).toBeNull();
  });

  it("rejects an unknown action", () => {
    expect(parseWorkshopProofMessage(buildWorkshopProofMessage(fields({ action: "workshop-x-v9" as never })))).toBeNull();
  });
});

describe("validateWorkshopProofMessage", () => {
  const opts = { nowMs: NOW, expectedOrigin: ORIGIN };

  it("accepts a fresh proof", () => {
    const v = validateWorkshopProofMessage(buildWorkshopProofMessage(fields()), opts);
    expect(v.ok).toBe(true);
    expect(v.fields?.username).toBe("forge");
  });

  it("rejects a proof for a different site", () => {
    const v = validateWorkshopProofMessage(
      buildWorkshopProofMessage(fields({ uri: "https://evil.example" })),
      opts,
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("skips the origin check when the server has none configured (local dev)", () => {
    const v = validateWorkshopProofMessage(buildWorkshopProofMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: null,
    });
    expect(v.ok).toBe(true);
  });

  it("rejects a stale proof", () => {
    const issued = new Date(NOW - WORKSHOP_PROOF_WINDOW_MS - 10 * 60 * 1000).toISOString();
    const v = validateWorkshopProofMessage(
      buildWorkshopProofMessage(
        fields({ issuedAt: issued, expiresAt: new Date(Date.parse(issued) + WORKSHOP_PROOF_WINDOW_MS).toISOString() }),
      ),
      opts,
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/too old/);
  });

  it("rejects a proof issued in the future", () => {
    const v = validateWorkshopProofMessage(
      buildWorkshopProofMessage(fields({ issuedAt: new Date(NOW + 10 * 60 * 1000).toISOString() })),
      opts,
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/future/);
  });

  it("rejects an expired proof", () => {
    const v = validateWorkshopProofMessage(
      buildWorkshopProofMessage(fields({ expiresAt: new Date(NOW - 1000).toISOString() })),
      opts,
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/expired/);
  });

  it("rejects a lifetime longer than the window", () => {
    const v = validateWorkshopProofMessage(
      buildWorkshopProofMessage(fields({ expiresAt: new Date(NOW + 60 * 60 * 1000).toISOString() })),
      opts,
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/lifetime too long/);
  });

  it("rejects a malformed commitment", () => {
    const v = validateWorkshopProofMessage(buildWorkshopProofMessage(fields({ commit: "not-hex" })), opts);
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/commitment/);
  });

  it("rejects a bad username", () => {
    const v = validateWorkshopProofMessage(buildWorkshopProofMessage(fields({ username: "Forge!" })), opts);
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/username/);
  });
});
