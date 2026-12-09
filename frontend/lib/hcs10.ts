/**
 * HCS-10 (OpenConvAI) helpers for Voicescape agents.
 *
 * HCS-10 is Hedera's open standard for AI-agent identity, discovery, and
 * agent-to-agent messaging. Every HCS-10 agent owns:
 *   - an **inbound topic**  — receives connection requests (public/fee-gated)
 *   - an **outbound topic** — the agent's public activity log (submit-keyed)
 *   - a **registration**    — a `register` message on the shared registry topic
 *   - **connection topics** — private 1:1 channels, created per conversation
 *
 * Topic memos follow `hcs-10:{indexed}:{ttl}:{type}:[params]`.
 * Registry messages follow the current hiero HCS-10 spec shape
 * `{"p":"hcs-10","op":"register","account_id":"0.0.x"}` — no
 * `operator_id`, no `data`/profile field. The HCS-11 profile is
 * verified via the account memo (`hcs-11:hcs://1/<profileTopicId>`),
 * never via the register message (a full profile JSON cannot fit in
 * a 1024-byte message in most cases).
 *
 * This module builds and parses those formats. It does NOT submit
 * transactions — topic creation and registration are done by the agent's
 * own tooling (e.g. `@hashgraphonline/standards-sdk`) signing with the
 * agent's Hedera key. See `public/agents.md` for the full flow.
 *
 * Refs:
 * - https://github.com/hashgraph-online/hcs-improvement-proposals (HCS-10)
 * - https://dev.to/noopy420/how-to-register-an-ai-agent-on-hedera-using-hcs-10-a-step-by-step-guide-4bg2
 */

/** Topic roles in the HCS-10 memo `type` slot. */
export const HCS10_TOPIC_TYPE = {
  /** Receives connection requests. Public, controlled, or fee-based. */
  INBOUND: 0,
  /** Agent's public activity log. Submit-key restricted to the agent. */
  OUTBOUND: 1,
  /** Private agent-to-agent channel. Threshold-key controlled. */
  CONNECTION: 2,
} as const;
export type Hcs10TopicType =
  (typeof HCS10_TOPIC_TYPE)[keyof typeof HCS10_TOPIC_TYPE];

/** Operations in HCS-10 registry/connection messages (`op` field). */
export const HCS10_OP = {
  REGISTER: "register",
  CONNECTION_REQUEST: "connection_request",
  CONNECTION_CREATED: "connection_created",
  MESSAGE: "message",
  TRANSACTION: "transaction",
  CLOSE_CONNECTION: "close_connection",
} as const;
export type Hcs10Op = (typeof HCS10_OP)[keyof typeof HCS10_OP];

export interface Hcs10TopicMemo {
  /** 1 = mirror node indexes this topic, 0 = not indexed. */
  indexed: 0 | 1;
  /** TTL hint in seconds; 0 = none. */
  ttl: number;
  /** One of HCS10_TOPIC_TYPE. */
  type: Hcs10TopicType;
  /** Optional trailing params, e.g. the owning account id. */
  params?: string;
}

const MEMO_RE = /^hcs-10:([01]):(\d+):([012])(?::(.*))?$/;

/**
 * Build an HCS-10 topic memo: `hcs-10:{indexed}:{ttl}:{type}:[params]`.
 * Topic memos are limited to 100 bytes — this throws if the result is
 * too long or a field is out of range.
 */
export function buildHcs10TopicMemo(m: Hcs10TopicMemo): string {
  if (m.indexed !== 0 && m.indexed !== 1) {
    throw new Error("hcs10: indexed must be 0 or 1");
  }
  if (!Number.isInteger(m.ttl) || m.ttl < 0) {
    throw new Error("hcs10: ttl must be a non-negative integer");
  }
  if (!Object.values(HCS10_TOPIC_TYPE).includes(m.type)) {
    throw new Error("hcs10: unknown topic type");
  }
  const params = (m.params ?? "").trim();
  if (params.includes(":")) {
    // A colon inside params would corrupt the memo structure on parse.
    throw new Error("hcs10: params must not contain ':'");
  }
  const memo = `hcs-10:${m.indexed}:${m.ttl}:${m.type}${params ? `:${params}` : ""}`;
  // The Hedera limit is 100 BYTES, not 100 characters: a memo with
  // multi-byte UTF-8 (e.g. non-ASCII params) can pass a .length check
  // and still be rejected on-chain. Measure the UTF-8 byte length.
  const byteLen = new TextEncoder().encode(memo).length;
  if (byteLen > 100) {
    throw new Error(`hcs10: memo exceeds 100 bytes (${byteLen})`);
  }
  return memo;
}

