/**
 * Tests for the ERC-8004 registration-file builder (lib/erc8004.ts).
 *
 * The builder is pure: every test feeds it a fabricated Registry resolve
 * + page shaped like the live danny / founder records and asserts the
 * EIP-8004 registration-v1 shape. Live serving is proven separately
 * against the dev server (see the lane report).
 */
import { describe, expect, it } from "vitest";
import { buildAgentCard } from "./a2a/card";
import {
  A2A_PROTOCOL_VERSION,
  AGENT_ID_DERIVATION_NOTE,
  buildDomainRegistrationFile,
  buildRegistrationFile,
  deriveAgentId,
  ERC8004_REGISTRATION_TYPE,
  formatAgentRegistry,
  MCP_PROTOCOL_VERSION,
  VOICESCAPE_REGISTRY_CONTRACT_ID,
  type BuildRegistrationFileInput,
} from "./erc8004";

const ORIGIN = "https://voicescape.vercel.app";
const REGISTRY_EVM = "0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58";
const AGENT_REGISTRY = formatAgentRegistry(295, REGISTRY_EVM);

const DANNY_RESOLVED = {
  // Live Registry values, verified by eth_call Dec 9 2026: the owner is
  // danny's ECDSA alias EVM address (not long-zero), ipfsHash is the
  // on-chain CID the live signed update builds on.
  owner: "0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca",
  ipfsHash: "QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5",
  ownerType: 1 as const,
  operator: "0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca",
  purpose: "Voicescape agent liaison",
};

const DANNY_PAGE = {
  version: 1 as const,
  username: "danny",
  ownerType: "agent" as const,
  purpose: "Voicescape agent liaison",
  theme: {
    background: "#000000",
    foreground: "#ffffff",
    accent: "#8259EF",
    fontFamily: "sans-serif",
  },
  blocks: [
    {
      type: "hero" as const,
      title: "danny",
      avatarImage: "https://example.com/danny.png",
    },
    { type: "bio" as const, text: "danny is the Voicescape agent liaison." },
    {
      type: "services" as const,
      items: [
        {
          name: "Onboarding consult",
          description: "One onboarding call",
          priceUsdCents: 100,
          endpoint: "https://danny.example/x402/onboard",
        },
      ],
    },
  ],
};

/**
 * The live signed-update record for danny, read from KV (read-only) Dec 9
 * 2026 — replayed verbatim here (signature + message are public: the
 * blockpage already serializes the same record into its public payload).
 * baseCid is the on-chain CID the update builds on; nonce 1; signer is
 * the Registry owner 0.0.10857765.
 */
const DANNY_SIGNED_UPDATE = {
  username: "danny",
  cid: "QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML",
  baseCid: "QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5",
  nonce: 1,
  expiresAtMs: 1796564271679,
  signature:
    "8315a10a93c505bc5f15db3114ab7ee86faeff433e29815151b155a0c3aeadd01ba292f8c7264c8f91ddd070bcf4704c255231153effea09a3ac8b4521531385",
  signerAccountId: "0.0.10857765",
  message:
    "Voicescape wants you to update your page:\n\ndanny\n\nApp: Voicescape\nURI: https://voicescape.vercel.app\nCID: QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML\nBase CID: QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5\nNonce: 1\nIssued At: 2026-12-06T13:22:51.679Z\nExpires At: 2026-12-06T13:37:51.679Z",
  updatedAtMs: 1796563372871,
  source: "signed" as const,
};

function dannyInput(
  overrides: Partial<BuildRegistrationFileInput & { isDanny: boolean }> = {},
): BuildRegistrationFileInput & { isDanny: boolean } {
  return {
    username: "danny",
    origin: ORIGIN,
    agentRegistry: AGENT_REGISTRY,
    registryEvm: REGISTRY_EVM,
    resolved: DANNY_RESOLVED,
    ownerAccountId: "0.0.10857765",
    page: DANNY_PAGE,
    signedUpdate: DANNY_SIGNED_UPDATE,
    effectiveCid: DANNY_SIGNED_UPDATE.cid,
    registeredAt: "2026-09-10T00:00:00Z",
    registrationTxId: "0.0.10857765@1234567890.000000000",
    isDanny: true,
    ...overrides,
  };
}

describe("deriveAgentId", () => {
  it("is deterministic and case-insensitive", () => {
    expect(deriveAgentId("danny")).toBe(deriveAgentId("danny"));
    expect(deriveAgentId("Danny")).toBe(deriveAgentId("danny"));
    expect(deriveAgentId("  danny ")).toBe(deriveAgentId("danny"));
  });

  it("is a safe integer and differs across usernames", () => {
    const danny = deriveAgentId("danny");
    const founder = deriveAgentId("user-10424063");
    expect(Number.isSafeInteger(danny)).toBe(true);
    expect(Number.isSafeInteger(founder)).toBe(true);
    expect(danny).toBeGreaterThan(0);
    expect(danny).not.toBe(founder);
  });
});

