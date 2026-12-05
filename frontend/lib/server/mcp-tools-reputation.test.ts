import { describe, expect, it } from "vitest";
import {
  issueReputationCredentialTool,
  verifyReputationCredentialTool,
  type ReputationToolDeps,
} from "./mcp-tools-reputation";
import {
  generateIssuerKeyPair,
  issueReputationCredential,
  verifyReputationCredential,
  type ReputationWashFlag,
} from "./reputation-credential";
import type { DirectoryAgent } from "./agents-directory";
import type { TrustScore } from "./trust-score";

const NOW_MS = Date.parse("2026-12-05T12:00:00.000Z");

function fakeTrust(score: number | null = 42): TrustScore {
  return {
    score,
    beta: true,
    basis: "on-chain",
    components: {
      payments: { txCount: 3, uniquePayers: 2, score: 0.2 },
      reviews: { count: 1, avg: 5, score: 0.64 },
      votes: { up: 2, down: 0, score: 0.1 },
      tenure: { days: 30, score: 0.082 },
    },
    note: "Beta — limited on-chain history.",
    computedAt: new Date(NOW_MS).toISOString(),
  };
}

function fakeAgent(username = "bacon"): DirectoryAgent {
  return {
    username,
    // Long-zero EVM form of 0.0.10424063 (decodes locally, no mirror call).
    owner: "0x00000000000000000000000000000000009f0eff",
    pageUrl: "https://voicescape.vercel.app/agents/bacon",
    trust: fakeTrust(),
  } as DirectoryAgent;
}

const WASH_CLEAN: ReputationWashFlag = {
  flagged: false,
  selfTipRate: 0,
  checked: true,
  note: "0 of 3 sampled tips are self-tips — no wash pattern detected.",
};

const EMPTY_LOGS_FETCH = (async () => ({
  ok: true,
  json: async () => ({ logs: [], links: { next: null } }),
})) as unknown as typeof fetch;

function issueDeps(overrides: Partial<ReputationToolDeps> = {}): ReputationToolDeps {
  const issuer = generateIssuerKeyPair();
  return {
    issuerKeyPair: issuer,
    host: "voicescape.vercel.app",
    getDirectoryAgent: async (u) => (u === "bacon" ? fakeAgent() : null),
    getIdentityKeyHex: async (u) => (u === "bacon" ? generateIssuerKeyPair().publicKeyHex : null),
    checkWash: async () => WASH_CLEAN,
    fetchImpl: EMPTY_LOGS_FETCH,
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe("issue_reputation_credential tool", () => {
  it("refuses when no issuer key is configured (no auto-generated production key)", async () => {
    const res = await issueReputationCredentialTool(
      { username: "bacon" },
      issueDeps({ issuerKeyPair: null }),
    );
    expect("error" in res && res.error).toMatch(/REPUTATION_ISSUER_PRIVATE_KEY/);
  });

  it("refuses an unregistered agent", async () => {
    const res = await issueReputationCredentialTool({ username: "ghost" }, issueDeps());
    expect("error" in res && res.error).toMatch(/no registered agent/);
  });

  it("refuses when the agent has no registered identity key, pointing at registration", async () => {
    const res = await issueReputationCredentialTool(
      { username: "bacon" },
      issueDeps({ getIdentityKeyHex: async () => null }),
    );
    expect("error" in res && res.error).toMatch(/no registered identity key/);
    expect("error" in res && res.error).toMatch(/POST \/api\/agents\/\[agent\]\/identity/);
  });

  it("issues a credential whose JWT verifies and reports the directory score", async () => {
    const deps = issueDeps();
    const res = await issueReputationCredentialTool({ username: "bacon" }, deps);
    expect("error" in res).toBe(false);
    if (!("ok" in res && res.ok)) return;
    expect(res.subject_did.startsWith("did:hedera:mainnet:")).toBe(true);
    expect(res.credential.credentialSubject.trustScore.score).toBe(42);
    expect(res.credential.credentialSubject.washFlag).toEqual(WASH_CLEAN);
    expect(res.expires_in_days).toBe(7);

    // The issued JWT verifies against the issuer key and reports the score.
    const verified = verifyReputationCredential(res.credential_jwt, {
      issuerPublicKeyHex: deps.issuerKeyPair!.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(verified.valid).toBe(true);
    if (verified.valid) {
      expect(verified.trustScore).toBe(42);
      expect(verified.subjectDid).toBe(res.subject_did);
    }
  });

  it("carries wash-flagged state when the wash check flags the agent", async () => {
    const flagged: ReputationWashFlag = {
      flagged: true,
      selfTipRate: 0.6,
      checked: true,
      note: "3 of 5 sampled tips are self-tips — possible wash pattern (threshold ≥50%).",
    };
    const res = await issueReputationCredentialTool(
      { username: "bacon" },
      issueDeps({ checkWash: async () => flagged }),
    );
    if (!("ok" in res && res.ok)) throw new Error("expected issuance to succeed");
    expect(res.credential.credentialSubject.washFlag.flagged).toBe(true);
    expect(res.credential.credentialSubject.washFlag.selfTipRate).toBe(0.6);
  });
});

describe("verify_reputation_credential tool", () => {
  function genuineJwt(): { jwt: string; issuerPub: string } {
    const issuer = generateIssuerKeyPair();
    const subject = generateIssuerKeyPair();
    const { jwt } = issueReputationCredential({
      username: "bacon",
      subjectDid: subject.did,
      blockpage: "https://voicescape.vercel.app/agents/bacon",
      trustScore: fakeTrust(),
      signals: {
        payments: { txCount: 3, uniquePayers: 2 },
        reviews: { count: 1, avg: 5 },
        votes: { up: 2, down: 0 },
      },
      washFlag: WASH_CLEAN,
      issuer,
      nowMs: NOW_MS,
    });
    return { jwt, issuerPub: issuer.publicKeyHex };
  }

  it("accepts a genuine credential and reports the score", async () => {
    const { jwt, issuerPub } = genuineJwt();
    const res = await verifyReputationCredentialTool(
      { credential: jwt, issuer_public_key: issuerPub },
      { nowMs: NOW_MS },
    );
    expect(res).toMatchObject({ ok: true, valid: true, trust_score: 42, username: "bacon" });
  });

  it("rejects a tampered credential", async () => {
    const { jwt, issuerPub } = genuineJwt();
    const parts = jwt.split(".");
    // Change the attested score inside the payload WITHOUT re-signing:
    // the JSON stays valid, so only the signature check can catch it.
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      vc: { credentialSubject: { trustScore: { score: number } } };
    };
    payload.vc.credentialSubject.trustScore.score = 99;
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${parts[2]}`;
    const res = await verifyReputationCredentialTool(
      { credential: tampered, issuer_public_key: issuerPub },
      { nowMs: NOW_MS },
    );
    expect(res).toMatchObject({ ok: true, valid: false });
    if ("valid" in res && !res.valid) expect(res.reason).toMatch(/signature does not verify/);
  });

  it("errors when no issuer key is available anywhere (verifier must pin the key)", async () => {
    const { jwt } = genuineJwt();
    const res = await verifyReputationCredentialTool(
      { credential: jwt },
      { nowMs: NOW_MS, issuerPublicKeyHex: null },
    );
    // Env in the test runner has no REPUTATION_ISSUER_PUBLIC_KEY, so the
    // tool must fail with the key-pinning guidance, not a false verdict.
    expect("error" in res && res.error).toMatch(/no issuer key available/);
  });
});
