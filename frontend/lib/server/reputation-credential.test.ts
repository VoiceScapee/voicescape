import { describe, expect, it } from "vitest";
import { ethers } from "ethers";
import { ed25519 } from "@noble/curves/ed25519";
import {
  CREDENTIAL_TTL_MS,
  base58Decode,
  base58Encode,
  buildEvidence,
  didHederaFromEd25519PubkeyHex,
  fetchSampleTipTxIds,
  generateIssuerKeyPair,
  issueReputationCredential,
  issuerDidDocument,
  issuerKeyPairFromSeedHex,
  loadIssuerKeyPairFromEnv,
  pubkeyHexFromDidHedera,
  verifyReputationCredential,
  type ReputationWashFlag,
} from "./reputation-credential";
import type { TrustScore } from "./trust-score";

const NOW_MS = Date.parse("2026-12-05T12:00:00.000Z");

function sampleTrustScore(): TrustScore {
  return {
    score: 42,
    beta: true,
    basis: "on-chain",
    components: {
      payments: { txCount: 3, uniquePayers: 2, score: 0.2 },
      reviews: { count: 1, avg: 5, score: 0.64 },
      votes: { up: 2, down: 0, score: 0.1 },
      tenure: { days: 30, score: 0.082 },
    },
    note: "Beta — limited on-chain history; treat as directional, not a verdict.",
    computedAt: new Date(NOW_MS).toISOString(),
  };
}

const WASH: ReputationWashFlag = {
  flagged: false,
  selfTipRate: 0,
  checked: true,
  note: "0 of 3 sampled tips are self-tips — no wash pattern detected.",
};

function issueForTest(overrides: Partial<Parameters<typeof issueReputationCredential>[0]> = {}) {
  const issuer = generateIssuerKeyPair();
  const subjectKey = generateIssuerKeyPair();
  const issued = issueReputationCredential({
    username: "bacon",
    subjectDid: subjectKey.did,
    blockpage: "https://voicescape.vercel.app/agents/bacon",
    trustScore: sampleTrustScore(),
    signals: {
      payments: { txCount: 3, uniquePayers: 2 },
      reviews: { count: 1, avg: 5 },
      votes: { up: 2, down: 0 },
    },
    washFlag: WASH,
    sampleTipTxIds: ["0.0.10854060@1764930000.000000000"],
    issuer,
    nowMs: NOW_MS,
    ...overrides,
  });
  return { issued, issuer, subjectKey };
}

/** Decode a JWT payload without verifying (test helper only). */
function decodePayload(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
}

/** Re-sign a tampered payload with the ORIGINAL issuer key (tests structural checks, not the signature). */
function reSignWithTamperedPayload(jwt: string, mutate: (p: Record<string, unknown>) => void, issuerSeedHex: string): string {
  const parts = jwt.split(".");
  const payload = decodePayload(jwt);
  mutate(payload);
  const signingInput = Buffer.from(
    `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`,
    "ascii",
  );
  const sig = ed25519.sign(signingInput, Buffer.from(issuerSeedHex, "hex"));
  return `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${Buffer.from(sig).toString("base64url")}`;
}

describe("did:hedera subject identifiers", () => {
  it("derives a did:hedera:mainnet identifier and round-trips the public key", () => {
    const kp = generateIssuerKeyPair();
    expect(kp.did.startsWith("did:hedera:mainnet:")).toBe(true);
    expect(pubkeyHexFromDidHedera(kp.did)).toBe(kp.publicKeyHex);
  });

  it("rejects a non-hex public key", () => {
    expect(() => didHederaFromEd25519PubkeyHex("not-a-key")).toThrow(/64 hex/);
  });

  it("base58 round-trips arbitrary 32-byte keys, including leading zeros", () => {
    for (let i = 0; i < 50; i++) {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      expect(base58Decode(base58Encode(bytes))).toEqual(bytes);
      const hex = Buffer.from(bytes).toString("hex");
      expect(pubkeyHexFromDidHedera(didHederaFromEd25519PubkeyHex(hex))).toBe(hex);
    }
    const zeroKey = "00".repeat(32);
    expect(pubkeyHexFromDidHedera(didHederaFromEd25519PubkeyHex(zeroKey))).toBe(zeroKey);
    expect(base58Decode("0OIl")).toBeNull();
  });

  it("returns null for a malformed DID", () => {
    expect(pubkeyHexFromDidHedera("did:hedera:testnet:abc")).toBeNull();
    expect(pubkeyHexFromDidHedera("https://example.com/x")).toBeNull();
  });
});

