import { NextResponse } from "next/server";
import { resolveUsernameForOwner } from "@/lib/registry-reverse";
import { listIntroMilestones } from "@/lib/server/agent-intros";
import { publicCacheHeaders } from "@/lib/server/public-cache";

/**
 * GET /api/activity/recent
 *
 * Returns recent on-chain tips from the VoicescapeTips contract, plus
 * the newest intro link milestones (a site event, not an on-chain one).
 * Queries Hedera Mirror Node for TipSent event logs, newest first.
 * Only verified TipSent events are returned (not marketplace purchases).
 * Self-tips (from == to) are skipped: they are wash/test traffic, not
 * proof a stranger should be shown (Dec 11 2026, Boardy live-page
 * read — the empty-feed slot shows the latest real settlement).
 *
 * Response: { tips: [{ txHash, from, to, fromUsername, toUsername, amountHbar, timestamp }], milestones: [{ handle, linked_blockpage, linked_at }] }
 * Usernames are resolved from the on-chain Registry where possible;
 * null when the address owns no registered page.
 *
 * Milestone rows are SITE events: verified by the claim code + wallet
 * link, they link to the blockpage and carry NO HashScan link and NO
 * receipt — there is no transaction. Capped at 3 per response.
 */

// TipSent(string,address,address,uint256,uint256) event signature
const TIPSENT_TOPIC = "0xddb557901a5c7e767f2276c1190ca61ae148d62a74cfa61e4f7fa5319eaa431e";

// VoicescapeTips contract
const CONTRACT_ID = "0.0.10854060";

/** Milestone rows per response (a guardrail, not a throttle — links are rare). */
const MILESTONES_PER_RESPONSE = 3;

export async function GET() {
  // Link milestones come from KV, independent of the mirror node — a
  // mirror outage must not take them down with the tips.
  const milestones = (await listIntroMilestones()).slice(0, MILESTONES_PER_RESPONSE);
  try {
    // Query Mirror Node for contract logs (includes event data)
    const url = `https://mainnet.mirrornode.hedera.com/api/v1/contracts/${CONTRACT_ID}/results/logs?order=desc&limit=100`;

    const res = await fetch(url, {
      headers: { "Accept": "application/json" },
      next: { revalidate: 60 }, // Cache for 60 seconds
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return NextResponse.json({ tips: [], milestones, error: "Mirror Node unavailable" });
    }

    const data = await res.json();
    const logs = data.logs || [];

    const tips = [];
    for (const log of logs) {
      // Only TipSent events (filters out PurchaseCompleted and others)
      if (!log.topics || log.topics[0]?.toLowerCase() !== TIPSENT_TOPIC) continue;

      // Topics: [signature, usernameHash, from, toOwner]
      // Data: amount (uint256), fee (uint256)
      const from = log.topics[2] ? "0x" + log.topics[2].slice(-40) : null;
      const toOwner = log.topics[3] ? "0x" + log.topics[3].slice(-40) : null;

      // Decode amount from data (first 32 bytes)
      let amountHbar = "0";
      if (log.data && log.data.length >= 66) {
        try {
          const amountWei = BigInt("0x" + log.data.slice(2, 66));
          amountHbar = (Number(amountWei) / 100_000_000).toFixed(4);
        } catch {
          continue;
        }
      }

      if (!from || !toOwner) continue;
      if (from.toLowerCase() === toOwner.toLowerCase()) continue;

      // Get the Hedera transaction ID for HashScan links
      // (HashScan URLs need 0.0.x-timestamp-nonce format, not the 0x hash)
      let txId = log.transaction_hash; // fallback
      try {
        const txRes = await fetch(
          `https://mainnet.mirrornode.hedera.com/api/v1/transactions?timestamp=${log.timestamp}`,
          { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(10_000) }
        );
        if (txRes.ok) {
          const txData = await txRes.json();
          const tx = txData.transactions?.[0];
          if (tx?.transaction_id) txId = tx.transaction_id;
        }
      } catch {
        // Use hash as fallback
      }

      tips.push({
        txHash: txId,
        from,
        to: toOwner,
        amountHbar,
        timestamp: log.timestamp,
      });

      if (tips.length >= 5) break;
    }

    // Resolve blockpage usernames from the on-chain Registry where possible.
    // Usernames are a display nicety — resolution failures degrade to null.
    const withUsernames = await Promise.all(
      tips.map(async (tip) => {
        const [fromUsername, toUsername] = await Promise.all([
          resolveUsernameForOwner(tip.from),
          resolveUsernameForOwner(tip.to),
        ]);
        return { ...tip, fromUsername, toUsername };
      }),
    );

    // Public settled-tip feed: 30s CDN window (error paths stay uncached).
    return NextResponse.json(
      { tips: withUsernames, milestones },
      { headers: publicCacheHeaders(30, 120) },
    );
  } catch (err) {
    console.error("[activity] Error fetching recent activity:", err);
    return NextResponse.json({ tips: [], milestones, error: "Failed to fetch activity" });
  }
}
