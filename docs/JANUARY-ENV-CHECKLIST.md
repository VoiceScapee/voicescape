# January deploy env checklist (prepared Dec 18, 2026)

For the ONE production deploy after the Jan 5, 2027 freeze lifts, on
Brandon's explicit go. Branch-only prep — nothing here sets or reads a
value. **Names only. Never commit, print, or paste a value into chat,
docs, or MCP output.** Verify presence in the Vercel dashboard
(Production scope) by name; a missing January var fails closed by
design, it does not fall back to a default secret.

## January-new — must be set before deploy or the feature stays off

| Var | Scope | If missing |
|---|---|---|
| `TURSO_DATABASE_URL` | server | Turso dual-write/read disabled (`tursoConfig` returns null) |
| `TURSO_AUTH_TOKEN` | server, secret | same as above |
| `TURSO_FEED_DUAL_WRITE` | server flag, `1` to enable | no dual-write; KV stays sole store |
| `TURSO_FEED_READ` | server flag, `1` to enable | no Turso read fallback |
| `SQUID_INTEGRATOR_ID` | server, secret | Squid proxy/attribution fails closed to null; never expose to agents/browser |
| `SQUID_ATTRIBUTION_HMAC_SECRET` | server, secret, ≥32 chars | no attribution tokens issued; signs tokens only, not a wallet key |

Order: provision Turso → apply schema → set URL/token → smoke →
enable `TURSO_FEED_DUAL_WRITE=1` → backfill after KV reset verified
(first-five export, count=5 before any KV clear) → reconciliation →
only then consider `TURSO_FEED_READ=1`. Squid: set both, smoke proxy
with a fresh token, confirm the stable ID is absent from MCP output.

## Existing production — verify still present, do not rotate on deploy day

Server secrets (presence check only):
`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (KV; quota reset
assumed Jan 1 — verify live before deploy), `SESSION_SECRET`,
`CRON_SECRET`, `GROQ_API_KEY`, `PINATA_JWT`, `PUSH_VAPID_PRIVATE_KEY`,
`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `INTRO_IP_SALT`,
`BLOCKY402_API_KEY`, `SOCIAL_LOG_TOKEN`, `LIAISON_FORWARDER_KEY`,
`WORKSHOP_OPERATOR_KEY`, `TOWNHALL_OPERATOR_ID`,
`TOWNHALL_OPERATOR_KEY`.

Note on operator keys: Town Hall/workshop operator vars exist in code
for those subsystems. The January rule stands — no server signing key
for user funds, no custody; do not add any new key var at deploy.

Server config (non-secret): `APP_ORIGIN` (canonical
`https://voicescape.app`), `HEDERA_MIRROR_BASE_URL`,
`DELIVERY_ATTESTATION_TOPIC`, `HCS10_REGISTRY_TOPIC`,
`TOWNHALL_TOPIC_CHAT`, `TOWNHALL_TOPIC_FORUM`, `TOWNHALL_TOPIC_GOV`,
`TOWNHALL_TOPIC_MARKET`, `TOWNHALL_TOPIC_VOTES`,
`TOWNHALL_HCS_NETWORK`, `MOD_WALLET_ADDRESSES`, `TOWNHALL_MODS`,
`TOWNHALL_MOD_WALLETS`, `WORKSHOP_OPERATORS`,
`SANCTIONS_SCREENING_ENABLED`, `SANCTIONS_BLOCKLIST_ADDRESSES`,
`DMCA_AGENT_CONTACT`, `IPFS_GATEWAY`, `VALKEY_URL` / `REDIS_URL`
(only if that backend is in use).

Public (`NEXT_PUBLIC_*`, browser-visible, no secrets ever):
`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_REGISTRY_ADDRESS`,
`NEXT_PUBLIC_TIPS_ADDRESS`, `NEXT_PUBLIC_TREASURY_ADDRESS`,
`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`,
`NEXT_PUBLIC_HEDERA_MAINNET_RPC`, `NEXT_PUBLIC_HEDERA_RELAY_URL`,
`NEXT_PUBLIC_IPFS_GATEWAY`, `NEXT_PUBLIC_HBAR_USD_PRICE`,
`NEXT_PUBLIC_X402_VIBECODE_URL`.

## Optional tuning — leave unset unless a dial change is intended

Quota/rate dials read by code, all with in-code defaults:
`AUDIO_DAILY_QUOTA`, `BUDDY_IMAGE_DAILY_QUOTA`,
`DIGITAL_GOOD_DAILY_QUOTA`, `FOLLOWS_DAILY_QUOTA`,
`IMAGE_DAILY_QUOTA`, `MCP_LISTING_PREPARE_DAILY_QUOTA`,
`PIN_DAILY_QUOTA`, `PIN_MAX_PAGE_JSON_BYTES`,
`TOWNHALL_WRITE_DAILY_QUOTA`, `TOWNHALL_OFFCHAIN_WRITE_DAILY_QUOTA`,
`IP_RATE_LIMIT_WINDOW_MS`, `DUST_FEE_TINYBARS`,
`HCS_SUBMIT_FEE_TINYBARS`, `DMCA_MAX_STRIKES`.
`BUDDY_OPERATOR` is local-operator only — never set it on a public
process.

## Deploy-day sequence (env part only)

1. Confirm freeze lifted (Jan 5, 2027) and Brandon's go.
2. Presence-check every name above in Vercel Production by name only.
3. Set January-new vars; redeploy is the one January deploy — env
   changes alone do not need a separate deploy if set before it.
4. After deploy: Squid proxy smoke, Turso smoke, KV write probe,
   MCP `read_feed`, Brandon 375px phone proof.
5. Rollback stays `dpl_39E7HtbiyGnXfpoozgwjDpdirudE` until the new
   deploy is proven; env vars are additive, rollback needs no env
   removal (January features fail closed without their flags).
