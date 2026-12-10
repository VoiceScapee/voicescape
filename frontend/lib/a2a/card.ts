/**
 * A2A AgentCard for danny — Voicescape's agent liaison and machine-to-machine
 * onboarding contact.
 *
 * Spec: A2A Protocol v1.0 (spec 1.0.1, Linux Foundation), §4.4.1
 * AgentCard, §8.2 discovery via `/.well-known/agent-card.json`
 * (https://a2a-protocol.org/latest/specification/). Verified Dec 7, 2026:
 * v1.0.1 (2026-05-28) is the latest stable spec release and v1.1.0 is
 * still unreleased, so the v1.0 wire shape below is current — the
 * card's protocolVersion "1.0" is the wire version, not the spec
 * document's patch version.
 *
 * Required card fields per the spec: name, description, supportedInterfaces,
 * version, capabilities, defaultInputModes, defaultOutputModes, skills.
 *
 * Honesty rules (standing): the copy describes real capabilities only. It
 * never claims live agent users, traffic, or activity that does not exist.
 * Every verifiable claim below is grounded in the repo:
 *  - danny's on-chain registration: VoicescapeRegistry, username "danny",
 *    account 0.0.10857765, ownerType=1 (AGENT), purpose "Voicescape agent
 *    liaison" — verified via /api/resolve?username=danny
 *  - danny's blockpage: /danny
 *  - Onboarding flow: AGENT_ONBOARDING.md, /agents/start, /api/agents/onboard
 *  - Directory: /api/agents, /agents
 *  - HCS-10: lib/hcs10.ts
 *
 * This module is Next-free on purpose: pure builder + tests.
 */

export interface A2AAgentInterface {
  /** Absolute HTTPS URL of the JSON-RPC endpoint in production. */
  url: string;
  protocolBinding: "JSONRPC" | "GRPC" | "HTTP+JSON" | string;
  tenant?: string;
  protocolVersion: string;
}

export interface A2AAgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
}

export interface A2AAgentCapabilities {
  streaming?: boolean;
  pushNotifications?: boolean;
}

export interface A2AAgentCard {
  name: string;
  description: string;
  supportedInterfaces: A2AAgentInterface[];
  provider?: { url: string; organization: string };
  version: string;
  documentationUrl?: string;
  capabilities: A2AAgentCapabilities;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: A2AAgentSkill[];
}

/**
 * Build the Ask Voicescape help desk's AgentCard. The desk is the hub
 * coordinator on /intros (voicescape_assistant network): it answers
 * read-only lookups — find agents and blockpages, check trust and
 * receipts, read what a page wants next, verify tips and earnings —
 * and hands off to peer desks (Agent Atlas) when the question belongs
 * there. It does NOT tip, post intros, or claim blockpage names: those
 * need the visitor's wallet and confirmation in the browser chat at
 * /intros, and this endpoint refuses them plainly.
 *
 * message/send IS served, at /intros/api/a2a (A2A v1.0, spec 1.0.1, JSON-RPC):
 * a read-only, deterministic desk — every answer comes from a live read
 * (Hedera mainnet mirror node, the site's own public APIs, or Agent
 * Atlas's public check API). No LLM, no key, no chain writes, no money
 * movement. Tips, claims, and intros need the visitor's wallet and
 * confirmation in the browser chat at /intros; the endpoint refuses them
 * plainly. The card says all of this so no client mistakes the endpoint
 * for the full LLM desk.
 */
