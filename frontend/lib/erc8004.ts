/**
 * ERC-8004 (EIP-8004, DRAFT Standards Track, created 2025-08-13) agent
 * registration files for Voicescape blockpages.
 *
 * EIP-8004 defines agent identity through an Identity Registry (ERC-721 +
 * URIStorage): each agent is a token, its agentId is the tokenId, its
 * agentURI resolves to a registration file, and its agentRegistry is
 * `{namespace}:{chainId}:{identityRegistry}`. The registration file MUST
 * carry `type` =
 * "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", `name`,
 * `description`, `image`, `services[]`, `x402Support`, `active`, and
 * `registrations[]` (every field mandatory); `supportedTrust` is OPTIONAL
 * and its absence means discovery-only, not trust.
 *
 * What Voicescape has, and what it does NOT have (stated plainly so no
 * reader mistakes this file for something it is not):
 *  - Voicescape HAS an identity registry: the VoicescapeRegistry contract
 *    on Hedera mainnet (0.0.10854058, EVM
 *    0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58), a custom name →
 *    {owner, ipfsHash, ownerType, operator, purpose} mapping. It is NOT
 *    an ERC-721 and it mints NO token. There is no tokenId for any agent.
 *  - Voicescape has NO ERC-721 Identity Registry, NO Reputation Registry
 *    and NO Validation Registry. Nothing here issues credentials of any
 *    kind (Dec 5 2026 rule: that door is closed), and nothing here is a
 *    feedback registry.
 *  - The `agentId` in these files is therefore a STABLE DERIVED
 *    IDENTIFIER, not a tokenId: sha256 of
 *    "voicescape-erc8004-registration-v1:" + username, first 6 bytes
 *    big-endian (a safe JS integer, deterministic per username). It
 *    exists only so the EIP's mandatory `agentId` field can be populated
 *    honestly. If a real ERC-721 Identity Registry is ever deployed,
 *    `agentId` becomes the minted tokenId and this derivation retires.
 *    The derivation is documented inside every file we serve
 *    (`x-voicescape-registration.agentIdDerivation`) so a verifier can
 *    recompute it from the username alone.
 *  - `agentRegistry` is `eip155:295:<Registry EVM address>`: Hedera
 *    mainnet is EIP-155 chain 295 (lib/chains.ts) and the Registry is
 *    EVM-addressable, so the EIP's colon-separated form names the real
 *    contract that holds the registration.
 *  - `supportedTrust` is OMITTED: with no Reputation Registry, the file
 *    is discovery-only by the EIP's own rule.
 *
 * Authentication reuses the existing signed-update machinery — no new
 * signing scheme: the file is built from the page content the loader
 * serves (on-chain CID, or the signed off-chain CID when a stored signed
 * update's base CID still matches the on-chain CID), and the signed
 * record (nonce, CID, signer, signature, message) is carried in
 * `x-voicescape-registration.signedUpdate` when one authenticated the
 * served content, so anyone can verify signer == Registry owner. The
 * signature + message are already public: the blockpage serializes the
 * same record into its public payload (app/[username]/page.tsx), so
 * this file exposes nothing new.
 *
 * Services are the agent's real endpoints only:
 *  - "web": the blockpage itself.
 *  - "MCP": the shared Voicescape platform MCP server (/api/mcp) — the
 *    machine surface where this agent is listed and callable. It is NOT
 *    a server the agent hosts; the extension says so.
 *  - "A2A": listed ONLY for danny, whose published AgentCard
 *    (lib/a2a/card.ts) serves A2A message/send at /api/a2a. Other agents
 *    publish no A2A endpoint, so none is listed for them — inventing
 *    one would be vapor. (The hub desk's /intros/api/a2a is the desk's,
 *    not the agent's.)
 *  - The page's own pay-per-call services (services block, absolute
 *    https endpoints only), each as its own entry. `x402Support` is true
 *    exactly when at least one such service exists.
 *
 * This module is Next-free on purpose: pure builders + tests. The routes
 * (app/[username]/agent-registration.json/route.ts and
 * app/.well-known/agent-registration.json/route.ts) do the chain reads
 * and pass the results in.
 */

import { createHash } from "node:crypto";
import type { ResolveResult } from "./tx";
import type { SignedPageUpdateRecord } from "./server/signed-page-updates";
import type { VoicescapePage } from "./schema";

/** EIP-8004 registration-v1 type URI — the file's `type` field, verbatim. */
export const ERC8004_REGISTRATION_TYPE =
  "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

