import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import { assessOwnerType } from "@/lib/owner-type";
import { getKvStore } from "@/lib/server/store";
import {
  decodeTipSentLog,
  TIPSENT_TOPIC,
} from "@/lib/leaderboard";
import {
  mergeDigestItems,
  padTopicAddress,
  paginateDigestItems,
  readFollowList,
  type DigestItem,
} from "@/lib/follows";
import { defaultDeps, getPosts } from "@/lib/server/townhall/handlers";
import { getPageHistory } from "@/lib/server/page-history-service";
import { listFeedPosts } from "@/lib/server/feed-posts";
import { getLikeCounts, likerKeyFor } from "@/lib/server/feed-likes";
import { getReplyCounts } from "@/lib/server/feed-post-replies";
import { FEED_POSTS_PER_PAGE, type PublicFeedPost } from "@/lib/feed-posts";
import { enrichPublicPosts } from "@/lib/server/feed-reposts";

export const runtime = "nodejs";

/**
 * GET /api/follows/digest — the signed-in wallet's chronological digest:
 * the latest activity from every page they follow, NEWEST FIRST.
 *
 * Content sources (nothing invented):
 * - tips: on-chain TipSent events TO each followed page's owner, read from
 *   the official Hedera mirror node (same contract + decode path as the
 *   activity feed and leaderboard).
 * - posts: recent Town Hall posts authored BY each followed page's username
 *   (author field), from the forum topic — the only page-authored post
 *   surface that exists.
 * - updates: each followed page's newest signed page update (free, signed
 *   off-chain) — the one-line summary only, never the page content, the
 *   signed message, or the signature. A page with no signed update simply
 *   contributes no row.
 * - feed-posts: each followed page's newest free signed feed posts
 *   (D2) — the full post text + image CID + hashtags, never the signed
 *   message or the signature. The UI labels them "Signed — not
 *   on-chain", unlike the HCS forum rows.
 *
 * No ranking, no algorithmic ordering, no suggested content — one
 * chronological merge. Cursor pagination: ?limit= (1–20, default 20) and
 * ?cursor= (opaque, from the previous page's nextCursor). The merge window
 * is the newest 60 rows, so a cursor only walks that window. Like counts
 * are attached to the feed-post rows on the returned page only (one KV
 * read per visible post). Response:
 * { items: DigestItem[], nextCursor: string | null }.
 */

const MIRROR = "https://mainnet.mirrornode.hedera.com/api/v1";
const TIPS_CONTRACT = "0.0.10854060";
const MAX_PAGES = 30;
const TIPS_PER_PAGE = 5;
const POSTS_PER_PAGE = 5;
const MAX_ITEMS = 60;
const SNIPPET_LEN = 240;

function mirrorTsToMs(ts: string): number | null {
  const m = /^(\d+)\.(\d+)$/.exec(ts);
  if (!m) return null;
  const ms = Number(m[1]) * 1000 + Math.floor(Number(`0.${m[2]}`) * 1000);
  return Number.isFinite(ms) ? ms : null;
}

interface TipLog {
  topics?: string[];
  data?: string;
  timestamp?: string;
  transaction_hash?: string;
}

