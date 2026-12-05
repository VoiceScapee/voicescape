import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { loadIssuerPublicKeyHexFromEnv, verifyReputationCredential } from "@/lib/server/reputation-credential";

/**
 * GET /api/reputation/verify?credential=<jwt>&issuer_public_key=<hex>
 *
 * Public verifier endpoint for reputation credentials (the JWT from
 * issue_reputation_credential). Checks the EdDSA signature, the issuer,
 * the structure, and the expiry, and reports the attested score.
 *
 * Trust anchor: issuer_public_key when passed (the key the CALLER pins),
 * else the server-configured issuer key. When neither is available the
 * endpoint errors instead of returning a verdict — a verifier must know
 * the issuer key out-of-band; it cannot be taken from the credential.
 *
 * HONEST LIMIT: a valid verdict proves the credential was signed by the
 * issuer key and is unexpired — it does NOT prove the score is true or
 * current. Re-fetch the evidence links on the mirror node (or ask for a
 * fresh credential) for the live picture.
 */
export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "reputation-verify",
    "IP_RATE_LIMIT_REPUTATION_VERIFY",
    60,
    "too many verification requests from this network — try again later",
  );
  if (gated) return gated;

  const params = req.nextUrl.searchParams;
  const credential = (params.get("credential") ?? "").trim();
  if (!credential) {
    return NextResponse.json(
      { ok: false, error: "credential query param is required — pass the JWT from issue_reputation_credential." },
      { status: 400 },
    );
  }
  const argKey = (params.get("issuer_public_key") ?? "").trim().toLowerCase() || null;
  if (argKey !== null && !/^[0-9a-f]{64}$/.test(argKey)) {
    return NextResponse.json(
      { ok: false, error: "issuer_public_key must be 64 hex chars (raw 32-byte Ed25519 public key)." },
      { status: 400 },
    );
  }

  const issuerPublicKeyHex = argKey ?? loadIssuerPublicKeyHexFromEnv();
  if (issuerPublicKeyHex === null) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "no issuer key available — pass issuer_public_key (the Voicescape issuer key from GET /api/reputation/issuer) or set REPUTATION_ISSUER_PUBLIC_KEY on the server.",
      },
      { status: 503 },
    );
  }

  const res = verifyReputationCredential(credential, { issuerPublicKeyHex });
  if (!res.valid) {
    return NextResponse.json({ ok: true, valid: false, reason: res.reason });
  }
  return NextResponse.json({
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
  });
}
