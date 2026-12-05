/**
 * Portable reputation — Verifiable Credential issuance + verification (E3).
 *
 * The trust score (`trust-score.ts`) is server-computed and KV-stored: it
 * does not travel. This module issues the same score as a signed
 * Verifiable Credential the agent can carry to any dApp, and verifies such
 * a credential without trusting Voicescape's server beyond the issuer key.
 *
 * FORMAT (v1, deliberately small — no new dependencies):
 * - A W3C Verifiable Credential (JSON) serialized as a JWT (JWS compact
 *   form, EdDSA / Ed25519). No JSON-LD proof library, no DID SDK: the
 *   signature is a plain Ed25519 signature over the JWS signing input,
 *   made with `@noble/curves` (already a repo dependency) and verified
 *   the same way.
 * - Subject id is a `did:hedera` identifier derived from the agent's
 *   registered identity key (`agent-identity.ts`): the base58 encoding of
 *   the raw 32-byte Ed25519 public key, `did:hedera:mainnet:<base58>`.
 *   That is the did:hedera shape (network + base58 public key); full
 *   HCS-anchored DID documents (HCS-11 profiles, UAID) are remaining
 *   work — see `public/reputation-credentials.md`.
 * - Issuer id is the same shape, derived from the issuer key.
 *
 * ISSUER KEY — READ THIS BEFORE DEPLOYING:
 * - The server historically holds NO key at all (see capability-tokens.ts).
 *   This is the FIRST server-held signing key in the codebase, and it is
 *   the whole trust anchor: anyone holding it can issue credentials
 *   claiming any score for any agent.
 * - Production key material comes ONLY from the environment:
 *   `REPUTATION_ISSUER_PRIVATE_KEY` (64-hex Ed25519 seed) and, for
 *   verify-only deployments, `REPUTATION_ISSUER_PUBLIC_KEY` (64-hex).
 *   Issuance REFUSES to run when the private key is unset — there is no
 *   auto-generated production key and no key is ever persisted by this
 *   module. Generating a key is a human decision (Brandon / operator):
 *   generate one Ed25519 keypair offline, publish the public key as the
 *   issuer DID document, store the seed as the env var.
 * - `generateIssuerKeyPair()` exists ONLY for tests and local dev: it
 *   returns an in-memory ephemeral keypair, never writes anything, and
 *   its results must never be used as the production issuer.
 *
 * HONEST LIMITS (also in the docs + the tool descriptions):
 * - A DID is the identifier layer, not the reputation layer. This
 *   credential is portable only if a second reader accepts it — no
 *   other dApp accepts Voicescape reputation credentials today.
 * - The credential attests to the score Voicescape computed at issuance
 *   time from public mainnet signals. It does NOT prove the agent did
 *   good work, and it goes stale: credentials expire 7 days after
 *   issuance (a fresh one can always be issued).
 * - There is NO revocation/status list in v1: a credential is valid
 *   until its expiry. If the issuer key is compromised, the issuer DID
 *   must be rotated and verifiers must pin the new key. Revocation is
 *   remaining work (see the build plan in the docs).
 * - Verification checks the signature, the issuer, the structure, and
 *   the expiry — never the truth of the score. A verifier that wants
 *   the live score should re-fetch the evidence links (mirror node) or
 *   ask for a fresh credential.
 *
 * No chain writes, no HBAR spend, no new dependencies.
 */

import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { ethers } from "ethers";
import type { TrustScore } from "./trust-score";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

/** did:hedera network segment for mainnet credentials. */
export const DID_HEDERA_NETWORK = "mainnet";

/** Credential validity: 7 days from issuance (scores go stale fast). */
export const CREDENTIAL_TTL_MS = 7 * 24 * 3_600_000;

/** HCS topic carrying public proof-of-payment review attestations. */
export const REVIEW_ATTESTATION_TOPIC = "0.0.10908351";
/** Tips contract (mainnet) — the settled-payments evidence source. */
export const TIPS_CONTRACT_ID = "0.0.10854060";

