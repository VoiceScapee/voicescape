import { describe, expect, it, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { GET as getIssuer } from "./issuer/route";
import { GET as getVerify } from "./verify/route";
import {
  generateIssuerKeyPair,
  issueReputationCredential,
} from "@/lib/server/reputation-credential";

const NOW_MS = Date.parse("2026-12-05T12:00:00.000Z");

afterEach(() => {
  delete process.env.REPUTATION_ISSUER_PRIVATE_KEY;
  delete process.env.REPUTATION_ISSUER_PUBLIC_KEY;
});

function req(path: string): NextRequest {
  return new NextRequest(`http://localhost${path}`);
}

describe("GET /api/reputation/issuer", () => {
  it("answers 503 when no issuer key is configured", async () => {
    const res = await getIssuer(req("/api/reputation/issuer"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/REPUTATION_ISSUER_PRIVATE_KEY/);
  });

  it("publishes the DID document for the configured issuer key", async () => {
    const kp = generateIssuerKeyPair();
    process.env.REPUTATION_ISSUER_PRIVATE_KEY = kp.privateKeyHex;
    const res = await getIssuer(req("/api/reputation/issuer"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      did_document: { id: string; verificationMethod: Array<{ publicKeyHex: string }> };
    };
    expect(body.ok).toBe(true);
    expect(body.did_document.id).toBe(kp.did);
    expect(body.did_document.verificationMethod[0].publicKeyHex).toBe(kp.publicKeyHex);
  });
});

describe("GET /api/reputation/verify", () => {
  it("400s without a credential", async () => {
    const res = await getVerify(req("/api/reputation/verify"));
    expect(res.status).toBe(400);
  });

  it("verifies a genuine credential and rejects a tampered one", async () => {
    const issuer = generateIssuerKeyPair();
    const subject = generateIssuerKeyPair();
    process.env.REPUTATION_ISSUER_PUBLIC_KEY = issuer.publicKeyHex;
    const { jwt } = issueReputationCredential({
      username: "bacon",
      subjectDid: subject.did,
      blockpage: "https://voicescape.vercel.app/agents/bacon",
      trustScore: {
        score: 42,
        beta: true,
        basis: "on-chain",
        components: {
          payments: { txCount: 3, uniquePayers: 2, score: 0.2 },
          reviews: { count: 1, avg: 5, score: 0.64 },
          votes: { up: 2, down: 0, score: 0.1 },
          tenure: { days: 30, score: 0.082 },
        },
        note: null,
        computedAt: new Date(NOW_MS).toISOString(),
      },
      signals: {
        payments: { txCount: 3, uniquePayers: 2 },
        reviews: { count: 1, avg: 5 },
        votes: { up: 2, down: 0 },
      },
      washFlag: { flagged: false, selfTipRate: 0, checked: true, note: "clean" },
      issuer,
      // Real now: the route verifies against the wall clock (nbf/exp).
      nowMs: Date.now(),
    });

    const good = await getVerify(
      req(`/api/reputation/verify?credential=${encodeURIComponent(jwt)}`),
    );
    expect(good.status).toBe(200);
    const goodBody = (await good.json()) as { valid: boolean; trust_score: number; username: string };
    expect(goodBody.valid).toBe(true);
    expect(goodBody.trust_score).toBe(42);
    expect(goodBody.username).toBe("bacon");

    // Tamper with the score inside the payload (no re-sign).
    const parts = jwt.split(".");
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      vc: { credentialSubject: { trustScore: { score: number } } };
    };
    payload.vc.credentialSubject.trustScore.score = 99;
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${parts[2]}`;
    const bad = await getVerify(
      req(`/api/reputation/verify?credential=${encodeURIComponent(tampered)}`),
    );
    const badBody = (await bad.json()) as { valid: boolean; reason: string };
    expect(badBody.valid).toBe(false);
    expect(badBody.reason).toMatch(/signature does not verify/);
  });
});