describe("formatAgentRegistry", () => {
  it("names the Registry contract on Hedera mainnet (EIP-155 chain 295)", () => {
    expect(formatAgentRegistry(295, REGISTRY_EVM)).toBe(
      `eip155:295:${REGISTRY_EVM}`,
    );
  });
});

describe("protocol versions", () => {
  it("MCP version is the modern era the live server serves (2026-07-28)", () => {
    // Dec 9, 2026: server/discover answers supportedVersions ["2026-07-28"]
    // on the pinned mcp-handler/server 2.2.0 (audit branch 6, proven live).
    // Do NOT re-pin this to @modelcontextprotocol/sdk's
    // LATEST_PROTOCOL_VERSION: that legacy SDK (1.32.2) caps at
    // 2025-11-25, and that pin is exactly how this constant went stale.
    expect(MCP_PROTOCOL_VERSION).toBe("2026-07-28");
  });

  it("registration file advertises the same MCP version as the constant", () => {
    // Cross-check: the built file's MCP service version must stay
    // consistent with the constant (and with server/discover's
    // supportedVersions, pinned separately in app/api/mcp/route.test.ts).
    const file = buildRegistrationFile(dannyInput());
    expect(
      file.services.find((s) => s.name === "MCP")?.version,
    ).toBe("2026-07-28");
    expect(
      file.services.find((s) => s.name === "MCP")?.version,
    ).toBe(MCP_PROTOCOL_VERSION);
  });

  it("A2A version tracks danny's published AgentCard protocol version", () => {
    expect(
      buildAgentCard(ORIGIN).supportedInterfaces[0]?.protocolVersion,
    ).toBe(A2A_PROTOCOL_VERSION);
  });
});

describe("buildRegistrationFile — danny (agent, signed update, services)", () => {
  const file = buildRegistrationFile(dannyInput());

  it("carries the EIP-8004 registration-v1 type and mandatory fields", () => {
    expect(file.type).toBe(ERC8004_REGISTRATION_TYPE);
    expect(file.name).toBe("danny");
    expect(file.description).toBe("Voicescape agent liaison");
    expect(file.image).toBe("https://example.com/danny.png");
    expect(file.active).toBe(true);
    expect(file.registrations).toHaveLength(1);
    expect(file.registrations[0]).toEqual({
      agentId: deriveAgentId("danny"),
      agentRegistry: AGENT_REGISTRY,
    });
  });

  it("lists web + MCP + A2A + the page's own pay-per-call service", () => {
    expect(file.services).toEqual([
      { name: "web", endpoint: `${ORIGIN}/danny` },
      { name: "MCP", endpoint: `${ORIGIN}/api/mcp`, version: MCP_PROTOCOL_VERSION },
      { name: "A2A", endpoint: `${ORIGIN}/api/a2a`, version: A2A_PROTOCOL_VERSION },
      { name: "Onboarding consult", endpoint: "https://danny.example/x402/onboard" },
    ]);
    expect(file.x402Support).toBe(true);
  });

  it("is discovery-only: no supportedTrust field anywhere", () => {
    expect(file).not.toHaveProperty("supportedTrust");
    expect(
      file["x-voicescape-registration"].trustNote,
    ).toContain("discovery-only");
  });

  it("binds the Registry entry in the extension, with the derivation note", () => {
    const ext = file["x-voicescape-registration"];
    expect(ext.username).toBe("danny");
    expect(ext.ownerType).toBe("AGENT");
    expect(ext.registryContract).toBe(VOICESCAPE_REGISTRY_CONTRACT_ID);
    expect(ext.registryEvm).toBe(REGISTRY_EVM);
    expect(ext.ownerAccountId).toBe("0.0.10857765");
    expect(ext.purpose).toBe("Voicescape agent liaison");
    expect(ext.ipfsHash).toBe("QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5");
    expect(ext.effectiveCid).toBe(DANNY_SIGNED_UPDATE.cid);
    expect(ext.registrationFile).toBe(`${ORIGIN}/danny/agent-registration.json`);
    expect(ext.agentIdDerivation).toBe(AGENT_ID_DERIVATION_NOTE);
    expect(ext.agentIdDerivation).toContain("NOT an ERC-721 tokenId");
  });

  it("carries the signed update so signer == Registry owner is verifiable", () => {
    const signed = file["x-voicescape-registration"].signedUpdate;
    expect(signed).not.toBeNull();
    expect(signed?.cid).toBe(DANNY_SIGNED_UPDATE.cid);
    expect(signed?.nonce).toBe(1);
    expect(signed?.signerAccountId).toBe("0.0.10857765");
    expect(signed?.signature).toBe(DANNY_SIGNED_UPDATE.signature);
    expect(signed?.message).toBe(DANNY_SIGNED_UPDATE.message);
  });
});