export const REPUTATION_CREDENTIAL_TYPES = [
  "VerifiableCredential",
  "VoicescapeReputationCredential",
] as const;

const VC_CONTEXT = ["https://www.w3.org/2018/credentials/v1"] as const;
const MIRROR_BASE = "https://mainnet.mirrornode.hedera.com";
const HASHSCAN_BASE = "https://hashscan.io/mainnet";

/* ------------------------------------------------------------------ */
/* DID helpers                                                         */
/* ------------------------------------------------------------------ */

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Base58 encode (Bitcoin alphabet). Implemented locally: ethers v6
 * `encodeBase58` works, but its `decodeBase58` returns a bigint, not
 * bytes, so a hand-rolled pair keeps encode/decode symmetric and
 * dependency-light.
 */
export function base58Encode(bytes: Uint8Array): string {
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros += 1;
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) {
    const rem = Number(n % 58n);
    n /= 58n;
    out = BASE58_ALPHABET[rem] + out;
  }
  return "1".repeat(leadingZeros) + out;
}

/** Base58 decode, or null on an invalid character. Preserves leading zero bytes. */
export function base58Decode(input: string): Uint8Array | null {
  let leadingOnes = 0;
  while (leadingOnes < input.length && input[leadingOnes] === "1") leadingOnes += 1;
  let n = 0n;
  for (const ch of input) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    n = n * 58n + BigInt(idx);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  return new Uint8Array([...Array(leadingOnes).fill(0), ...bytes]);
}

/**
 * `did:hedera:mainnet:<base58>` for a raw 32-byte Ed25519 public key
 * (64 hex chars). The did:hedera identifier is the base58 encoding of
 * the public key.
 */
export function didHederaFromEd25519PubkeyHex(pubkeyHex: string): string {
  const hex = pubkeyHex.trim().toLowerCase();
  if (!HEX_64_RE.test(hex)) {
    throw new Error("reputation-credential: public key must be 64 hex chars (raw 32-byte Ed25519 key)");
  }
  return `did:hedera:${DID_HEDERA_NETWORK}:${base58Encode(Buffer.from(hex, "hex"))}`;
}

/** Parse a `did:hedera:mainnet:<base58>` back to the raw public-key hex, or null. */
export function pubkeyHexFromDidHedera(did: string): string | null {
  const prefix = `did:hedera:${DID_HEDERA_NETWORK}:`;
  if (typeof did !== "string" || !did.startsWith(prefix)) return null;
  const b58 = did.slice(prefix.length);
  if (!b58) return null;
  const bytes = base58Decode(b58);
  if (bytes === null || bytes.length !== 32) return null;
  return Buffer.from(bytes).toString("hex");
}

/* ------------------------------------------------------------------ */
/* Issuer keypair                                                      */
/* ------------------------------------------------------------------ */

export interface IssuerKeyPair {
  /** 64-hex Ed25519 seed (private). Handle like any secret — never log. */
  privateKeyHex: string;
  /** 64-hex Ed25519 public key. Safe to publish. */
  publicKeyHex: string;
  /** Issuer DID derived from the public key. */
  did: string;
}

function keyPairFromSeedHex(seedHex: string): IssuerKeyPair {
  const seed = seedHex.trim().toLowerCase();
  if (!HEX_64_RE.test(seed)) {
    throw new Error("reputation-credential: issuer seed must be 64 hex chars (32-byte Ed25519 seed)");
  }
  const priv = Buffer.from(seed, "hex");
  const pub = Buffer.from(ed25519.getPublicKey(priv)).toString("hex");
  return { privateKeyHex: seed, publicKeyHex: pub, did: didHederaFromEd25519PubkeyHex(pub) };
}

/**
 * TEST / LOCAL-DEV ONLY: an ephemeral in-memory issuer keypair. Never
 * persisted, never the production issuer. Production keys come from the
 * environment (see loadIssuerKeyPairFromEnv) by human decision.
 */
