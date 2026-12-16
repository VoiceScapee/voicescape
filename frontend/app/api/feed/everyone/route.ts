/**
 * GET /api/feed/everyone — the public Everyone feed (M1, Dec 10 2026).
 *
 * FEED POSTS ONLY — not the digest's four sources. Tips keep their home
 * (the pulse), Town Hall posts keep the forum, updates keep the page
 * histories; this endpoint serves signed feed posts from every page,
 * newest first, strictly chronological, never ranked.
 *
 * Read path (the M1 design decision): the global `feed-posts:index`
 * (refs only, capped 500) + mget of the per-page lists that can
 * contribute to the returned page, projected through the existing
 * `toPublicFeedPost` allowlist. A ref whose record is gone is skipped
 * and the walk backfills from the next refs — a dangling ref is
 * tolerated by construction, never served.
 *
 * Public, no session required: signed-out readers get the posts with
 * 0/false likes. A session (wallet, code, or passkey) attaches real
 * like counts + likedByMe for the returned page only. Owner types
 * resolve per returned page via the Registry (fail-soft: human,
 * unverified — the same fail-closed labels as the digest).
 *
 * Rate limit: 60/min per IP (own bucket). Cursor pagination over a
 * newest-60 window, the same window the digest pages within.
 */
import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import { assessOwnerType } from "@/lib/owner-type";
import { getKvStore } from "@/lib/server/store";
import { ipGate } from "@/lib/server/rate-limit";
import { SnapshotCache, degradedHeaders } from "@/lib/server/stayup";
import { publicCacheHeaders } from "@/lib/server/public-cache";
import {
  listFeedPostRecordsMany,
  readFeedPostsIndex,
  toPublicFeedPost,
  type FeedPostRecord,
} from "@/lib/server/feed-posts";
import { getLikeCounts, likerKeyFor } from "@/lib/server/feed-likes";
import { tursoListFeedPosts, tursoReadEnabled } from "@/lib/server/turso-feed";
import { getReplyCounts } from "@/lib/server/feed-post-replies";
import { enrichPublicPosts } from "@/lib/server/feed-reposts";
import { mergeDigestItems, paginateDigestItems, type DigestItem } from "@/lib/follows";
import type { EveryoneFeedPost } from "@/lib/feed-posts";
import { FIRST_FEED_SNAPSHOT, firstFeedSnapshotPosts } from "@/lib/first-feed-snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Newest found posts the cursor pages within (same window as the digest). */
const WINDOW = 60;
/** Index refs walked to fill the window — headroom for dangling refs. */
const REF_SCAN = 120;
/* Last-good public snapshot (likedByMe stripped — never cache session
 * data). Served degraded when KV is down so the feed stays up. */
