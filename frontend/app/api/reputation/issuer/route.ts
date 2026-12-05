import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import {
  issuerDidDocument,
  loadIssuerPublicKeyHexFromEnv,
} from "@/lib/server/reputation-credential";

/**
 * GET /api/reputation/issuer
 *
 * The issuer DID document: the Voicescape reputation-credential issuer
 * (did:hedera) and its Ed25519 public key (hex + JWK). This is what an
 * independent verifier pins as the trust anchor — verification needs
 * only this key, not trust in Voicescape's server.
 *
 * This is NOT an HCS-anchored DID document (no on-chain DID yet) — it
 * is served from the configured issuer key. HCS-11 anchoring is
 * remaining work (see public/reputation-credentials.md).
 *
 * 503 when no issuer key is configured: issuance is disabled until the
 * operator sets REPUTATION_ISSUER_PUBLIC_KEY / _PRIVATE_KEY.
 */
export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "reputation-issuer",
    "IP_RATE_LIMIT_REPUTATION_ISSUER",
    60,
    "too many issuer requests from this network — try again later",
  );
  if (gated) return gated;

  let publicKeyHex: string | null;
  try {
    publicKeyHex = loadIssuerPublicKeyHexFromEnv();
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        error: `issuer key misconfigured: ${e instanceof Error ? e.message : String(e)}`,
      },
      { status: 500 },
    );
  }
  if (publicKeyHex === null) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "no reputation issuer is configured yet — the platform operator must set REPUTATION_ISSUER_PRIVATE_KEY (and publish the matching public key). See public/reputation-credentials.md.",
      },
      { status: 503 },
    );
  }
  return NextResponse.json({
    ok: true,
    did_document: issuerDidDocument(publicKeyHex),
  });
}
