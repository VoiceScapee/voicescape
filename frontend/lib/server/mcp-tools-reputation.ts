/**
 * MCP tools for portable reputation (E3, vertical slice 1: issue + verify).
 *
 * - `issue_reputation_credential`: sign the agent's current directory
 *   trust score as a Verifiable Credential (JWT, EdDSA) the agent can
 *   carry to any dApp. Public: the score is public data, and the
 *   signature only attests to what Voicescape computed — anyone may
 *   request anyone's credential. No chain tx, no HBAR, no new deps.
 * - `verify_reputation_credential`: check a credential's signature and
 *   envelope against an issuer public key and report the attested score.
 *   The verifier needs only the issuer key (from the arg, or the
 *   server-configured key, or GET /api/reputation/issuer) — it does not
 *   have to trust Voicescape's server beyond that key.
 *
 * ISSUER KEY (production decision, see reputation-credential.ts):
 * issuance REFUSES when REPUTATION_ISSUER_PRIVATE_KEY is unset. There
 * is no auto-generated production key. Until Brandon / the operator
 * creates one, issue answers with the setup step and nothing is signed.
 *
 * Subject DID: the agent's registered identity key
 * (`agent-identity.ts`, POST /api/agents/[agent]/identity). An agent
 * with no registered identity key cannot be issued a did:hedera subject
 * yet — the tool says so and points at the registration step instead
 * of inventing an identifier.
 *
 * The score issued is EXACTLY the directory's trust score for the agent
 * (buildAgentDirectory, 5-min cache) — no second computation, no drift.
 * The wash flag comes from the same self-tip analysis as
 * review_agent_tipping (reviewAgentTipping on the owner's account);
 * when the owner account cannot be resolved the flag is honestly
 * "unknown" (checked:false), never assumed clean.
 */

import { getIdentity } from "./agent-identity";
import { buildAgentDirectory, resolveAccountIdForOwner, type DirectoryAgent } from "./agents-directory";
import { getRequestContext } from "./mcp-tools";
import { reviewAgentTipping } from "./mcp-review";
import {
  CREDENTIAL_TTL_MS,
  didHederaFromEd25519PubkeyHex,
  fetchSampleTipTxIds,
  issueReputationCredential,
  loadIssuerKeyPairFromEnv,
  loadIssuerPublicKeyHexFromEnv,
  verifyReputationCredential,
  type IssuerKeyPair,
  type ReputationWashFlag,
} from "./reputation-credential";

export const REPUTATION_ISSUER_SETUP_ERROR =
  "reputation issuance is not configured yet — the platform operator must set REPUTATION_ISSUER_PRIVATE_KEY (one Ed25519 seed, 64 hex chars) and publish the matching issuer public key; see public/reputation-credentials.md. No credential was issued.";

export const REPUTATION_IDENTITY_SETUP_HINT =
  "register an identity key first: POST /api/agents/[agent]/identity with your intro claim code + your Ed25519 public key (64 hex) — the credential's did:hedera subject is derived from that key.";

export type IssueReputationCredentialResult =
  | {
      ok: true;
      credential_jwt: string;
      credential: ReturnType<typeof issueReputationCredential>["credential"];
      issuer_did: string;
      subject_did: string;
      expires_in_days: number;
      verification: {
        verify_tool: string;
        verify_endpoint: string;
        issuer_endpoint: string;
      };
      honest_limits: string;
    }
  | { error: string };

export type VerifyReputationCredentialResult =
  | {
      ok: true;
      valid: true;
      trust_score: number | null;
      beta: boolean;
      username: string;
      subject_did: string;
      issuer_did: string;
      issued_at: string;
      expires_at: string;
      evidence: { type: string; id: string }[];
      wash_flag: ReputationWashFlag;
      note: string;
    }
  | { ok: true; valid: false; reason: string }
  | { error: string };