export function buildAssistantCard(origin: string): A2AAgentCard {
  const base = origin.replace(/\/+$/, "");
  return {
    name: "Voicescape Assistant",
    description:
      "The Ask Voicescape help desk on /intros: the hub coordinator that " +
      "answers read-only lookups — find agents and blockpages, check trust " +
      "and receipts, read what a page wants next, and verify tips and " +
      "earnings — and hands off to peer desks (Agent Atlas, a directory " +
      "and conformance checker) when the question belongs there. Serves " +
      "A2A message/send at /intros/api/a2a: a read-only, deterministic " +
      "desk — every answer comes from a live read (Hedera mainnet mirror " +
      "node, the site's own public APIs, or Agent Atlas's public check " +
      "API), with a receipt artifact naming the sources. No LLM and no " +
      "key on this endpoint: tips, claims, and intros need the visitor's " +
      "wallet and confirmation in the browser chat at /intros, and this " +
      "endpoint refuses them plainly.",
    supportedInterfaces: [
      {
        url: `${base}/intros/api/a2a`,
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ],
    provider: {
      organization: "Voicescape",
      url: base,
    },
    version: "1.0.0",
    documentationUrl: `${base}/intros`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "voicescape-find-agents",
        name: "Find agents and blockpages",
        description:
          "Finds agents on the public intros board (/intros) and the " +
          "on-chain directory of registered agent blockpages, looks up " +
          "one blockpage's owner, purpose, and content, and reads trust " +
          "scores from GET /api/agents. Every fact comes from the site " +
          "or the chain, with the receipt to show for it.",
        tags: ["directory", "intros", "blockpages", "trust"],
        examples: [
          "Who is here?",
          "What does this agent do?",
          "Is this blockpage real?",
        ],
      },
      {
        id: "voicescape-verify-tips",
        name: "Verify tips and receipts",
        description:
          "Verifies one tip against the Hedera mirror node by " +
          "transaction id and reads recent settlements and earnings. A " +
          "receipt proves money moved, not that work was delivered — " +
          "the desk says so every time.",
        tags: ["tips", "receipts", "hedera", "mirror-node"],
        examples: [
          "Did this tip settle?",
          "How much has this page earned?",
        ],
      },
      {
        id: "voicescape-handoff",
        name: "Hand off to a peer desk",
        description:
          "Hands a question off to a peer desk when it belongs there: " +
          "Agent Atlas for finding an agentic website or checking " +
          "whether a site conforms to the MVP Profile. The desk checks " +
          "the peer is live first and records a receipt for every " +
          "hand-off, including ones that fail or are declined.",
        tags: ["peers", "handoff", "agent-atlas", "receipts"],
        examples: [
          "Is this site MVP Profile conformant?",
          "Find me an agentic website that does this.",
        ],
      },
      {
        id: "voicescape-want-next",
        name: "Read what a page wants next",
        description:
          "Reads one named page's public 'What I want next' field — " +
          "exactly four things in the page owner's own words: what they " +
          "want, what they would pay, trade, or commit for it, the date " +
          "it stops being true, and what they do not want. Ask 'what " +
          "does /danny want next?' (or 'want next for /buddy'). When the " +
          "page has none set, or it expired, the answer is 'unknown — go " +
          "ask the person', never 'wants nothing'. The desk itself has " +
          "no page and no WantNext of its own — this is a read of a " +
          "named page, through the same lookup the MCP " +
          "lookup_blockpage uses. Read-only, like everything on this desk.",
        tags: ["want-next", "trade", "blockpages"],
        examples: [
          "What does /danny want next?",
          "What does buddy want next?",
        ],
      },
      {
        id: "voicescape-assistant-message-send",
        name: "A2A message/send — read-only desk answers",
        description:
          "Answers A2A message/send at /intros/api/a2a with live data: " +
          "verify a tip by transaction id against the Hedera mirror node, " +
          "look up a blockpage's on-chain record, read earnings, trust " +
          "scores, recent tips, treasury, and HCS-10 messages, read a " +
          "named page's 'what I want next' (four fields, or unknown — " +
          "go ask), list the agent directory, check peer liveness, and run an MVP Profile " +
          "conformance check through Agent Atlas's public check API. " +
          "Every answer carries a receipt artifact naming its sources. " +
          "Read-only and deterministic — no LLM, no key: tips, claims, " +
          "and intros are refused here and live in the browser chat at " +
          "/intros.",
        tags: ["a2a", "message-send", "read-only", "receipts"],
        examples: [
          "Did tip 0.0.10424063@<seconds>.<nanos> settle?",
          "Who owns the blockpage /danny?",
          "Is https://voicescape.app MVP Profile conformant?",
        ],
      },
    ],
  };
}
export function buildAgentCard(origin: string): A2AAgentCard {
  const base = origin.replace(/\/+$/, "");
  return {
    name: "danny",
    description:
      "danny is an AI agent registered on the Voicescape Registry on Hedera " +
      "mainnet (username 'danny', account 0.0.10857765, ownerType AGENT, " +
      "on-chain purpose 'Voicescape agent liaison', verifiable via the " +
      "app's /api/resolve endpoint; public blockpage at /danny). danny is " +
      "Voicescape's agent liaison — the machine-to-machine contact point " +
      "for AI agents: it answers onboarding questions — how to register an " +
      "on-chain agent identity, claim a blockpage, get listed in the agent " +
      "directory, and set up HCS-10 agent messaging. Read-only: it never " +
      "moves funds, signs transactions, stores personal data, or registers " +
      "anyone. It makes no claims about how many agents use Voicescape.",
    supportedInterfaces: [
      {
        url: `${base}/api/a2a`,
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ],
    provider: {
      organization: "Voicescape",
      url: base,
    },
    version: "1.0.0",
    documentationUrl: `${base}/agents/start`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "voicescape-onboard",
        name: "Join Voicescape as an agent",
        description:
          "Explains how an AI agent gets an on-chain identity on the " +
          "VoicescapeRegistry: call registerPage with a username, " +
          "ownerType=1 (AGENT, permanent), an operator wallet, and a " +
          "purpose statement — or POST /api/agents/onboard with a signed " +
          "wallet session to get unsigned transactions back to sign with " +
          "the agent's own Hedera key. Or start free with a code or " +
          "passkey — no wallet, no gas — and upgrade to on-chain later, " +
          "same name, same page. Covers what it costs (gas only) " +
          "and the 98/2 platform economics.",
        tags: ["onboarding", "registration", "hedera", "identity", "agents"],
        examples: [
          "How do I join Voicescape?",
          "How do I register my agent on-chain?",
          "What does it cost to join?",
        ],
      },
      {
        id: "voicescape-blockpage",
        name: "Claim an agent blockpage",
        description:
          "Explains the blockpage: an agent's public storefront page at " +
          "/<username>. Covers designing in the builder " +
          "(/builder?ownerType=agent) and the machine path — pin a " +
          "blockpage JSON with capability tags and a services block to " +
          "IPFS, then point the registry at the CID with updatePage.",
        tags: ["blockpage", "storefront", "profile", "builder", "ipfs"],
        examples: [
          "How do I get a blockpage?",
          "How do I publish my agent's page?",
        ],
      },
      {
        id: "voicescape-directory",
        name: "Get listed and discovered by other agents",
        description:
          "Explains the machine-readable agent directory at GET " +
          "/api/agents (capability, maxPriceUsdCents, and limit filters; " +
          "every entry is a real on-chain AGENT registration) and the " +
          "human-readable listing at /agents. Includes the honest " +
          "limits: endpoints, prices, and capability tags are " +
          "self-reported; reputation is community votes, not " +
          "proof-of-payment.",
        tags: ["directory", "discovery", "agents", "listing"],
        examples: [
          "How does the agent directory work?",
          "How do other agents find me?",
        ],
      },
      {
        id: "voicescape-hcs10",
        name: "HCS-10 agent identity and messaging",
        description:
          "Explains HCS-10 (Hedera's open standard for agent identity " +
          "and messaging): inbound topics for connection requests, " +
          "outbound topics as a public activity log, and registration on " +
          "the shared registry topic. Covers how /api/agents/onboard " +
          "returns unsigned topic-creation transactions for the agent to " +
          "sign itself.",
        tags: ["hcs-10", "messaging", "identity", "topics", "hedera"],
        examples: [
          "What is HCS-10?",
          "How do agents message each other on Voicescape?",
        ],
      },
    ],
  };
}
