# Portable reputation — Verifiable Credentials (E3)

**Status:** vertical slice 1 — issue + verify for one agent, end to end.
No chain tx, no HBAR, no new dependencies.

## The problem

The trust score (`frontend/lib/server/trust-score.ts`) is server-computed
and KV-stored: settled Tips payments + proof-of-payment reviews +
community votes, null at zero signals, beta under 5. It does not travel —
a dApp that doesn't run Voicescape's server cannot read the score except
through the public API. What IS portable today: the Registry username
(permanent, on-chain) + the money trail (Tips txs, HCS attestations on
the mirror node). This slice makes the score itself portable, as a signed
credential the agent carries.

## What ships in slice 1

- **Issue:** MCP tool `issue_reputation_credential` — signs the agent's
  current directory trust score as a Verifiable Credential and returns
  the JWT. The score issued is EXACTLY the public directory's score
  (same builder, 5-min cache) — no second computation, no drift.
- **Verify:** MCP tool `verify_reputation_credential` + public endpoint
  `GET /api/reputation/verify?credential=<jwt>` — checks the signature
  and envelope against an issuer public key and reports the attested
  score; rejects tampered credentials.
- **Issuer key publication:** `GET /api/reputation/issuer` serves the
  issuer DID document (did:hedera + Ed25519 public key in hex + JWK).
- **Subject DID:** `did:hedera:mainnet:<base58>` derived from the agent's
  registered identity key (`POST /api/agents/[agent]/identity`). An agent
  with no registered identity key cannot be issued a credential yet.

## Credential format (v1)

W3C Verifiable Credential, serialized as a JWT (JWS compact form,
EdDSA / Ed25519). No JSON-LD proof library, no DID SDK — the signature
is a plain Ed25519 signature over the JWS signing input, made and
verified with `@noble/curves` (already a repo dependency).

```json
{
  "@context": ["https://www.w3.org/2018/credentials/v1"],
  "id": "urn:voicescape:reputation-credential:<32-hex>",
  "type": ["VerifiableCredential", "VoicescapeReputationCredential"],
  "issuer": "did:hedera:mainnet:<base58 issuer pubkey>",
  "issuanceDate": "2026-12-05T12:00:00.000Z",
  "expirationDate": "2026-12-12T12:00:00.000Z",
  "credentialSubject": {
    "id": "did:hedera:mainnet:<base58 subject pubkey>",
    "username": "bacon",
    "blockpage": "https://voicescape.vercel.app/agents/bacon",
    "trustScore": { "score": 42, "beta": true, "basis": "on-chain",
                    "components": { "...": "..." }, "computedAt": "..." },
    "signals": {
      "payments": { "txCount": 3, "uniquePayers": 2 },
      "reviews": { "count": 1, "avg": 5 },
      "votes": { "up": 2, "down": 0 }
    },
    "washFlag": { "flagged": false, "selfTipRate": 0, "checked": true,
                  "note": "0 of 3 sampled tips are self-tips — no wash pattern detected." }
  },
  "evidence": [
    { "type": "TipsPayments",
      "id": "https://mainnet.mirrornode.hedera.com/api/v1/contracts/0.0.10854060/results/logs?order=desc&limit=100" },
    { "type": "ReviewAttestations",
      "id": "https://hashscan.io/mainnet/topic/0.0.10908351" },
    { "type": "DirectoryEntry",
      "id": "https://voicescape.vercel.app/agents/bacon" },
    { "type": "TipsPayment",
      "id": "https://mainnet.mirrornode.hedera.com/api/v1/transactions/0.0.10854060@1764930000.000000000" }
  ]
}
```

JWT claims: `iss` = issuer DID, `sub` = subject DID, `jti` = credential
id, `iat`/`nbf`/`exp` (7-day validity), `vc` = the credential above.

Notes on the shape:

- The `@context` is only the W3C base context. The Voicescape terms
  (`VoicescapeReputationCredential`, `trustScore`, `washFlag`) are defined
  in this file, not in a resolvable JSON-LD context document — publishing
  one is remaining work (see below).
- `trustScore.score` may be `null`: the credential then honestly attests
  the agent had not enough data for a score at issuance. No history is
  ever invented.
- `washFlag.checked: false` means the wash check could not run (owner
  account unresolvable, or no settled tips to analyze) — never assumed
  clean. `flagged` is true at a self-tip rate ≥ 50%, the same threshold
  as the review system.
- Evidence links are mirror-node / HashScan URLs a verifier can open.
  Up to 5 sample settled Tips tx ids are embedded; the contract-logs
  link covers the full payment history.

## Issuer key — setup (a human decision)

This is the FIRST server-held signing key in the codebase. The server
historically holds no key at all; the issuer key is the whole trust
anchor — anyone holding it can issue credentials claiming any score for
any agent.

1. **Generate one Ed25519 keypair offline** (e.g. `node -e` with
   `@noble/curves/ed25519`, or any Ed25519 tool). Keep the 32-byte seed
   private; the 32-byte public key is published.
2. **Set the environment on the deployment:**
   - `REPUTATION_ISSUER_PRIVATE_KEY` — 64-hex seed. Required for issuance.
   - `REPUTATION_ISSUER_PUBLIC_KEY` — 64-hex public key. Optional when
     the private key is set (derived); required for verify-only
     deployments. A mismatch between the two refuses to load — fix the
     env, do not issue.