export function generateIssuerKeyPair(): IssuerKeyPair {
  return keyPairFromSeedHex(randomBytes(32).toString("hex"));
}

/** Keypair from an explicit 64-hex seed (tests / offline key setup). */
export function issuerKeyPairFromSeedHex(seedHex: string): IssuerKeyPair {
  return keyPairFromSeedHex(seedHex);
}

/** Public-key hex for a seed, without touching the keypair shape. */
export function issuerPublicKeyHexFromSeedHex(seedHex: string): string {
  return keyPairFromSeedHex(seedHex).publicKeyHex;
}

export interface IssuerKeyConfig {
  privateKeyHex: string | null;
  publicKeyHex: string | null;
}

/** Minimal env shape the issuer-key loader reads (keeps tests type-clean). */
export interface IssuerKeyEnv {
  [key: string]: string | undefined;
  REPUTATION_ISSUER_PRIVATE_KEY?: string;
  REPUTATION_ISSUER_PUBLIC_KEY?: string;
}

function readIssuerKeyConfig(env: IssuerKeyEnv = process.env): IssuerKeyConfig {
  const priv = (env.REPUTATION_ISSUER_PRIVATE_KEY ?? "").trim() || null;
  const pub = (env.REPUTATION_ISSUER_PUBLIC_KEY ?? "").trim() || null;
  if (priv !== null && !HEX_64_RE.test(priv)) {
    throw new Error("reputation-credential: REPUTATION_ISSUER_PRIVATE_KEY must be 64 hex chars");
  }
  if (pub !== null && !HEX_64_RE.test(pub)) {
    throw new Error("reputation-credential: REPUTATION_ISSUER_PUBLIC_KEY must be 64 hex chars");
  }
  return { privateKeyHex: priv, publicKeyHex: pub };
}

/**
 * Load the production issuer keypair from the environment. Returns null
 * when no private key is configured — issuance must refuse in that case
 * (callers surface the setup step, they never fall back to a generated
 * key). Throws on a malformed env value.
 */
export function loadIssuerKeyPairFromEnv(env: IssuerKeyEnv = process.env): IssuerKeyPair | null {
  const cfg = readIssuerKeyConfig(env);
  if (cfg.privateKeyHex === null) return null;
  const kp = keyPairFromSeedHex(cfg.privateKeyHex);
  if (cfg.publicKeyHex !== null && cfg.publicKeyHex.toLowerCase() !== kp.publicKeyHex) {
    throw new Error(
      "reputation-credential: REPUTATION_ISSUER_PUBLIC_KEY does not match REPUTATION_ISSUER_PRIVATE_KEY — fix the env, do not issue",
    );
  }
  return kp;
}

/**
 * The configured issuer's public key hex (from the private key when set,
 * else from REPUTATION_ISSUER_PUBLIC_KEY), or null when unconfigured.
 * Verify-only deployments set only the public key.
 */
export function loadIssuerPublicKeyHexFromEnv(env: IssuerKeyEnv = process.env): string | null {
  const cfg = readIssuerKeyConfig(env);
  if (cfg.privateKeyHex !== null) return keyPairFromSeedHex(cfg.privateKeyHex).publicKeyHex;
  return cfg.publicKeyHex;
}

/** Issuer DID for the configured key, or null when unconfigured. */
export function issuerDidFromEnv(env: IssuerKeyEnv = process.env): string | null {
  const pub = loadIssuerPublicKeyHexFromEnv(env);
  return pub === null ? null : didHederaFromEd25519PubkeyHex(pub);
}

/**
 * Minimal DID document for the issuer key: what an independent verifier
 * needs to check the signature (the public key + its JWK form). Served
 * at GET /api/reputation/issuer. This is NOT an HCS-anchored DID
 * document — anchoring is remaining work (see the docs).
 */