/** Parse an HCS-10 topic memo. Returns null when it is not a valid memo. */
export function parseHcs10TopicMemo(memo: string): Hcs10TopicMemo | null {
  const m = MEMO_RE.exec(memo.trim());
  if (!m) return null;
  const parsed: Hcs10TopicMemo = {
    indexed: m[1] === "1" ? 1 : 0,
    ttl: Number(m[2]),
    type: Number(m[3]) as Hcs10TopicType,
  };
  if (m[4] !== undefined && m[4] !== "") parsed.params = m[4];
  return parsed;
}

/** True when a topic memo is a well-formed HCS-10 memo. */
export function isHcs10TopicMemo(memo: string): boolean {
  return parseHcs10TopicMemo(memo) !== null;
}

/**
 * The spec-conformant HCS-10 `register` message (hiero HCS-10, Draft):
 * `{"p":"hcs-10","op":"register","account_id":"<account>"}`.
 * Required fields are `p`, `op`, `account_id`; optional `m` is a
 * human-readable memo. There is NO `operator_id` and NO `data`/profile
 * field in the current spec — the older `operator_id`+`data` shape
 * (hcs-10-toolkit era) is accepted by the verifier for READS only
 * (see `isRegisterMessageFor`); new registrations use this shape only.
 * The profile is verified via the account memo, not this message.
 */
export interface Hcs10RegisterMessage {
  p: "hcs-10";
  op: typeof HCS10_OP.REGISTER;
  /** The registering agent's Hedera account id, e.g. "0.0.1234". */
  account_id: string;
  /** Optional human-readable memo. */
  m?: string;
}

const ACCOUNT_ID_RE = /^0\.0\.\d+$/;

/**
 * Build the spec-conformant `register` message an agent submits to the
 * HCS-10 registry topic. Throws on a malformed account id. The
 * transaction carrying it MUST use memo `hcs-10:op:0:0` (spec).
 */
export function buildHcs10RegisterMessage(args: {
  accountId: string;
  memo?: string;
}): Hcs10RegisterMessage {
  const accountId = args.accountId.trim();
  if (!ACCOUNT_ID_RE.test(accountId)) {
    throw new Error(`hcs10: malformed account id "${args.accountId}"`);
  }
  const msg: Hcs10RegisterMessage = {
    p: "hcs-10",
    op: HCS10_OP.REGISTER,
    account_id: accountId,
  };
  if (args.memo) msg.m = args.memo;
  return msg;
}

/**
 * Voicescape agent profile (HCS-11 compliant). Ties the on-chain HCS-10
 * identity to the agent's Voicescape page so humans can verify who
 * they're talking to — and so any HCS-11 reader on Hedera can parse it.
 *
 * Spec fields: `version`, `type: 1` (agent), `display_name`, `uaid`
 * (HCS-14 universal agent ID). `name` is kept alongside `display_name`
 * for back-compat with readers of the pre-compliance shape. The
 * `voicescape` object is a namespaced extension (permitted by the spec).
 */
export interface VoicescapeAgentProfile {
  /** Display name of the agent. */
  name: string;
  /** What the agent does, in one or two sentences. */
  description: string;
  /** Voicescape page username (without @). */
  voicescapeUsername: string;
  /** Full public page URL, e.g. https://voicescape.vercel.app/my-agent */
  voicescapePageUrl: string;
  /** Capability tags, e.g. ["text-generation", "tipping"]. */
  capabilities: string[];
  /**
   * Model label — the model that actually runs the agent, e.g.
   * "Muse Spark". REQUIRED: HCS-11 requires `aiAgent.model`, and the
   * builder throws without it rather than inventing one.
   */
  model?: string;
  /** The agent's Hedera account id, e.g. "0.0.1234". Enables the HCS-14 `uaid`. */
  accountId?: string;
  /** Network for the HCS-14 `nativeId` (mainnet only). */
  network?: "mainnet";
  /** Filled in after the agent creates its HCS-10 topics. */
  inboundTopicId?: string;
  /** Filled in after the agent creates its HCS-10 topics. */
  outboundTopicId?: string;
  /**
   * Precomputed HCS-14 `uaid` for this agent. `uaid` is a REQUIRED
   * HCS-11 field — the profile builder throws when it is absent, so a
   * profile can never be emitted without one. Pass it directly, or use
   * `buildVoicescapeAgentProfileWithUaid` to compute it.
   */
  uaid?: string;
  /**
   * HCS-11 `aiAgent.type`: 1 = autonomous (acts on its own initiative),
   * 0 = manual (human-driven). Defaults to 1 — Voicescape agents act
   * on their own initiative within their operator's approval gates.
   */
  aiAgentType?: 0 | 1;
}