describe("issueReputationCredential", () => {
  it("produces a well-formed credential with the right claims", () => {
    const { issued, issuer, subjectKey } = issueForTest();
    const c = issued.credential;

    expect(c.type).toContain("VerifiableCredential");
    expect(c.type).toContain("VoicescapeReputationCredential");
    expect(c.issuer).toBe(issuer.did);
    expect(c.credentialSubject.id).toBe(subjectKey.did);
    expect(c.credentialSubject.username).toBe("bacon");
    expect(c.credentialSubject.trustScore.score).toBe(42);
    expect(c.credentialSubject.trustScore.beta).toBe(true);
    expect(c.credentialSubject.trustScore.basis).toBe("on-chain");
    expect(c.credentialSubject.signals.payments).toEqual({ txCount: 3, uniquePayers: 2 });
    expect(c.credentialSubject.signals.reviews).toEqual({ count: 1, avg: 5 });
    expect(c.credentialSubject.signals.votes).toEqual({ up: 2, down: 0 });
    expect(c.credentialSubject.washFlag.flagged).toBe(false);
    expect(c.issuanceDate).toBe(new Date(NOW_MS).toISOString());
    expect(Date.parse(c.expirationDate) - Date.parse(c.issuanceDate)).toBe(CREDENTIAL_TTL_MS);

    // Evidence: Tips logs + review attestations + directory entry + sample tx.
    const types = c.evidence.map((e) => e.type);
    expect(types).toContain("TipsPayments");
    expect(types).toContain("ReviewAttestations");
    expect(types).toContain("DirectoryEntry");
    expect(types).toContain("TipsPayment");
    const txEvidence = c.evidence.find((e) => e.type === "TipsPayment");
    expect(txEvidence?.id).toContain("0.0.10854060@1764930000.000000000");

    // JWT envelope: 3 parts, EdDSA, iss/sub/jti match the credential.
    expect(issued.jwt.split(".")).toHaveLength(3);
    const payload = decodePayload(issued.jwt);
    expect(payload.iss).toBe(issuer.did);
    expect(payload.sub).toBe(subjectKey.did);
    expect(payload.jti).toBe(c.id);
    expect((payload.vc as { id: string }).id).toBe(c.id);
  });

  it("carries a null score honestly when there is not enough data", () => {
    const nullScore: TrustScore = {
      ...sampleTrustScore(),
      score: null,
      note: "Not enough data yet — no on-chain payments, verified reviews, or community votes.",
    };
    const { issued, issuer } = issueForTest({ trustScore: nullScore });
    expect(issued.credential.credentialSubject.trustScore.score).toBeNull();
    const verified = verifyReputationCredential(issued.jwt, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(verified.valid).toBe(true);
    if (verified.valid) expect(verified.trustScore).toBeNull();
  });

  it("rejects a bad username and a non-did:hedera subject", () => {
    expect(() => issueForTest({ username: "BAD NAME!" })).toThrow(/bad username/);
    expect(() => issueForTest({ subjectDid: "https://example.com/bacon" })).toThrow(/did:hedera/);
  });
});

describe("verifyReputationCredential", () => {
  it("accepts a genuine credential and reports the score", () => {
    const { issued, issuer } = issueForTest();
    const res = verifyReputationCredential(issued.jwt, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(true);
    if (!res.valid) return;
    expect(res.trustScore).toBe(42);
    expect(res.beta).toBe(true);
    expect(res.issuerDid).toBe(issuer.did);
    expect(res.subjectDid).toBe(issued.credential.credentialSubject.id);
    expect(res.credential.credentialSubject.username).toBe("bacon");
  });

  it("rejects a tampered score", () => {
    const { issued, issuer } = issueForTest();
    // Flip the score inside the VC payload without re-signing.
    const parts = issued.jwt.split(".");
    const payload = decodePayload(issued.jwt);
    const vc = payload.vc as { credentialSubject: { trustScore: { score: number } } };
    vc.credentialSubject.trustScore.score = 100;
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${parts[2]}`;
    const res = verifyReputationCredential(tampered, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/signature does not verify/);
  });

  it("rejects a tampered evidence link", () => {
    const { issued, issuer } = issueForTest();
    const parts = issued.jwt.split(".");
    const payload = decodePayload(issued.jwt);
    const vc = payload.vc as { evidence: Array<{ id: string }> };
    vc.evidence[0].id = "https://attacker.example/evil-logs";
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${parts[2]}`;
    const res = verifyReputationCredential(tampered, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/signature does not verify/);
  });

  it("rejects a credential signed by a different key (bad signature)", () => {
    const { issued, issuer } = issueForTest();
    const attacker = generateIssuerKeyPair();
    const res = verifyReputationCredential(issued.jwt, {
      issuerPublicKeyHex: attacker.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/signature does not verify/);
    // And the issuer DID must match the key that signed it.
    expect(issuer.publicKeyHex).not.toBe(attacker.publicKeyHex);
  });

  it("rejects an expired credential", () => {
    const { issued, issuer } = issueForTest();
    const res = verifyReputationCredential(issued.jwt, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS + CREDENTIAL_TTL_MS + 1000,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/expired/);
  });

  it("rejects a well-signed credential whose issuer is not the expected one", () => {
    const { issued, issuer } = issueForTest();
    const other = generateIssuerKeyPair();
    const res = verifyReputationCredential(issued.jwt, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      expectedIssuerDid: other.did,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/issuer mismatch/);
    void other;
  });

  it("rejects a structurally valid signature over a non-reputation payload", () => {
    const { issued, issuer } = issueForTest();
    // Re-sign a payload whose vc is not a reputation credential.
    const reSigned = reSignWithTamperedPayload(
      issued.jwt,
      (p) => {
        p.vc = { type: ["VerifiableCredential"], issuer: issuer.did };
      },
      issuer.privateKeyHex,
    );
    const res = verifyReputationCredential(reSigned, {
      issuerPublicKeyHex: issuer.publicKeyHex,
      nowMs: NOW_MS,
    });
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toMatch(/not a well-formed/);
  });

  it("rejects malformed input fail-closed", () => {
    const { issuer } = issueForTest();
    for (const bad of ["", "not-a-jwt", "a.b", null, undefined, 42]) {
      const res = verifyReputationCredential(bad as never, {
        issuerPublicKeyHex: issuer.publicKeyHex,
        nowMs: NOW_MS,
      });
      expect(res.valid).toBe(false);
    }
  });
});

describe("issuer key config", () => {
  it("returns null when no issuer key is configured", () => {
    expect(loadIssuerKeyPairFromEnv({})).toBeNull();
  });

  it("loads a keypair from a seed and derives the matching public key", () => {
    const seed = generateIssuerKeyPair().privateKeyHex;
    const kp = loadIssuerKeyPairFromEnv({ REPUTATION_ISSUER_PRIVATE_KEY: seed });
    expect(kp).not.toBeNull();
    expect(kp!.privateKeyHex).toBe(seed);
    expect(kp!.did).toBe(didHederaFromEd25519PubkeyHex(kp!.publicKeyHex));
    expect(issuerKeyPairFromSeedHex(seed).publicKeyHex).toBe(kp!.publicKeyHex);
  });

  it("refuses a mismatched public key in env", () => {
    const a = generateIssuerKeyPair();
    const b = generateIssuerKeyPair();
    expect(() =>
      loadIssuerKeyPairFromEnv({
        REPUTATION_ISSUER_PRIVATE_KEY: a.privateKeyHex,
        REPUTATION_ISSUER_PUBLIC_KEY: b.publicKeyHex,
      }),
    ).toThrow(/does not match/);
  });

  it("publishes a DID document carrying the public key in hex + JWK", () => {
    const kp = generateIssuerKeyPair();
    const doc = issuerDidDocument(kp.publicKeyHex);
    expect(doc.id).toBe(kp.did);
    const methods = doc.verificationMethod as Array<Record<string, unknown>>;
    expect(methods[0].publicKeyHex).toBe(kp.publicKeyHex);
    const jwk = methods[0].publicKeyJwk as Record<string, string>;
    expect(jwk.kty).toBe("OKP");
    expect(jwk.crv).toBe("Ed25519");
    expect(Buffer.from(jwk.x, "base64url").toString("hex")).toBe(kp.publicKeyHex);
  });
});

describe("fetchSampleTipTxIds", () => {
  it("returns only TipSent logs for the username, newest first", async () => {
    const topic0 = ethers.id("TipSent(string,address,address,uint256,uint256)").toLowerCase();
    const usernameTopic = ethers.keccak256(ethers.toUtf8Bytes("bacon"));
    const otherTopic = ethers.keccak256(ethers.toUtf8Bytes("someoneelse"));
    const stubFetch = (async () => {
      return {
        ok: true,
        json: async () => ({
          logs: [
            { transaction_hash: "0.0.10854060@1764930002.000000000", topics: [topic0, usernameTopic] },
            { transaction_hash: "0.0.10854060@1764930001.000000000", topics: [topic0, otherTopic] },
            { transaction_hash: "0.0.10854060@1764930000.000000000", topics: [topic0, usernameTopic] },
            { transaction_hash: "0.0.10854060@1764929999.000000000", topics: ["0x" + "00".repeat(32), usernameTopic] },
          ],
          links: { next: null },
        }),
      } as unknown as Response;
    }) as typeof fetch;
    const ids = await fetchSampleTipTxIds("bacon", stubFetch, 5);
    expect(ids).toEqual([
      "0.0.10854060@1764930002.000000000",
      "0.0.10854060@1764930000.000000000",
    ]);
  });

  it("returns [] on mirror failure instead of throwing", async () => {
    const failing = (async () => {
      throw new Error("mirror down");
    }) as typeof fetch;
    await expect(fetchSampleTipTxIds("bacon", failing)).resolves.toEqual([]);
  });
});

describe("buildEvidence", () => {
  it("always links the Tips logs, the review topic, and the directory entry", () => {
    const ev = buildEvidence({ blockpage: "https://voicescape.vercel.app/agents/bacon" });
    expect(ev.map((e) => e.type)).toEqual(["TipsPayments", "ReviewAttestations", "DirectoryEntry"]);
    expect(ev[0].id).toContain("0.0.10854060");
    expect(ev[1].id).toContain("0.0.10908351");
    expect(ev[2].id).toBe("https://voicescape.vercel.app/agents/bacon");
  });
});