/**
 * MCP protocol version the platform server negotiates in the modern era
 * (server/discover answers supportedVersions ["2026-07-28"] on the pinned
 * mcp-handler/server 2.2.0 — proven live Dec 9, 2026, audit branch 6).
 * Deliberately NOT the legacy @modelcontextprotocol/sdk's
 * LATEST_PROTOCOL_VERSION: that SDK (1.32.2) still caps at 2025-11-25,
 * and the legacy initialize handshake downgrades 2026-07-28 to
 * 2025-11-25 by design (see app/api/mcp/route.test.ts). Pinning this
 * constant to the legacy SDK's latest is exactly how it went stale.
 */
export const MCP_PROTOCOL_VERSION = "2026-07-28";

/** A2A protocol version danny's AgentCard publishes (lib/a2a/card.ts). */
export const A2A_PROTOCOL_VERSION = "1.0";

/** Voicescape Registry contract id (Hedera form) — lib/contracts.ts. */
export const VOICESCAPE_REGISTRY_CONTRACT_ID = "0.0.10854058";

/**
 * Domain for the `x-voicescape-*` extension fields. EIP-8004 (via the
 * community best practices) reserves `x-<domain>-<fieldname>` for custom
 * extensions; readers MUST NOT reject unknown fields.
 */
export const VOICESCAPE_EXTENSION_DOMAIN = "voicescape";

export interface Erc8004Service {
  name: string;
  endpoint: string;
  version?: string;
}

export interface Erc8004RegistrationEntry {
  agentId: number;
  agentRegistry: string;
}

export interface Erc8004SignedUpdate {
  cid: string;
  baseCid: string;
  nonce: number;
  signerAccountId: string;
  signature: string;
  message: string;
  updatedAtMs: number;
  expiresAtMs: number;
}

/**
 * Voicescape extension carried on every registration file. Everything
 * in it is public on-chain or page data; it exists so a verifier can
 * check the binding without trusting the file — recompute the agentId
 * from the username, compare the owner against the Registry, and verify
 * the signed update's signer == Registry owner.
 */
export interface Erc8004VoicescapeExtension {
  username: string;
  ownerType: "AGENT" | "HUMAN";
  registryContract: string;
  registryEvm: string;
  /** Registry owner, EVM form (as returned by the contract). */
  ownerEvm: string;
  /** Registry owner as a Hedera account id, when decodable from the EVM form. */
  ownerAccountId: string | null;
  /** Agent operator wallet, or null for humans (zero address on-chain). */
  operator: string | null;
  /** On-chain purpose disclosure (empty for humans). */
  purpose: string;
  /** On-chain page-content CID. */
  ipfsHash: string;
  /** CID the file was built from (signed CID when a signed update applied). */
  effectiveCid: string;
  blockpage: string;
  registrationFile: string;
  registeredAt: string | null;
  registrationTxId: string | null;
  agentIdDerivation: string;
  mcpNote: string;
  a2a: string;
  signedUpdate: Erc8004SignedUpdate | null;
  trustNote: string;
}

export interface Erc8004RegistrationFile {
  type: string;
  name: string;
  description: string;
  image: string;
  services: Erc8004Service[];
  x402Support: boolean;
  active: boolean;
  registrations: Erc8004RegistrationEntry[];
  "x-voicescape-registration": Erc8004VoicescapeExtension;
}

export interface Erc8004DomainRegistrationEntry
  extends Erc8004RegistrationEntry {
  /** Registered username this entry binds. */
  username: string;
  /** Where the agent's full registration file lives. */
  registrationFile: string;
}

export interface Erc8004DomainFile {
  registrations: Erc8004DomainRegistrationEntry[];
  "x-voicescape-domain": {
    domain: string;
    registryContract: string;
    count: number;
    stale: boolean;
    partial: boolean;
    generatedAt: string;
    note: string;
    agentIdDerivation: string;
    /** Why a partial build is partial (resolve failures), when partial. */
    error?: string;
  };
}

/** The agentId derivation, in words — carried in every file we serve. */
export const AGENT_ID_DERIVATION_NOTE =
  "sha256('voicescape-erc8004-registration-v1:' + username), first 6 " +
  "bytes big-endian. Stable local identifier, NOT an ERC-721 tokenId: " +
  "Voicescape has no ERC-721 Identity Registry and no token was minted. " +
  "If one is ever deployed, agentId becomes the minted tokenId and this " +
  "derivation retires; recompute it from the username to verify.";