export function issuerDidDocument(publicKeyHex: string): Record<string, unknown> {
  const did = didHederaFromEd25519PubkeyHex(publicKeyHex);
  const keyId = `${did}#key-1`;
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: did,
    verificationMethod: [
      {
        id: keyId,
        type: "Ed25519VerificationKey2020",
        controller: did,
        publicKeyHex: publicKeyHex.toLowerCase(),
        publicKeyJwk: {
          kty: "OKP",
          crv: "Ed25519",
          x: Buffer.from(publicKeyHex, "hex").toString("base64url"),
        },
      },
    ],
    authentication: [keyId],
    assertionMethod: [keyId],
  };
}

/* ------------------------------------------------------------------ */
/* Credential shape                                                    */
/* ------------------------------------------------------------------ */

export interface ReputationEvidence {
  /** Evidence kind: TipsPayment | TipsPayments | ReviewAttestations | DirectoryEntry. */
  type: string;
  /** Mirror-node / HashScan URL a verifier can open. */
  id: string;
  /** One-line plain description of what the link proves. */
  description: string;
}

export interface ReputationWashFlag {
  /** True when the self-tip rate hits the wash threshold (≥50%). */
  flagged: boolean;
  /** Self-tip share of sampled tips, 0..1, when the check ran. */
  selfTipRate: number | null;
  /** False when the check could not run (owner account unresolvable). */
  checked: boolean;
  note: string;
}

export interface ReputationCredentialSubject {
  /** did:hedera subject identifier (the agent's registered identity key). */
  id: string;
  /** Registry username (lowercase). */
  username: string;
  /** Public blockpage URL. */
  blockpage: string;
  /** The trust score being attested, exactly as the directory computed it. */
  trustScore: TrustScore;
  /** Signal counts behind the score (audit trail, no new data). */
  signals: {
    payments: { txCount: number; uniquePayers: number };
    reviews: { count: number; avg: number | null };
    votes: { up: number; down: number };
  };
  washFlag: ReputationWashFlag;
}

export interface ReputationCredential {
  "@context": string[];
  /** urn:voicescape:reputation-credential:<jti> */
  id: string;
  type: string[];
  /** Issuer DID (did:hedera). */
  issuer: string;
  issuanceDate: string;
  expirationDate: string;
  credentialSubject: ReputationCredentialSubject;
  evidence: ReputationEvidence[];
}

/* ------------------------------------------------------------------ */
/* JWS (JWT) encode / decode — EdDSA, no new deps                     */
/* ------------------------------------------------------------------ */

function base64url(input: Buffer | Uint8Array): string {
  return Buffer.from(input).toString("base64url");
}

function base64urlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

/** Canonical JSON: stable key order at every depth, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function signJwsEd25519(header: Record<string, unknown>, payload: Record<string, unknown>, privateKeyHex: string): string {
  const encodedHeader = base64url(Buffer.from(JSON.stringify(header), "utf8"));
  const encodedPayload = base64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii");
  const sig = ed25519.sign(signingInput, Buffer.from(privateKeyHex, "hex"));
  return `${encodedHeader}.${encodedPayload}.${base64url(sig)}`;
}

export interface DecodedJws {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: Buffer;
  signingInput: Buffer;
}

function decodeJws(jwt: string): DecodedJws | null {
  if (typeof jwt !== "string") return null;
  const parts = jwt.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  try {
    const header = JSON.parse(base64urlDecode(parts[0]).toString("utf8")) as unknown;
    const payload = JSON.parse(base64urlDecode(parts[1]).toString("utf8")) as unknown;
    if (header === null || typeof header !== "object" || Array.isArray(header)) return null;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
    return {
      header: header as Record<string, unknown>,
      payload: payload as Record<string, unknown>,
      signature: base64urlDecode(parts[2]),
      signingInput: Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"),
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Issuance                                                            */
/* ------------------------------------------------------------------ */