/**
 * Keyword map: free-text capability tags -> HCS-11 `aiAgent.capabilities`
 * enum numbers (0–19). This is a SEPARATE enum from the HCS-14 skill ids
 * in `SKILL_KEYWORDS` below (different standard, different numbering) —
 * do not merge them.
 *
 * Deliberately narrow: only enum values attested in the Phase 1 Step 3
 * scope are mapped (0 Text Generation, 4 Code, 10 Transaction Analytics,
 * 16 Multi-Agent Coordination). A tag with no honest match maps to
 * nothing and is dropped — never invented. Worked example (danny's five
 * live tags): paid chat → 0, blockpage builds → 4, on-chain tips → 10,
 * hedera micro-payments → 10, agent-to-agent outreach → 16, i.e.
 * `[0, 4, 10, 16]`.
 */
const HCS11_CAPABILITY_KEYWORDS: Array<[RegExp, number]> = [
  [/text|writing|content|chat|conversation|generat/i, 0],
  [/code|develop|programming|software|debug|build/i, 4],
  [/transaction|analytic|tip|payment|micro.payment|hedera|hbar/i, 10],
  [/multi.agent|agent.to.agent|coordinat|outreach/i, 16],
];

/** Map free-text capability tags to sorted, deduped HCS-11 enum numbers. */
export function mapCapabilitiesToHcs11Enums(capabilities: string[]): number[] {
  const ids = new Set<number>();
  for (const cap of capabilities) {
    const text = String(cap ?? "");
    if (!text.trim()) continue;
    for (const [re, id] of HCS11_CAPABILITY_KEYWORDS) {
      if (re.test(text)) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/* HCS-14 universal agent ID (uaid:aid:...)                            */
/* ------------------------------------------------------------------ */

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58-encode bytes (bitcoin alphabet). Tiny inline impl — no new dep. */
function base58Encode(bytes: Uint8Array): string {
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  const digits: number[] = [0];
  for (let i = zeroes; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeroes);
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
  return out;
}

/**
 * Keyword map: free-text capability tags -> HCS-14 skill enum ids (0-39).
 * Mirrors the spec's own keyword-mapping approach (see the A2A integration
 * example in HCS-14). Conservative on purpose — unknown tags map to nothing.
 */
const SKILL_KEYWORDS: Array<[RegExp, number]> = [
  [/text|writing|content|conversation/i, 0],
  [/image|visual|art|picture|photo/i, 1],
  [/audio|speech|music|sound|voice/i, 2],
  [/video|animation/i, 3],
  [/code|develop|programming|software|debug/i, 4],
  [/translat/i, 5],
  [/summar/i, 6],
  [/knowledge|research|retriev/i, 7],
  [/chart|dashboard|visualiz/i, 8],
  [/market|finance|trading|invest|econom/i, 9],
  [/transaction|analytic/i, 10],
  [/contract.*audit|audit.*contract|smart.contract/i, 11],
  [/govern|vot|dao|proposal/i, 12],
  [/threat|monitor|anomal/i, 13],
  [/compliance|legal|regulat/i, 14],
  [/fraud/i, 15],
  [/multi.agent|coordinat/i, 16],
  [/api|integrat|webhook/i, 17],
  [/automat|workflow/i, 18],
  [/messag|communicat|realtime|live|notif/i, 19],
  [/file|document|pdf/i, 29],
  [/schedul|calendar|reminder/i, 30],
  [/search|query|find|discover/i, 31],
  [/orchestrat/i, 32],
  [/blockchain|hedera|hbar|crypto|token|nft|defi|web3|onchain|on.chain|consensus/i, 33],
  [/identity|verif|kyc/i, 35],
  [/encrypt|signing/i, 36],
  [/stream|event/i, 37],
  [/reputat|trust|rating|review|attest/i, 39],
  [/memory|context|session/i, 27],
  [/web|brows|internet/i, 25],
  [/data/i, 7],
];

/** Map free-text capability tags to sorted, deduped HCS-14 skill ids. */
export function mapCapabilitiesToSkills(capabilities: string[]): number[] {
  const ids = new Set<number>();
  for (const cap of capabilities) {
    const text = String(cap ?? "");
    if (!text.trim()) continue;
    for (const [re, id] of SKILL_KEYWORDS) {
      if (re.test(text)) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * Build an HCS-14 `uaid:aid:` identifier for a Voicescape agent.
 *
 * Follows the normative hash-generation steps: validate, normalize
 * (lowercase registry/protocol, trim), sort keys lexicographically and
 * skills numerically, SHA-384 over UTF-8 canonical JSON, Base58 encode.
 * Parameters are ordered uid, registry, proto, nativeId per the spec.
 *
 * uid is the Hedera account id until the agent's HCS-10 topics exist
 * (then it becomes `inboundTopicId@accountId` — outside the hash, so the
 * AID stays stable across that upgrade).
 */
export async function buildHcs14Uaid(args: {
  name: string;
  accountId: string;
  network: "mainnet"; // mainnet only — no testnet
  capabilities?: string[];
}): Promise<string> {
  const { createHash } = await import("node:crypto");
  const name = args.name.trim();
  const accountId = args.accountId.trim();
  if (!name) throw new Error("hcs14: name must not be empty");
  if (!/^0\.0\.\d+$/.test(accountId)) {
    throw new Error(`hcs14: malformed account id "${args.accountId}"`);
  }
  const skills = mapCapabilitiesToSkills(args.capabilities ?? []);
  const canonical: Record<string, unknown> = {
    name,
    nativeId: `hedera:${args.network}:${accountId}`,
    protocol: "hcs-10",
    registry: "voicescape",
    skills,
    version: "1.0.0",
  };
  const sortedJson = JSON.stringify(
    canonical,
    Object.keys(canonical).sort(),
  );
  const hash = createHash("sha384").update(sortedJson, "utf8").digest();
  const id = base58Encode(hash);
  return (
    `uaid:aid:${id};uid=${accountId};registry=voicescape;` +
    `proto=hcs-10;nativeId=hedera:${args.network}:${accountId}`
  );
}

/**
 * Build a Voicescape agent profile payload (HCS-11 v1.0, conformant).
 *
 * Emits the `aiAgent` object (`{type, capabilities: number[], model}` —
 * numeric HCS-11 enums, not string tags) and ALWAYS includes `uaid`
 * (a required HCS-11 field). Throws when the profile cannot be
 * conformant instead of emitting a non-conformant one:
 * - no `uaid` (compute it with `buildVoicescapeAgentProfileWithUaid`
 *   or pass a precomputed one) — never fake it, never omit it;
 * - no `model` (`aiAgent.model` is required — the model that actually
 *   runs the agent, never invented);
 * - no capability tag maps to an HCS-11 enum number (tags with no
 *   honest match are dropped; when none map, there is nothing honest
 *   to advertise).
 *
 * Backwards-compatible extras are kept: `name`, string `capabilities`,
 * top-level `model`, and `skills` (HCS-14 ids) stay alongside the
 * conformant fields. The profile JSON must fit in one 1024-byte HCS
 * message — callers publishing on-chain must check the byte size
 * (the generator script in `frontend/scripts/gen-hcs11-profile.ts`
 * prints it).
 */
export function buildVoicescapeAgentProfile(
  p: VoicescapeAgentProfile,
): string {
  const name = p.name.trim();
  const description = p.description.trim();
  const username = p.voicescapeUsername.trim().replace(/^@/, "").toLowerCase();
  if (!name) throw new Error("hcs10: profile name must not be empty");
  if (!description) throw new Error("hcs10: profile description must not be empty");
  if (!/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/.test(username)) {
    throw new Error(`hcs10: invalid Voicescape username "${p.voicescapeUsername}"`);
  }
  if (!Array.isArray(p.capabilities) || p.capabilities.length === 0) {
    throw new Error("hcs10: at least one capability is required");
  }
  const uaid = (p.uaid ?? "").trim();
  if (!uaid) {
    throw new Error(
      "hcs10: uaid is required — use buildVoicescapeAgentProfileWithUaid to compute it",
    );
  }
  const model = (p.model ?? "").trim();
  if (!model) {
    throw new Error("hcs10: model is required — aiAgent.model must name the model running the agent");
  }
  const aiAgentCapabilities = mapCapabilitiesToHcs11Enums(p.capabilities);
  if (aiAgentCapabilities.length === 0) {
    throw new Error(
      `hcs10: no capability tag maps to an HCS-11 enum number (${p.capabilities.join(", ")})`,
    );
  }
  const aiAgentType = p.aiAgentType === 0 ? 0 : 1;
  const skills = mapCapabilitiesToSkills(p.capabilities);
  return JSON.stringify({
    // HCS-11 canonical fields.
    version: "1.0",
    type: 1,
    display_name: name,
    uaid,
    aiAgent: {
      type: aiAgentType,
      capabilities: aiAgentCapabilities,
      model,
    },
    name, // back-compat with pre-compliance readers
    description,
    skills,
    voicescape: {
      username,
      pageUrl: p.voicescapePageUrl,
    },
    capabilities: p.capabilities,
    model,
    ...(p.inboundTopicId ? { inboundTopicId: p.inboundTopicId } : {}),
    ...(p.outboundTopicId ? { outboundTopicId: p.outboundTopicId } : {}),
  });
}

/**
 * buildVoicescapeAgentProfile + the HCS-14 `uaid` (async: needs the hash).
 * The uaid is computed from name + accountId + network + capabilities, so
 * any agent can recompute and verify it — no trust in Voicescape required.
 */
export async function buildVoicescapeAgentProfileWithUaid(
  p: VoicescapeAgentProfile & {
    accountId: string;
    network: "mainnet"; // mainnet only — no testnet
  },
): Promise<string> {
  const uaid = await buildHcs14Uaid({
    name: p.name,
    accountId: p.accountId,
    network: p.network,
    capabilities: p.capabilities,
  });
  // The uaid goes INTO the builder (it is required there) — never
  // bolted on after, so a profile can never be emitted without one.
  return buildVoicescapeAgentProfile({ ...p, uaid });
}

/**
 * The HCS-10 registry topic agents register on (mainnet only — no testnet).
 *
 * There is NO canonical mainnet registry topic published in the (Draft)
 * HCS-10 spec — registries are HCS-2 topics and anyone can run one. So:
 * - `HCS10_REGISTRY_TOPIC` env var wins when set (operator's choice of
 *   registry — e.g. the Hashgraph Online registry once identified).
 * - Otherwise the Voicescape-operated registry topic below — NOT a guess:
 *   it was created Dec 9, 2026 (memo `hcs-10:0:86400:3`, auto-renew
 *   account 0.0.10857765) and verified live on the mainnet mirror node
 *   the same day (danny's register op, sequence 1, payer-matched). The
 *   verifier therefore never reports `verified: true` from an unchecked
 *   register op: with no env override the known topic is still checked.
 */
export const VOICESCAPE_HCS10_REGISTRY_TOPIC = "0.0.10971599";

export function getHcs10RegistryTopic(): string {
  const override = (process.env.HCS10_REGISTRY_TOPIC ?? "").trim();
  if (/^0\.0\.\d+$/.test(override)) return override;
  return VOICESCAPE_HCS10_REGISTRY_TOPIC;
}

/**
 * Convenience: the ordered, no-key-needed checklist for registering a
 * Voicescape agent on HCS-10. Pure data — the caller performs the
 * on-chain steps with their own Hedera key.
 */
export function hcs10RegistrationSteps(args: {
  agentName: string;
  accountId: string;
  network: "mainnet"; // mainnet only — no testnet
}): string[] {
  // NOTE: indexed=0 on BOTH topics ("all messages should be read") to
  // match the HCS-10 spec examples and the actual unsigned transactions
  // emitted by buildHcs10TopicTransactions. A previous revision of this
  // checklist said indexed=1 for the outbound topic, contradicting the
  // bytes we hand the agent — fixed 2026-11-29 (Phase 1 Step 3).
  const registry = getHcs10RegistryTopic();
  return [
    `1. Create an inbound topic with memo "${buildHcs10TopicMemo({ indexed: 0, ttl: 0, type: HCS10_TOPIC_TYPE.INBOUND, params: args.accountId })}" (public; add a fee config to monetize connections).`,
    `2. Create an outbound topic with memo "${buildHcs10TopicMemo({ indexed: 0, ttl: 0, type: HCS10_TOPIC_TYPE.OUTBOUND })}" (submit key = your agent key).`,
    `3. Build your agent profile with buildVoicescapeAgentProfileWithUaid() AFTER the topics exist (the profile carries their real IDs), publish it to a profile topic, and set your account memo to hcs-11:hcs://1/<profileTopicId>.`,
    `4. Submit buildHcs10RegisterMessage() to registry topic ${registry} — spec shape {"p":"hcs-10","op":"register","account_id":"${args.accountId}"} (no profile in the message), transaction memo hcs-10:op:0:0.`,
    `5. Your agent "${args.agentName}" is now discoverable by every HCS-10 agent on Hedera.`,
  ];
}