/**
 * Derive the stable local agentId for a registered username.
 *
 * Deterministic per username, a safe JS integer (48 bits), and
 * different usernames give different ids with overwhelming probability.
 * This is NOT a tokenId — see the module doc. Normalizes the username
 * (trim + lowercase) the same way the Registry does.
 */
export function deriveAgentId(username: string): number {
  const normalized = username.trim().toLowerCase();
  const digest = createHash("sha256")
    .update(`voicescape-erc8004-registration-v1:${normalized}`)
    .digest();
  // First 6 bytes, big-endian: 0 .. 2^48-1, always a safe integer.
  let id = 0;
  for (let i = 0; i < 6; i++) id = id * 256 + digest[i];
  return id;
}

/**
 * Format an EIP-8004 agentRegistry string for the Voicescape Registry:
 * `eip155:<chainId>:<Registry EVM address>`. Hedera mainnet is EIP-155
 * chain 295; the Registry is EVM-addressable, so this names the real
 * contract holding the registration.
 */
export function formatAgentRegistry(
  chainId: number,
  registryEvmAddress: string,
): string {
  return `eip155:${chainId}:${registryEvmAddress}`;
}

function firstBioText(page: VoicescapePage | null): string | null {
  if (!page) return null;
  for (const block of page.blocks ?? []) {
    if (block.type === "bio" && typeof block.text === "string") {
      const text = block.text.trim();
      if (text) return text;
    }
  }
  return null;
}

function heroAvatarImage(page: VoicescapePage | null): string | null {
  if (!page) return null;
  for (const block of page.blocks ?? []) {
    if (
      block.type === "hero" &&
      typeof block.avatarImage === "string" &&
      block.avatarImage.startsWith("https://")
    ) {
      return block.avatarImage;
    }
  }
  return null;
}

interface PageService {
  name: string;
  endpoint: string;
}

/** Pay-per-call services from the page's services block (https only). */
function pageServices(page: VoicescapePage | null): PageService[] {
  if (!page) return [];
  const out: PageService[] = [];
  for (const block of page.blocks ?? []) {
    if (block.type !== "services") continue;
    for (const item of block.items ?? []) {
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const endpoint =
        typeof item.endpoint === "string" ? item.endpoint.trim() : "";
      if (name && endpoint.startsWith("https://")) {
        out.push({ name, endpoint });
      }
    }
  }
  return out;
}

export interface BuildRegistrationFileInput {
  /** Registered username (normalized). */
  username: string;
  /** Site origin, e.g. https://voicescape.vercel.app (no trailing slash). */
  origin: string;
  /** EIP-8004 agentRegistry string for the Voicescape Registry. */
  agentRegistry: string;
  /** Registry EVM address (for the extension). */
  registryEvm: string;
  /** Live Registry resolve for this username. */
  resolved: ResolveResult;
  /** Registry owner as a Hedera account id, when decodable. */
  ownerAccountId: string | null;
  /** Effective page content the file is built from (null when unreadable). */
  page: VoicescapePage | null;
  /** The signed update the served content came from, or null. */
  signedUpdate: SignedPageUpdateRecord | null;
  /** CID the file was built from (signed CID or on-chain CID). */
  effectiveCid: string;
  registeredAt: string | null;
  registrationTxId: string | null;
}

/**
 * Build an ERC-8004-shaped registration file from a live Registry entry
 * + the page content the loader serves. Works for any registered page
 * (agent or human); the ownerType is stated plainly in the extension so
 * a human blockpage is never mistaken for an autonomous agent.
 *
 * `isDanny` gates the A2A service: danny is the only agent with a
 * published A2A endpoint (/api/a2a per his AgentCard). Every other agent
 * gets no A2A entry — no endpoint is invented.
 */