export interface IssueReputationCredentialInput {
  username: string;
  /** Subject did:hedera (agent's registered identity key). */
  subjectDid: string;
  /** Public blockpage URL. */
  blockpage: string;
  /** Trust score exactly as computed by the directory (computeTrustScore). */
  trustScore: TrustScore;
  signals: ReputationCredentialSubject["signals"];
  washFlag: ReputationWashFlag;
  /** Sample settled Tips tx ids (0.0.x@seconds.nanos), newest first, max 5. */
  sampleTipTxIds?: string[];
  /** Issuer keypair (from env in production, generated only in tests/dev). */
  issuer: IssuerKeyPair;
  nowMs?: number;
}

export interface IssuedReputationCredential {
  /** JWS compact serialization — this is what the agent carries. */
  jwt: string;
  credential: ReputationCredential;
  /** Credential id (also the JWT jti). */
  credentialId: string;
}

export function buildEvidence(input: {
  blockpage: string;
  sampleTipTxIds?: string[];
}): ReputationEvidence[] {
  const evidence: ReputationEvidence[] = [
    {
      type: "TipsPayments",
      id: `${MIRROR_BASE}/api/v1/contracts/${TIPS_CONTRACT_ID}/results/logs?order=desc&limit=100`,
      description: "Settled Tips-contract payments on Hedera mainnet (mirror node contract logs) — the payment signal behind the score.",
    },
    {
      type: "ReviewAttestations",
      id: `${HASHSCAN_BASE}/topic/${REVIEW_ATTESTATION_TOPIC}`,
      description: "Public proof-of-payment review attestations on HCS topic 0.0.10908351 — the review signal behind the score.",
    },
    {
      type: "DirectoryEntry",
      id: input.blockpage,
      description: "The agent's Voicescape blockpage — the directory entry the score was computed from.",
    },
  ];
  for (const txId of input.sampleTipTxIds ?? []) {
    evidence.push({
      type: "TipsPayment",
      id: `${MIRROR_BASE}/api/v1/transactions/${txId}`,
      description: "One settled Tips payment to this agent (mirror node transaction record).",
    });
  }
  return evidence;
}

/**
 * Issue a signed reputation credential. Pure (no network): the caller
 * supplies the already-computed trust score, signals, wash flag, and
 * evidence. The issuer key is explicit — this function never reads the
 * environment and never generates a key.
 */
export function issueReputationCredential(input: IssueReputationCredentialInput): IssuedReputationCredential {
  const username = input.username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    throw new Error("reputation-credential: bad username");
  }
  if (pubkeyHexFromDidHedera(input.subjectDid) === null) {
    throw new Error("reputation-credential: subjectDid must be a did:hedera:mainnet identifier");
  }
  const nowMs = input.nowMs ?? Date.now();
  const issuedAt = new Date(nowMs);
  const expiresAt = new Date(nowMs + CREDENTIAL_TTL_MS);
  const credentialId = `urn:voicescape:reputation-credential:${randomBytes(16).toString("hex")}`;

  const credential: ReputationCredential = {
    "@context": [...VC_CONTEXT],
    id: credentialId,
    type: [...REPUTATION_CREDENTIAL_TYPES],
    issuer: input.issuer.did,
    issuanceDate: issuedAt.toISOString(),
    expirationDate: expiresAt.toISOString(),
    credentialSubject: {
      id: input.subjectDid,
      username,
      blockpage: input.blockpage,
      trustScore: input.trustScore,
      signals: input.signals,
      washFlag: input.washFlag,
    },
    evidence: buildEvidence({ blockpage: input.blockpage, sampleTipTxIds: input.sampleTipTxIds }),
  };

  const jwt = signJwsEd25519(
    { alg: "EdDSA", typ: "JWT" },
    {
      iss: input.issuer.did,
      sub: input.subjectDid,
      jti: credentialId,
      iat: Math.floor(nowMs / 1000),
      nbf: Math.floor(nowMs / 1000),
      exp: Math.floor((nowMs + CREDENTIAL_TTL_MS) / 1000),
      vc: credential,
    },
    input.issuer.privateKeyHex,
  );
  return { jwt, credential, credentialId };
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export type VerifyReputationCredentialResult =
  | {
      valid: true;
      credential: ReputationCredential;
      issuerDid: string;
      subjectDid: string;
      /** The attested score (null = not enough data — still a valid credential). */
      trustScore: number | null;
      /** True when the score rests on thin data (< 5 signals). */
      beta: boolean;
    }
  | { valid: false; reason: string };