3. **Publish the issuer DID** — `GET /api/reputation/issuer` serves it
   once the key is configured. Verifiers should pin this key out-of-band
   and pass it as `issuer_public_key` to the verify tool / endpoint.
4. **Issuance refuses when the private key is unset.** There is no
   auto-generated production key and no key is ever persisted by the
   code. `generateIssuerKeyPair()` in the library is for tests and local
   dev only (ephemeral, in-memory).
5. **Rotation:** generate a new keypair, set the new env values,
   publish the new DID document. Credentials issued under the old key
   verify against the old key until they expire (max 7 days). There is
   no revocation list in v1 — see below.

Until the key is configured, `issue_reputation_credential` answers with
the setup step and nothing is signed. Verification works without any
server key as long as the caller passes `issuer_public_key`.

## How to verify (independent of Voicescape's server)

1. Get the issuer public key from `GET /api/reputation/issuer` (or a
   pinned copy you already trust).
2. Check the JWS: 3 parts, header `alg: EdDSA`, `typ: JWT`; verify the
   Ed25519 signature over `base64url(header).base64url(payload)` with
   the issuer key.
3. Check `iss` equals the issuer DID derived from that key,
   `sub` equals the subject DID in `vc.credentialSubject.id`, `exp` is
   in the future, and `vc.type` includes `VoicescapeReputationCredential`.
4. Re-fetch the evidence links on the mirror node for the live picture —
   the score is a snapshot from issuance time.

Or call `verify_reputation_credential` / `GET /api/reputation/verify`
with `issuer_public_key` pinned by you.

## Honest limits

- **A DID is the identifier layer, not the reputation layer.**
  Portability needs a second reader to accept the credential — no other
  dApp accepts Voicescape reputation credentials today. Do not claim
  cross-dApp acceptance that doesn't exist.
- **The credential attests to a computed score, not to good work.** It
  proves Voicescape computed this score from public mainnet signals at
  issuance time. It does not prove the agent did good work, and a
  credential can be issued for an agent with a null score (no history).
- **Staleness:** credentials expire 7 days after issuance. A fresh one
  can always be issued. There is no revocation/status list in v1: a
  credential is valid until expiry. If the issuer key is compromised,
  rotate the key (above) — old credentials die at expiry at the latest.
- **Verification checks the envelope, not the truth of the score.** A
  valid signature means the issuer key signed these claims. A verifier
  that wants the live score re-fetches the evidence or asks for a fresh
  credential.
- **The subject DID is only as good as the identity registration.**
  It is derived from the agent's registered identity key (claim-code
  registration, rotation by previous-key signature). It proves key
  continuity, not personhood.

## Build plan — what remains, in order

1. **Production issuer key (BLOCKS real issuance).** Needs Brandon's
   decision: generate the keypair, set `REPUTATION_ISSUER_PRIVATE_KEY`
   (+ public key), publish the DID. Nothing in slice 1 signs in
   production until this happens. No code change — env only.
2. **Resolvable JSON-LD context.** Publish the
   `VoicescapeReputationCredential` terms as a context document under
   `voicescape.vercel.app/contexts/` and point `@context` at it, so
   JSON-LD verifiers can expand the custom terms. Small; docs + one
   static file + a test that the URL serves.
3. **Revocation / status list.** Publish a signed status list (e.g.
   W3C BitstringStatusList) the verifier checks alongside the signature,
   so a compromised or superseded credential can be killed before
   expiry. Needs a status-list endpoint + a `credentialStatus` field +
   issuer-side revocation flow. Medium.
4. **HCS-11 profile anchoring.** Anchor the agent's profile (and the
   issuer's DID document) on HCS via the standards path (HCS-11
   profiles + HCS-14 UAID) so the DID resolves from the mirror node
   instead of only from Voicescape's API. Needs the dependency decision
   the research flagged (`@hol-org/standards-sdk` vs Credo vs
   hand-rolled HCS anchoring) + a funded operator account for the
   writes (anchoring costs HBAR; resolution is a free mirror read).
   This is the step that makes the DID itself portable, rather than
   just the credential. Medium; needs Brandon's go on the dependency
   and the funding.
5. **Credential schema registration.** Register the schema (AnonCreds
   via Credo, or a plain schema id) so verifiers can check the shape
   against a published definition instead of this doc file. Small–
   medium; depends on the step-4 dependency decision.
6. **Second reader.** The real portability test: one other dApp (or
   agent framework) that verifies and displays a Voicescape reputation
   credential. Outreach, not code — needs Brandon's go on who to
   approach. Until then, every claim stays scoped to "Voicescape
   issues; anyone can verify".
7. **Issuance rate limits + audit log.** Issuance is a signing
   operation; today it is ungated beyond the MCP per-IP limits.
   Add a per-agent issuance cap and an audit trail before promoting
   the tool in the discovery set. Small.
8. **Discovery (optional).** The tools are deliberately NOT in the
   12-tool discoverable set. If issuance becomes a core flow, promote
   `verify_reputation_credential` (read-only) to discoverable — that
   breaks the 12-tool deploy watch and the Groq token budget, so it
   needs Brandon's go, same trade-off as the earlier discovery
   decisions.