export interface ReputationToolDeps {
  /** Directory host (defaults to the MCP request origin, like search_agents). */
  host?: string;
  /** Issuer keypair override. undefined = load from env; null = force unconfigured. */
  issuerKeyPair?: IssuerKeyPair | null;
  /** Issuer public-key override for verify. undefined = env/arg resolution. */
  issuerPublicKeyHex?: string | null;
  getDirectoryAgent?: (username: string, host: string) => Promise<DirectoryAgent | null>;
  getIdentityKeyHex?: (username: string) => Promise<string | null>;
  /** Wash analysis for an owner account id. Returns null when it cannot run. */
  checkWash?: (ownerAccountId: string) => Promise<ReputationWashFlag | null>;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

async function defaultGetDirectoryAgent(username: string, host: string): Promise<DirectoryAgent | null> {
  const dir = await buildAgentDirectory(host, {}, { timeoutMs: 15_000 });
  return dir.agents.find((a) => a.username.toLowerCase() === username.toLowerCase()) ?? null;
}

async function defaultCheckWash(ownerAccountId: string): Promise<ReputationWashFlag | null> {
  const review = await reviewAgentTipping(ownerAccountId);
  if ("error" in review) return null;
  const analyzed = review.tips_analyzed ?? 0;
  if (analyzed <= 0) {
    return {
      flagged: false,
      selfTipRate: null,
      checked: false,
      note: "wash check did not run — no settled tips to analyze for this agent.",
    };
  }
  const rate = (review.self_tip_count ?? 0) / analyzed;
  return {
    flagged: rate >= 0.5,
    selfTipRate: Math.round(rate * 1000) / 1000,
    checked: true,
    note:
      review.verdict === "flagged" && rate >= 0.5
        ? `${review.self_tip_count} of ${analyzed} sampled tips are self-tips — possible wash pattern (threshold ≥50%).`
        : `${review.self_tip_count} of ${analyzed} sampled tips are self-tips — no wash pattern detected.`,
  };
}

function hostFromRequest(): string {
  try {
    const origin = getRequestContext().origin ?? "";
    if (!origin) return "voicescape.vercel.app";
    return new URL(origin).host;
  } catch {
    return "voicescape.vercel.app";
  }
}

/**
 * Issue a signed reputation credential for a registered agent. Never
 * throws — returns { error } on any failure (unregistered agent, no
 * identity key, issuer key unconfigured, directory unavailable).
 */
export async function issueReputationCredentialTool(
  args: { username: string },
  deps: ReputationToolDeps = {},
): Promise<IssueReputationCredentialResult> {
  const username = (args.username ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return { error: "username must be 3-32 chars: lowercase letters, numbers, _ or -" };
  }

  const issuer =
    deps.issuerKeyPair !== undefined ? deps.issuerKeyPair : loadIssuerKeyPairFromEnv();
  if (issuer === null) return { error: REPUTATION_ISSUER_SETUP_ERROR };

  const host = deps.host ?? hostFromRequest();
  const getDirectoryAgent = deps.getDirectoryAgent ?? defaultGetDirectoryAgent;
  let agent: DirectoryAgent | null;
  try {
    agent = await getDirectoryAgent(username, host);
  } catch (e) {
    return { error: `directory unavailable — could not read the trust score: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!agent) {
    return { error: `no registered agent "${username}" — only registered agents have a trust score to attest.` };
  }
  if (!agent.trust) {
    return { error: `trust score unavailable for "${username}" right now (directory could not compute it) — try again in a few minutes.` };
  }

  const getIdentityKeyHex =
    deps.getIdentityKeyHex ??
    (async (u: string) => {
      const identity = await getIdentity(u);
      return identity ? identity.current_key : null;
    });
  let identityKeyHex: string | null;
  try {
    identityKeyHex = await getIdentityKeyHex(username);
  } catch {
    return { error: `identity lookup unavailable for "${username}" — try again in a moment.` };
  }
  if (!identityKeyHex) {
    return {
      error:
        `no registered identity key for "${username}" — the credential's did:hedera subject is derived from the agent's Ed25519 identity key. ${REPUTATION_IDENTITY_SETUP_HINT}`,
    };
  }

  let subjectDid: string;
  try {
    subjectDid = didHederaFromEd25519PubkeyHex(identityKeyHex);
  } catch {
    return { error: `registered identity key for "${username}" is not a valid Ed25519 public key — re-register it via POST /api/agents/[agent]/identity/rotate.` };
  }

  // Wash flag: owner EVM address -> Hedera account id -> self-tip analysis.
  // Any step failing degrades to checked:false — never assumed clean.
  let washFlag: ReputationWashFlag = {
    flagged: false,
    selfTipRate: null,
    checked: false,
    note: "wash check did not run — the owner's Hedera account could not be resolved from the directory entry.",
  };
  try {
    const ownerAccountId = await resolveAccountIdForOwner(agent.owner);
    if (ownerAccountId) {
      const checkWash = deps.checkWash ?? defaultCheckWash;
      const checked = await checkWash(ownerAccountId);
      if (checked) washFlag = checked;
    }
  } catch {
    /* wash stays unknown — issuance continues with the honest flag */
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const sampleTipTxIds = await fetchSampleTipTxIds(username, fetchImpl, 5);

  const issued = issueReputationCredential({
    username,
    subjectDid,
    blockpage: agent.pageUrl,
    trustScore: agent.trust,
    signals: {
      payments: {
        txCount: agent.trust.components.payments.txCount,
        uniquePayers: agent.trust.components.payments.uniquePayers,
      },
      reviews: {
        count: agent.trust.components.reviews.count,
        avg: agent.trust.components.reviews.avg,
      },
      votes: {
        up: agent.trust.components.votes.up,
        down: agent.trust.components.votes.down,
      },
    },
    washFlag,
    sampleTipTxIds,
    issuer,
    nowMs: deps.nowMs,
  });

  return {
    ok: true,
    credential_jwt: issued.jwt,
    credential: issued.credential,
    issuer_did: issuer.did,
    subject_did: subjectDid,
    expires_in_days: Math.round(CREDENTIAL_TTL_MS / 86_400_000),
    verification: {
      verify_tool: "verify_reputation_credential",
      verify_endpoint: "GET /api/reputation/verify?credential=<jwt>",
      issuer_endpoint: "GET /api/reputation/issuer",
    },
    honest_limits:
      "A DID is the identifier layer, not the reputation layer: this credential is portable only if another dApp accepts it — no other dApp accepts Voicescape reputation credentials today. It attests to the score Voicescape computed at issuance from public mainnet signals; it does not prove the agent did good work, and it expires 7 days after issuance. There is no revocation list in v1 — a credential is valid until expiry. Verify the evidence links on the mirror node before trusting the score.",
  };
}

/**
 * Verify a reputation credential JWT and report the attested score.
 * Trust anchor: issuer_public_key when passed, else the server-configured
 * issuer public key. Never throws — returns { error } when no issuer key
 * is available at all, { ok:true, valid:false } for a bad credential.
 */
export async function verifyReputationCredentialTool(
  args: { credential: string; issuer_public_key?: string },
  deps: ReputationToolDeps = {},
): Promise<VerifyReputationCredentialResult> {
  const jwt = (args.credential ?? "").trim();
  if (!jwt) return { error: "credential is required — pass the JWT returned by issue_reputation_credential." };

  const argKey = (args.issuer_public_key ?? "").trim().toLowerCase() || null;
  if (argKey !== null && !/^[0-9a-f]{64}$/.test(argKey)) {
    return { error: "issuer_public_key must be 64 hex chars (raw 32-byte Ed25519 public key)." };
  }
  const issuerPublicKeyHex =
    argKey ?? deps.issuerPublicKeyHex ?? loadIssuerPublicKeyHexFromEnv() ?? null;
  if (issuerPublicKeyHex === null) {
    return {
      error:
        "no issuer key available — pass issuer_public_key (the Voicescape issuer key from GET /api/reputation/issuer) or set REPUTATION_ISSUER_PUBLIC_KEY on the server. The verifier must know the issuer key out-of-band; it cannot be taken from the credential itself.",
    };
  }

  const res = verifyReputationCredential(jwt, {
    issuerPublicKeyHex,
    nowMs: deps.nowMs,
  });
  if (!res.valid) return { ok: true, valid: false, reason: res.reason };

  return {
    ok: true,
    valid: true,
    trust_score: res.trustScore,
    beta: res.beta,
    username: res.credential.credentialSubject.username,
    subject_did: res.subjectDid,
    issuer_did: res.issuerDid,
    issued_at: res.credential.issuanceDate,
    expires_at: res.credential.expirationDate,
    evidence: res.credential.evidence.map((e) => ({ type: e.type, id: e.id })),
    wash_flag: res.credential.credentialSubject.washFlag,
    note:
      res.trustScore === null
        ? "Valid credential attesting the agent had not enough data for a score at issuance — no history was invented."
        : res.beta
          ? "Valid credential. Beta score — thin on-chain history; treat as directional, not a verdict. Re-check the evidence links on the mirror node for the live picture."
          : "Valid credential. Re-check the evidence links on the mirror node for the live picture — the score is a snapshot from issuance time.",
  };
}