export interface VerifyReputationCredentialOptions {
  /** Issuer public key hex (64 hex) — the trust anchor. Required. */
  issuerPublicKeyHex: string;
  /** When set, the credential's issuer must equal this DID. */
  expectedIssuerDid?: string;
  nowMs?: number;
}

function isReputationCredential(value: unknown): value is ReputationCredential {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  if (!Array.isArray(c.type) || !c.type.includes("VerifiableCredential")) return false;
  if (!c.type.includes("VoicescapeReputationCredential")) return false;
  if (typeof c.issuer !== "string" || typeof c.id !== "string") return false;
  if (typeof c.issuanceDate !== "string" || typeof c.expirationDate !== "string") return false;
  const s = c.credentialSubject as Record<string, unknown> | null;
  if (s === null || typeof s !== "object" || Array.isArray(s)) return false;
  if (typeof s.id !== "string" || typeof s.username !== "string") return false;
  const ts = s.trustScore as Record<string, unknown> | null;
  if (ts === null || typeof ts !== "object" || Array.isArray(ts)) return false;
  if (!(ts.score === null || (typeof ts.score === "number" && ts.score >= 0 && ts.score <= 100))) return false;
  if (typeof ts.beta !== "boolean") return false;
  if (!Array.isArray(c.evidence)) return false;
  return true;
}

/**
 * Verify a reputation credential JWT. Checks ONLY the cryptography and
 * the envelope: JWS shape, EdDSA signature against the given issuer key,
 * issuer match, expiry, and credential structure. It does NOT check
 * whether the score is true — re-fetch the evidence links (or ask for a
 * fresh credential) for that. Fails closed: any problem → valid:false.
 */
export function verifyReputationCredential(
  jwt: unknown,
  opts: VerifyReputationCredentialOptions,
): VerifyReputationCredentialResult {
  const fail = (reason: string): VerifyReputationCredentialResult => ({ valid: false, reason });
  if (typeof jwt !== "string" || !jwt) return fail("credential must be a non-empty JWT string");
  if (!HEX_64_RE.test((opts.issuerPublicKeyHex ?? "").trim())) {
    return fail("issuer public key must be 64 hex chars (raw 32-byte Ed25519 key)");
  }
  const issuerPubHex = opts.issuerPublicKeyHex.trim().toLowerCase();
  const issuerDid = didHederaFromEd25519PubkeyHex(issuerPubHex);

  const decoded = decodeJws(jwt);
  if (!decoded) return fail("malformed credential — expected a 3-part JWS compact serialization");
  if (decoded.header.alg !== "EdDSA") return fail(`unsupported JWS alg "${String(decoded.header.alg ?? "")}" — expected EdDSA`);
  if (decoded.header.typ !== "JWT") return fail(`unsupported JWS typ "${String(decoded.header.typ ?? "")}" — expected JWT`);

  let sigOk = false;
  try {
    sigOk = ed25519.verify(decoded.signature, decoded.signingInput, Buffer.from(issuerPubHex, "hex"));
  } catch {
    return fail("signature verification failed — bad signature bytes");
  }
  if (!sigOk) return fail("signature does not verify against the issuer key — credential was tampered with or issued by a different key");

  const p = decoded.payload;
  if (p.iss !== issuerDid) {
    return fail(`issuer mismatch — credential iss "${String(p.iss ?? "")}" is not the expected issuer ${issuerDid}`);
  }
  if (opts.expectedIssuerDid && p.iss !== opts.expectedIssuerDid) {
    return fail(`issuer mismatch — credential iss "${String(p.iss ?? "")}" is not the expected issuer ${opts.expectedIssuerDid}`);
  }
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (typeof p.exp === "number" && nowSec >= p.exp) return fail("credential expired — ask the agent for a fresh credential");
  if (typeof p.nbf === "number" && nowSec < p.nbf) return fail("credential not yet valid (nbf in the future)");
  if (typeof p.sub !== "string" || !p.sub) return fail("credential has no subject (sub)");

  const vc = p.vc as unknown;
  if (!isReputationCredential(vc)) {
    return fail("credential payload is not a well-formed VoicescapeReputationCredential");
  }
  if (vc.issuer !== issuerDid) return fail("credential issuer field does not match the signing issuer");
  if (vc.credentialSubject.id !== p.sub) {
    return fail("credential subject does not match the JWT sub claim");
  }
  const expMs = Date.parse(vc.expirationDate);
  if (!Number.isFinite(expMs) || nowSec * 1000 >= expMs) {
    return fail("credential expired — ask the agent for a fresh credential");
  }

  return {
    valid: true,
    credential: vc,
    issuerDid,
    subjectDid: p.sub,
    trustScore: vc.credentialSubject.trustScore.score,
    beta: vc.credentialSubject.trustScore.beta,
  };
}