const feedSnapshot = new SnapshotCache<{ items: EveryoneFeedPost[]; nextCursor: string | null }>(
  (v) => v.items.length === 0,
);

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "feed-everyone",
    "IP_RATE_LIMIT_FEED_EVERYONE",
    60,
    "too many feed requests from this network — try again later",
    { failOpenRead: true },
  );
  if (gated) return gated;
  const params = req.nextUrl.searchParams;
  const limitRaw = Number(params.get("limit") ?? "20");
  const limit = Number.isFinite(limitRaw)
    ? Math.min(20, Math.max(1, Math.floor(limitRaw)))
    : 20;
  const cursor = params.get("cursor");

  const store = getKvStore();
  try {
    const refs = await readFeedPostsIndex(store);
    const usernames = [...new Set(refs.slice(0, REF_SCAN).map((r) => r.username))];
    const lists = await listFeedPostRecordsMany(usernames, store);
    const byId = new Map<string, FeedPostRecord>();
    for (const rows of lists.values()) for (const row of rows) byId.set(row.id, row);

    // Collect the window newest-first, skipping refs whose record is
    // gone (deleted without an index cleanup, or an expired list).
    // DigestItems are only the pagination vehicle here — the response
    // is projected from the records in byId, never from the items.
    const window: DigestItem[] = [];
    for (const ref of refs) {
      if (window.length >= WINDOW) break;
      const row = byId.get(ref.postId);
      if (!row) continue;
      window.push({
        kind: "feed-post",
        id: row.id,
        username: ref.username,
        ownerType: "human",
        ownerTypeVerified: false,
        body: row.text,
        imageCid: row.imageCid,
        hashtags: row.hashtags,
        tsMs: row.createdAtMs,
        likeCount: 0,
        likedByMe: false,
      });
    }
    const { page, nextCursor } = paginateDigestItems(mergeDigestItems(window), limit, cursor);

    // Owner types for the returned page only (Registry read, fail-soft).
    const ownerTypes = new Map<
      string,
      { ownerType: "human" | "agent"; ownerTypeVerified?: boolean }
    >();
    await Promise.all(
      page.map(async (item) => {
        if (item.kind !== "feed-post" || ownerTypes.has(item.username)) return;
        try {
          const p = await defaultRegistryPort().resolvePage(item.username);
          if (!p) {
            ownerTypes.set(item.username, { ownerType: "human" });
            return;
          }
          const assessed = assessOwnerType(p.ownerType, p.operator, p.purpose);
          ownerTypes.set(item.username, {
            ownerType: assessed.owner_type,
            ownerTypeVerified: assessed.owner_type_verified,
          });
        } catch {
          ownerTypes.set(item.username, { ownerType: "human" });
        }
      }),
    );

    // Like counts for the returned page only; signed-out readers get
    // 0/false. A failure here degrades to zero counts, never to a
    // failed feed.
    const counts = new Map<string, { count: number; likedByMe: boolean }>();
    let viewerKey: string | null = null;
    try {
      const feedRows = page.filter((item) => item.kind === "feed-post");
      if (feedRows.length > 0) {
        const verified = await defaultAuthPort()
          .verifySession(sessionCredentialFrom(req), { allowCode: true })
          .catch(() => null);
        const liker =
          verified && verified.ok
            ? likerKeyFor({
                address: verified.session.address,
                authMethod: verified.session.authMethod,
                username: verified.session.username,
              })
            : null;
        viewerKey = liker;
        const got = await getLikeCounts(
          feedRows.map((item) => `feed-post:${item.id ?? ""}`),
          liker,
          { store },
        );
        for (const [k, v] of got) counts.set(k, v);
      }
    } catch {
      // Zero counts stand — the feed itself already succeeded.
    }

    // Reply counts for the returned page only — one KV get per post,
    // fail-soft to zero, same shape as the like counts above.
    const replyCounts = new Map<string, number>();
    try {
      const feedRows = page.filter((item) => item.kind === "feed-post");
      if (feedRows.length > 0) {
        const got = await getReplyCounts(
          feedRows.map((item) => item.id ?? ""),
          { store },
        );
        for (const [k, v] of got) replyCounts.set(k, v);
      }
    } catch {
      // Zero counts stand — the feed itself already succeeded.
    }

    const items: EveryoneFeedPost[] = [];
    for (const item of page) {
      if (item.kind !== "feed-post") continue;
      const record = byId.get(item.id ?? "");
      if (!record) continue;
      const c = counts.get(`feed-post:${record.id}`);
      const pub = toPublicFeedPost(
        record,
        {
          count: c?.count ?? 0,
          likedByMe: c?.likedByMe ?? false,
        },
        { count: replyCounts.get(record.id) ?? 0 },
      );
      const ot = ownerTypes.get(record.username) ?? { ownerType: "human" as const };
      items.push({ ...pub, ownerType: ot.ownerType, ownerTypeVerified: ot.ownerTypeVerified });
    }
    // M3 enrichment, fail-soft.
    const enriched = await enrichPublicPosts(items, viewerKey, { store }).catch(() => items);
    const out: EveryoneFeedPost[] = enriched.map((pub, i) => ({ ...items[i], ...pub }));
    if (!cursor) {
      feedSnapshot.put({
        items: out.map((i) => ({ ...i, likedByMe: false })),
        nextCursor,
      });
    }
    if (!cursor && out.length === 0) {
      return NextResponse.json(
        { items: firstFeedSnapshotPosts(limit), nextCursor: null, degraded: true, snapshot: FIRST_FEED_SNAPSHOT },
        { headers: degradedHeaders("fallback") },
      );
    }
    // CDN-cache only the signed-out variant (identical for every
    // caller); a session variant carries likedByMe and stays no-store.
    // vercel.json carve-out matches only when x-vs-session is absent.
    return NextResponse.json(
      { items: out, nextCursor },
      sessionCredentialFrom(req) ? undefined : { headers: publicCacheHeaders(15, 60) },
    );
  } catch (err) {
    console.error("[feed/everyone] failed:", err instanceof Error ? err.message : String(err));
    // Turso read fallback (env-flagged): KV down -> Turso -> snapshot -> 503.
    if (!cursor && tursoReadEnabled()) {
      try {
        const rows = await tursoListFeedPosts(60);
        if (rows.length) return NextResponse.json(
          { items: rows.slice(0, limit).map((r) => ({ ...toPublicFeedPost(r), ownerType: "human" as const })), nextCursor: null, degraded: true },
          { headers: degradedHeaders("degraded") });
      } catch { /* fall through to snapshot */ }
    }
    const snap = cursor ? null : feedSnapshot.peek();
    if (snap) {
      return NextResponse.json(
        { ...snap.value, degraded: true },
        { headers: degradedHeaders("degraded", snap.snapshotAtMs) },
      );
    }
    if (!cursor) {
      return NextResponse.json(
        { items: firstFeedSnapshotPosts(limit), nextCursor: null, degraded: true, snapshot: FIRST_FEED_SNAPSHOT },
        { headers: degradedHeaders("fallback") },
      );
    }
    return NextResponse.json(
      { error: "could not load the feed right now", degraded: true },
      { status: 503, headers: degradedHeaders("fallback") },
    );
  }
}
