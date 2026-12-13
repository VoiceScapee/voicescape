# January build — branch only, do not merge until freeze ends (Jan 5 2027)
Scope: ~/workspace/tmp/january-scope-dec12.md (A stay-up first, then F/B/C/D/E)
## Landed on this branch (A slice 1)
- lib/server/stayup.ts: degraded modes normal|degraded|fallback, honest
  X-System-Status/X-Snapshot-Timestamp/stale-if-error headers, SnapshotCache
  (cache-poison guard, stale-if-error, single-flight thundering-herd guard)
- rate-limit: public reads fail open to coarse in-memory bound when KV down;
  writes/payments/x402 unchanged fail-closed
- Wired: feed/everyone (last-good snapshot, likedByMe stripped, degraded
  headers), agents/directory gate, MCP read tier (write tier fail-closed)
## Still to build before merge (January, gated, batched)
A2 visibility refresh/ETag audit; A3 Redis snapshots pub:* + dup GET kill;
A5 notify 2-6h + static MCP discovery; F authority labels/scenarios;
B parked rebases (M3, pills, AER-1 receipt, SSR, rails, wallet);
C Boardy find-receipt; D marketplace direct 98/2 + thin HCS/IPFS receipt
guards + office living town; E 1Claw additive rail. Gemini edge tests:
rounding dust, atomic both legs, HCS 1024/dedupe/malformed, IPFS lag/size,
Sybil caps, ghost-listing revalidate, feed pagination, leak audit.
Gates each: tsc, full vitest, prod build, leak 0, Brandon phone proof.
