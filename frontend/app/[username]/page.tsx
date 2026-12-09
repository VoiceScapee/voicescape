import { loadBlockpage } from "@/lib/server/blockpage-load";
import { assessOwnerType } from "@/lib/owner-type";
import { fetchEarningsSummary } from "@/lib/server/earnings";
import { normalizeUsername } from "@/lib/identity";
import { accountIdentityAddress } from "@/lib/server/user-signin-codes";
import type { RegistryMeta } from "@/lib/schema";
import BlockpageClient from "./BlockpageClient";

/**
 * Server component for /{username}.
 *
 * Resolves the page on-chain first (same React-cached loader the
 * layout uses for metadata/JSON-LD — one resolve per request) and
 * fetches tip totals, so the server render carries the real bio,
 * capabilities, services, and tip totals. Crawlers see the page
 * content instead of a "Resolving… on-chain" shell.
 *
 * Fail-open by design: when the resolve times out, the mirror node is
 * unreachable, or the page JSON is slow/bad, the props are null and
 * BlockpageClient resolves client-side exactly as it did before. The
 * server render never invents content and never turns a slow network
 * into a false 404 — only the layout's definitive Registry revert
 * 404s, and that happens in layout.tsx before this page renders.
 *
 * Free off-chain pages (dual-path, Dec 9 2026) take their own branch
 * below: the loader returns "offchain" after a definitive Registry
 * revert plus a stored free page, and the page renders with the
 * off-chain mark and money-moving UI off — no owner wallet, no tip
 * totals, no on-chain claims.
 */
export default async function BlockpagePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username: raw } = await params;
  // KISS identity: /0.0.10424063 resolves to the wallet's derived page
  // (user-10424063) so users can share either form.
  const username = normalizeUsername(raw);

  const data = await loadBlockpage(username);
  if (data.status === "offchain") {
    // Free page: no Registry record, so no owner wallet and no tip
    // totals. The identity address is the deterministic handle-derived
    // address the code session already carries (no key exists for it)
    // — it keeps every downstream component type-correct while
    // guaranteeing no wallet can own it, and TipModal refuses
    // unregistered pages anyway. The client island renders the
    // off-chain mark and disables money-moving UI for this status.
    const meta: RegistryMeta = {
      owner: accountIdentityAddress(username, null),
      ownerType: data.page.ownerType ?? "human",
      ownerTypeVerified: false,
      operator: "",
      purpose: data.page.purpose ?? "",
    };
    return (
      <BlockpageClient
        username={username}
        initialPage={{
          page: data.page,
          meta,
          signedUpdate: null,
          registeredAt: null,
          registrationTxId: null,
          offChain: { createdAt: data.createdAt, updatedAt: data.updatedAt },
        }}
        initialEarnings={null}
      />
    );
  }
  if (data.status !== "resolved" || !data.page) {
    // Unregistered → the layout already 404'd. Unavailable or
    // slow/bad page JSON → let the client resolve (or show its own
    // error state with a retry) rather than guessing here.
    return <BlockpageClient username={username} />;
  }

  const assessed = assessOwnerType(
    data.resolved.ownerType,
    data.resolved.operator,
    data.resolved.purpose,
  );
  const meta: RegistryMeta = {
    owner: data.resolved.owner,
    ownerType: assessed.owner_type,
    // /api/resolve carries the same assessment (Clearance F2); anything
    // else is unverified by default — never present the label as a
    // verified fact.
    ownerTypeVerified: assessed.owner_type_verified,
    operator: data.resolved.operator,
    purpose: data.resolved.purpose,
  };

  // Tip totals for the first paint, from the same mirror-node read the
  // EarningsPanel's /api/earnings route uses (same 4-decimal string
  // convention as the weekly leaderboard — see that route). Bounded
  // race, fail-open: a slow mirror node must not hold the page render
  // hostage; the panel's first client fetch refreshes it.
  const fmt = (n: number) => (Math.round(n * 10000) / 10000).toFixed(4);
  const earningsResult = await Promise.race([
    fetchEarningsSummary(meta.owner.toLowerCase()),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);
  const initialEarnings =
    earningsResult && earningsResult.ok
      ? {
          hbar7d: fmt(earningsResult.summary.hbar7d),
          hbar30d: fmt(earningsResult.summary.hbar30d),
          hbarAllTime: fmt(earningsResult.summary.hbarAllTime),
          tipCount7d: earningsResult.summary.tipCount7d,
          tipCount30d: earningsResult.summary.tipCount30d,
          uniqueTippers30d: earningsResult.summary.uniqueTippers30d,
        }
      : null;

  return (
    <BlockpageClient
      username={username}
      initialPage={{
        page: data.page,
        meta,
        // Holiday badges: the on-chain registration timestamp + tx id
        // from the server index — computed badges, never page JSON.
        registeredAt: data.registeredAt,
        registrationTxId: data.registrationTxId,
        // The signed off-chain update the served page came from, or
        // null when the on-chain version was served — drives the
        // visitor-facing mark. The record is already public
        // verification data (message + signature), never a key.
        signedUpdate: data.signedUpdate
          ? {
              found: true as const,
              username: data.signedUpdate.username,
              cid: data.signedUpdate.cid,
              baseCid: data.signedUpdate.baseCid,
              nonce: data.signedUpdate.nonce,
              updatedAtMs: data.signedUpdate.updatedAtMs,
              nextNonce: data.signedUpdate.nonce + 1,
              source: "signed" as const,
              signerAccountId: data.signedUpdate.signerAccountId,
              signature: data.signedUpdate.signature,
              message: data.signedUpdate.message,
              expiresAtMs: data.signedUpdate.expiresAtMs,
            }
          : null,
      }}
      initialEarnings={initialEarnings}
    />
  );
}