/** Resolve a mirror log's transaction hash to a HashScan transaction id. */
async function txIdForLog(log: TipLog): Promise<string> {
  const fallback = typeof log.transaction_hash === "string" ? log.transaction_hash : "";
  if (!log.timestamp) return fallback;
  try {
    const res = await fetch(`${MIRROR}/transactions?timestamp=${encodeURIComponent(log.timestamp)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return fallback;
    const data: unknown = await res.json();
    const tx = (data as { transactions?: { transaction_id?: string }[] })?.transactions?.[0];
    return tx?.transaction_id || fallback;
  } catch {
    return fallback;
  }
}

interface PageInfo {
  username: string;
  owner: string;
  ownerType: "human" | "agent";
  /**
   * Whether the ownerType label is backed by the on-chain record
   * (AGENT with operator + purpose disclosed). HUMAN pages are never
   * verified — the label is self-declared (Clearance F2).
   */
  ownerTypeVerified: boolean;
}

/** Recent on-chain tips TO this page's owner. */
async function tipsForPage(page: PageInfo): Promise<DigestItem[]> {
  const items: DigestItem[] = [];
  let logs: TipLog[];
  try {
    const url =
      `${MIRROR}/contracts/${TIPS_CONTRACT}/results/logs` +
      `?order=desc&limit=${TIPS_PER_PAGE}` +
      `&topic0=${TIPSENT_TOPIC}&topic3=${padTopicAddress(page.owner)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    logs = ((data as { logs?: TipLog[] })?.logs ?? []).filter((l) => l && typeof l === "object");
  } catch {
    return [];
  }
  for (const log of logs.slice(0, TIPS_PER_PAGE)) {
    const tip = decodeTipSentLog(log);
    if (!tip) continue;
    const tsMs = mirrorTsToMs(tip.timestamp);
    if (tsMs === null) continue;
    // Sanity: the topic filter already pins topic3, but never trust it blindly.
    if (tip.to !== page.owner.toLowerCase()) continue;
    const txId = await txIdForLog(log);
    const txLink = txId ? `https://hashscan.io/mainnet/transaction/${txId}` : null;
    items.push({
      kind: "tip",
      id: txLink ?? `tip:${tip.from}:${tsMs}`,
      username: page.username,
      ownerType: page.ownerType,
      ownerTypeVerified: page.ownerTypeVerified,
      from: tip.from,
      amountHbar: tip.amountHbar,
      tsMs,
      txLink,
    });
  }
  return items;
}

export async function GET(req: NextRequest) {
  // Read-only digest of the caller's own following list — code sessions
  // may read it (reads are unmetered).
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const wallet = verified.session.address;
  const limitRaw = Number(req.nextUrl.searchParams.get("limit") ?? "20");
  const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.floor(limitRaw))) : 20;
  const cursor = req.nextUrl.searchParams.get("cursor");

  try {
    const following = (await readFollowList(getKvStore(), wallet)).slice(0, MAX_PAGES);
    if (following.length === 0) return NextResponse.json({ items: [], nextCursor: null });

    // Resolve each followed page on-chain: owner (for the mirror-node tip
    // query) and owner type (so humans and AI agents stay labeled).
    // The label is a self-declared claim — assess it against the record
    // (Clearance F2); a missing disclosure means unverified.
    const registry = defaultRegistryPort();
    const pages: PageInfo[] = [];
    for (const username of following) {
      try {
        const page = await registry.resolvePage(username);
        if (page && /^0x[0-9a-fA-F]{40}$/.test(page.owner)) {
          const assessed = assessOwnerType(page.ownerType, page.operator, page.purpose);
          pages.push({
            username,
            owner: page.owner.toLowerCase(),
            ownerType: assessed.owner_type,
            ownerTypeVerified: assessed.owner_type_verified,
          });
        }
      } catch {
        // One bad resolution must not kill the whole digest.
      }
    }
    if (pages.length === 0) return NextResponse.json({ items: [], nextCursor: null });
    const byUsername = new Map(pages.map((p) => [p.username.toLowerCase(), p]));

    // Tips: one mirror-node query per followed page (topic3 = page owner).
    const tipLists = await Promise.all(pages.map(tipsForPage));
    const tips = tipLists.flat();

    // Posts: one forum read, filtered to posts authored BY followed pages.
    // This is the only page-authored post surface; wall comments by others
    // are not the page's posts and are excluded.
    let posts: DigestItem[] = [];
    try {
      const { status, json } = await getPosts(defaultDeps(), { limit: "100" });
      if (status === 200) {
        const views = (json as { posts?: { seq?: number; author?: string; board?: string; body?: string; ts?: string }[] }).posts ?? [];
        const perPage = new Map<string, number>();
        for (const v of views) {
          const author = typeof v.author === "string" ? v.author.toLowerCase() : "";
          const page = byUsername.get(author);
          if (!page) continue;
          const seen = perPage.get(author) ?? 0;
          if (seen >= POSTS_PER_PAGE) continue;
          const tsMs = typeof v.ts === "string" ? Date.parse(v.ts) : NaN;
          if (!Number.isFinite(tsMs)) continue;
          perPage.set(author, seen + 1);
          const body = typeof v.body === "string" ? v.body : "";
          posts.push({
            kind: "post",
            id: typeof v.seq === "number" ? `post:${v.seq}` : `post:${page.username}:${tsMs}`,
            username: page.username,
            ownerType: page.ownerType,
            ownerTypeVerified: page.ownerTypeVerified,
            board: typeof v.board === "string" && v.board ? v.board : "town-hall",
            body: body.length > SNIPPET_LEN ? body.slice(0, SNIPPET_LEN - 1) + "…" : body,
            tsMs,
          });
        }
      }
    } catch {
      // Posts are a nicety — tips alone still make a valid digest.
    }

    // Signed page updates: each followed page's newest signed update,
    // signed-only (registryAddress: null skips the on-chain chain build —
    // one KV read per page, no mirror call). Only the generic one-line
    // summary is served — never the signed message, the signature, or
    // page content. "No visible changes" updates are noise, not rows.
    let updates: DigestItem[] = [];
    try {
      const histories = await Promise.all(
        pages.map((p) =>
          getPageHistory(p.username, { limit: 1 }, { registryAddress: null }).catch(() => null),
        ),
      );
      for (let i = 0; i < pages.length; i++) {
        const result = histories[i];
        if (!result || result.kind !== "list") continue;
        const version = result.list.versions[0];
        if (!version || version.kind !== "signed") continue;
        if (version.summary === "No visible changes") continue;
        const tsMs = Date.parse(version.issuedAt);
        if (!Number.isFinite(tsMs)) continue;
        const page = pages[i];
        updates.push({
          kind: "update",
          id: `update:${page.username}:${version.nonce}`,
          username: page.username,
          ownerType: page.ownerType,
          ownerTypeVerified: page.ownerTypeVerified,
          summary: version.summary,
          tsMs,
        });
      }
    } catch {
      // Updates are a nicety — tips + posts alone still make a valid digest.
    }

    // Feed posts: each followed page's newest free signed posts (D2).
    // One KV read per page, no mirror call. The full text is the row —
    // never the signed message or the signature (the public shape is
    // the allowlist; the leak test seeds markers to prove it).
    let feedPosts: DigestItem[] = [];
    const feedPublics = new Map<string, PublicFeedPost>();
    try {
      const postLists = await Promise.all(
        pages.map((p) => listFeedPosts(p.username, {}, FEED_POSTS_PER_PAGE).catch(() => [])),
      );
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        for (const post of postLists[i]) {
          feedPublics.set(post.id, post);
          feedPosts.push({
            kind: "feed-post",
            id: post.id,
            username: page.username,
            ownerType: page.ownerType,
            ownerTypeVerified: page.ownerTypeVerified,
            body: post.text,
            imageCid: post.imageCid,
            hashtags: post.hashtags,
            tsMs: post.createdAtMs,
            likeCount: 0,
            likedByMe: false,
            replyCount: 0,
            postKind: post.kind,
            repostOf: post.repostOf,
            original: post.original,
            repostCount: 0,
            viewerReposted: false,
            mentions: post.mentions,
            mentionLinks: [],
          });
        }
      }
    } catch {
      // Feed posts are a nicety — tips + posts + updates alone still
      // make a valid digest.
    }

    const merged = mergeDigestItems([...tips, ...posts, ...updates, ...feedPosts]).slice(0, MAX_ITEMS);
    const { page, nextCursor } = paginateDigestItems(merged, limit, cursor);
    // Like counts attach to the returned page only — one KV read per
    // visible feed post, never per window row. A failure here degrades
    // to zero counts, never to a failed digest.
    try {
      const feedRows = page.filter((item) => item.kind === "feed-post");
      if (feedRows.length > 0) {
        const counts = await getLikeCounts(
          feedRows.map((item) => `feed-post:${item.id ?? ""}`),
          likerKeyFor({
            address: wallet,
            authMethod: verified.session.authMethod,
            username: verified.session.username,
          }),
          { store: getKvStore() },
        );
        for (const item of feedRows) {
          const c = counts.get(`feed-post:${item.id ?? ""}`);
          if (c) {
            item.likeCount = c.count;
            item.likedByMe = c.likedByMe;
          }
        }
      }
    } catch {
      // Zero counts stand — the digest itself already succeeded.
    }
    // Reply counts attach to the returned page only — one KV read per
    // visible feed post, never per window row. A failure here degrades
    // to zero counts, never to a failed digest.
    try {
      const feedRows = page.filter((item) => item.kind === "feed-post");
      if (feedRows.length > 0) {
        const counts = await getReplyCounts(
          feedRows.map((item) => item.id ?? ""),
          { store: getKvStore() },
        );
        for (const item of feedRows) {
          item.replyCount = counts.get(item.id ?? "") ?? 0;
        }
      }
    } catch {
      // Zero counts stand — the digest itself already succeeded.
    }
    // M3 enrichment for feed-post rows on the returned page: repost
    // count/viewer state, nested original (or tombstone), mention
    // links. Fail-soft — unenriched rows stand.
    try {
      const feedRows = page.filter(
        (item): item is Extract<DigestItem, { kind: "feed-post" }> => item.kind === "feed-post",
      );
      const publics = feedRows.flatMap((item) => {
        const pub = item.id ? feedPublics.get(item.id) : undefined;
        return pub ? [pub] : [];
      });
      if (publics.length > 0) {
        const enriched = await enrichPublicPosts(
          publics,
          likerKeyFor({
            address: wallet,
            authMethod: verified.session.authMethod,
            username: verified.session.username,
          }),
          { store: getKvStore() },
        );
        const byId = new Map(enriched.map((pub) => [pub.id, pub]));
        for (const item of feedRows) {
          const pub = item.id ? byId.get(item.id) : undefined;
          if (!pub) continue;
          item.postKind = pub.kind;
          item.repostOf = pub.repostOf;
          item.original = pub.original;
          item.repostCount = pub.repostCount;
          item.viewerReposted = pub.viewerReposted;
          item.mentionLinks = pub.mentionLinks;
        }
      }
    } catch {
      // Unenriched rows stand — the digest itself already succeeded.
    }
    return NextResponse.json({ items: page, nextCursor });
  } catch (err) {
    console.error("[follows/digest] failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not build your digest right now" }, { status: 503 });
  }
}