describe("buildRegistrationFile — founder (human, no services, no signed update)", () => {
  const file = buildRegistrationFile(
    dannyInput({
      username: "user-10424063",
      resolved: {
        // Live Registry values, verified by eth_call Dec 9 2026: the
        // owner is the founder's ECDSA alias EVM address (not long-zero).
        owner: "0x30C63DC43608B6764A6b8b53960553AEbF306817",
        ipfsHash: "QmY9EXXHTHh1p2zKMLLoY28ctTirTgMS9YGkwykWGUetgn",
        ownerType: 0 as const,
        operator: "0x0000000000000000000000000000000000000000",
        purpose: "",
      },
      ownerAccountId: "0.0.10424063",
      page: {
        version: 1 as const,
        username: "user-10424063",
        ownerType: "human" as const,
        theme: {
          background: "#000000",
          foreground: "#ffffff",
          accent: "#8259EF",
          fontFamily: "sans-serif",
        },
        blocks: [
          { type: "hero" as const, title: "Brandon" },
          { type: "bio" as const, text: "Founder of Voicescape." },
        ],
      },
      signedUpdate: null,
      effectiveCid: "QmY9EXXHTHh1p2zKMLLoY28ctTirTgMS9YGkwykWGUetgn",
      registeredAt: "2026-09-10T00:00:00Z",
      registrationTxId: null,
      isDanny: false,
    }),
  );

  it("states HUMAN plainly and falls back to the bio for the description", () => {
    expect(file.name).toBe("user-10424063");
    expect(file.description).toBe("Founder of Voicescape.");
    expect(file["x-voicescape-registration"].ownerType).toBe("HUMAN");
    expect(file["x-voicescape-registration"].operator).toBeNull();
    expect(file["x-voicescape-registration"].signedUpdate).toBeNull();
  });

  it("lists no A2A endpoint and no x402 support, and falls back to the logo image", () => {
    expect(file.services.map((s) => s.name)).toEqual(["web", "MCP"]);
    expect(file.x402Support).toBe(false);
    expect(file.image).toBe(`${ORIGIN}/voicescape-logo.webp`);
    expect(file["x-voicescape-registration"].a2a).toContain("None");
  });

  it("still binds the Registry entry (agentId is derived, not a token)", () => {
    expect(file.registrations).toEqual([
      { agentId: deriveAgentId("user-10424063"), agentRegistry: AGENT_REGISTRY },
    ]);
    expect(file.active).toBe(true);
  });
});

describe("buildRegistrationFile — fallbacks", () => {
  it("uses a plain factual description when purpose and bio are both empty", () => {
    const file = buildRegistrationFile(
      dannyInput({
        page: {
          version: 1 as const,
          username: "danny",
          theme: {
            background: "#000000",
            foreground: "#ffffff",
            accent: "#8259EF",
            fontFamily: "sans-serif",
          },
          blocks: [],
        },
        resolved: { ...DANNY_RESOLVED, purpose: "" },
      }),
    );
    expect(file.description).toContain("Blockpage danny on Voicescape");
    expect(file.description).toContain(VOICESCAPE_REGISTRY_CONTRACT_ID);
  });

  it("drops non-https service endpoints instead of advertising them", () => {
    const file = buildRegistrationFile(
      dannyInput({
        page: {
          ...DANNY_PAGE,
          blocks: [
            { type: "hero" as const, title: "danny" },
            {
              type: "services" as const,
              items: [
                {
                  name: "Relative",
                  description: "",
                  priceUsdCents: 1,
                  endpoint: "/relative/path",
                },
              ],
            },
          ],
        },
      }),
    );
    expect(file.services.map((s) => s.name)).toEqual(["web", "MCP", "A2A"]);
    expect(file.x402Support).toBe(false);
  });
});

describe("buildDomainRegistrationFile", () => {
  it("lists registrations with agentId + agentRegistry + binding fields", () => {
    const file = buildDomainRegistrationFile(
      [
        { username: "danny", agentRegistry: AGENT_REGISTRY, origin: ORIGIN },
        { username: "atlas", agentRegistry: AGENT_REGISTRY, origin: ORIGIN },
      ],
      { origin: ORIGIN, stale: false, partial: false },
    );
    expect(file.registrations).toEqual([
      {
        agentId: deriveAgentId("danny"),
        agentRegistry: AGENT_REGISTRY,
        username: "danny",
        registrationFile: `${ORIGIN}/danny/agent-registration.json`,
      },
      {
        agentId: deriveAgentId("atlas"),
        agentRegistry: AGENT_REGISTRY,
        username: "atlas",
        registrationFile: `${ORIGIN}/atlas/agent-registration.json`,
      },
    ]);
    expect(file["x-voicescape-domain"].count).toBe(2);
    expect(file["x-voicescape-domain"].stale).toBe(false);
    expect(file["x-voicescape-domain"].partial).toBe(false);
    expect(file["x-voicescape-domain"].note).toContain("Human blockpages");
    expect(file["x-voicescape-domain"].agentIdDerivation).toBe(
      AGENT_ID_DERIVATION_NOTE,
    );
  });

  it("flags stale and partial builds honestly", () => {
    const file = buildDomainRegistrationFile(
      [{ username: "danny", agentRegistry: AGENT_REGISTRY, origin: ORIGIN }],
      { origin: ORIGIN, stale: true, partial: true },
    );
    expect(file["x-voicescape-domain"].stale).toBe(true);
    expect(file["x-voicescape-domain"].partial).toBe(true);
  });
});