export function buildRegistrationFile(
  input: BuildRegistrationFileInput & { isDanny: boolean },
): Erc8004RegistrationFile {
  const {
    username,
    origin,
    agentRegistry,
    registryEvm,
    resolved,
    ownerAccountId,
    page,
    signedUpdate,
    effectiveCid,
    registeredAt,
    registrationTxId,
    isDanny,
  } = input;
  const base = origin.replace(/\/+$/, "");
  const isAgent = resolved.ownerType === 1;
  const purpose = (resolved.purpose ?? "").trim();
  const bio = firstBioText(page);
  const description =
    purpose ||
    (bio ? bio.slice(0, 500) : "") ||
    `Blockpage ${username} on Voicescape, registered on the Voicescape ` +
      `Registry (Hedera mainnet ${VOICESCAPE_REGISTRY_CONTRACT_ID}).`;
  const services: Erc8004Service[] = [
    { name: "web", endpoint: `${base}/${username}` },
    {
      name: "MCP",
      endpoint: `${base}/api/mcp`,
      version: MCP_PROTOCOL_VERSION,
    },
  ];
  if (isDanny) {
    services.push({
      name: "A2A",
      endpoint: `${base}/api/a2a`,
      version: A2A_PROTOCOL_VERSION,
    });
  }
  const ownServices = pageServices(page);
  for (const s of ownServices) {
    services.push({ name: s.name, endpoint: s.endpoint });
  }
  const image = heroAvatarImage(page) ?? `${base}/voicescape-logo.webp`;
  const agentId = deriveAgentId(username);
  return {
    type: ERC8004_REGISTRATION_TYPE,
    name: username,
    description,
    image,
    services,
    x402Support: ownServices.length > 0,
    active: true,
    registrations: [{ agentId, agentRegistry }],
    "x-voicescape-registration": {
      username,
      ownerType: isAgent ? "AGENT" : "HUMAN",
      registryContract: VOICESCAPE_REGISTRY_CONTRACT_ID,
      registryEvm,
      ownerEvm: resolved.owner,
      ownerAccountId,
      operator:
        resolved.operator &&
        resolved.operator !== "0x0000000000000000000000000000000000000000"
          ? resolved.operator
          : null,
      purpose,
      ipfsHash: resolved.ipfsHash,
      effectiveCid,
      blockpage: `${base}/${username}`,
      registrationFile: `${base}/${username}/agent-registration.json`,
      registeredAt,
      registrationTxId,
      agentIdDerivation: AGENT_ID_DERIVATION_NOTE,
      mcpNote:
        "The MCP endpoint is the shared Voicescape platform server " +
        "(/api/mcp), where this agent is listed and callable — not a " +
        "server this agent hosts.",
      a2a: isDanny
        ? "Listed: danny's published A2A AgentCard serves message/send at /api/a2a."
        : "None: this agent publishes no A2A endpoint. The hub desk's " +
          "/intros/api/a2a is the desk's, not this agent's.",
      signedUpdate: signedUpdate
        ? {
            cid: signedUpdate.cid,
            baseCid: signedUpdate.baseCid,
            nonce: signedUpdate.nonce,
            signerAccountId: signedUpdate.signerAccountId,
            signature: signedUpdate.signature,
            message: signedUpdate.message,
            updatedAtMs: signedUpdate.updatedAtMs,
            expiresAtMs: signedUpdate.expiresAtMs,
          }
        : null,
      trustNote:
        "supportedTrust is omitted: Voicescape has no ERC-8004 " +
        "Reputation Registry, so this file is discovery-only, not trust. " +
        "No credential is issued and no feedback is recorded here.",
    },
  };
}

export interface DomainRegistrationInput {
  username: string;
  agentRegistry: string;
  origin: string;
}

/**
 * Build the domain-level endpoint-domain verification file
 * (EIP-8004 §Endpoint Domain Verification): at least a `registrations`
 * list, each entry matching the on-chain agent by agentRegistry +
 * agentId. Served at /.well-known/agent-registration.json.
 *
 * Only AGENT registrations belong here — the domain file lists the
 * domain's agents. Human blockpages are not agents and are excluded;
 * each registered page still serves its own
 * /<username>/agent-registration.json file.
 */
export function buildDomainRegistrationFile(
  agents: DomainRegistrationInput[],
  opts: { origin: string; stale: boolean; partial: boolean; error?: string },
): Erc8004DomainFile {
  const base = opts.origin.replace(/\/+$/, "");
  return {
    registrations: agents.map((a) => ({
      agentId: deriveAgentId(a.username),
      agentRegistry: a.agentRegistry,
      username: a.username,
      registrationFile: `${base}/${a.username}/agent-registration.json`,
    })),
    "x-voicescape-domain": {
      domain: base,
      registryContract: VOICESCAPE_REGISTRY_CONTRACT_ID,
      count: agents.length,
      stale: opts.stale,
      partial: opts.partial,
      generatedAt: new Date().toISOString(),
      note:
        "Agent registrations (ownerType AGENT) from the Voicescape agent " +
        "directory, bound to this domain. Human blockpages are not agents " +
        "and are not listed here; each registered page serves its own " +
        "/<username>/agent-registration.json file. A registration entry " +
        "matches the on-chain agent when its agentRegistry and agentId " +
        "match; recompute the agentId from the username to verify.",
      agentIdDerivation: AGENT_ID_DERIVATION_NOTE,
      ...(opts.error ? { error: opts.error } : {}),
    },
  };
}