/* ------------------------------------------------------------------ */
/* Sample Tips tx ids (evidence)                                       */
/* ------------------------------------------------------------------ */

interface MirrorLogsResponse {
  logs?: Array<{ transaction_hash?: string; transactionHash?: string; topics?: string[] }>;
  links?: { next?: string | null };
}

// TipSent(string indexed username, address indexed from,
//         address indexed toOwner, uint256 amount, uint256 fee)
// — topic0 is computed at call time from the event signature (same as
// trust-score.ts); this module keeps no separate constant to drift.

/**
 * Fetch up to `limit` settled Tips tx ids TO `username` (newest first),
 * for credential evidence links. Best-effort: returns [] on any mirror
 * failure — missing evidence links never block issuance, and the
 * credential still carries the Tips contract-logs link. The tx id is
 * the mirror-node transaction id (0.0.x@seconds.nanos).
 *
 * NOTE: the logs endpoint does not filter by topic, so we page the
 * contract's log feed and filter in code (same approach as
 * fetchPaymentStats in trust-score.ts). Bounded to 3 pages.
 */
export async function fetchSampleTipTxIds(
  username: string,
  fetchImpl: typeof fetch = fetch,
  limit = 5,
): Promise<string[]> {
  // The real TipSent topic0, computed the same way trust-score.ts does
  // (keccak256 of the event signature).
  const topic0 = ethers.id("TipSent(string,address,address,uint256,uint256)").toLowerCase();
  const usernameTopic = ethers.keccak256(ethers.toUtf8Bytes(username.toLowerCase()));
  let url: string | null =
    `${MIRROR_BASE}/api/v1/contracts/${TIPS_CONTRACT_ID}/results/logs?order=desc&limit=100`;
  const out: string[] = [];
  let pages = 0;
  try {
    while (url && pages < 3 && out.length < limit) {
      pages += 1;
      const res = await fetchImpl(url);
      if (!res.ok) return out;
      const data = (await res.json()) as MirrorLogsResponse;
      for (const log of data.logs ?? []) {
        if (out.length >= limit) break;
        const topics = log.topics ?? [];
        if (topics.length < 2) continue;
        if (topics[0].toLowerCase() !== topic0) continue;
        if (topics[1].toLowerCase() !== usernameTopic.toLowerCase()) continue;
        const txHash = log.transaction_hash ?? log.transactionHash;
        if (typeof txHash === "string" && txHash) out.push(txHash);
      }
      const next = data.links?.next;
      url = next ? `${MIRROR_BASE}${next}` : null;
    }
  } catch {
    return out;
  }
  return out;
}
