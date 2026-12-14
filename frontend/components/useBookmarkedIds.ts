"use client";

import { useEffect, useState } from "react";
import { useSessionOptional } from "@/lib/session";
import { fetchBookmarks } from "@/lib/feed-posts";

/**
 * The viewer's saved post ids, fetched once per list mount (M3).
 *
 * The public post projection deliberately carries no viewerBookmarked
 * field (bookmarks are private — never in a public shape), so list
 * parents (Everyone feed, blockpage post list) read the viewer's own
 * saved list once and mark the cards. Pages through the whole list
 * (cap 200, 20/page — at most 10 reads, signed-in only) so a save
 * beyond page one still renders saved. Signed out or on any failure
 * the set stays empty: cards render unsaved and a tap still works
 * (the POST is idempotent), never a broken list.
 */
export function useBookmarkedIds(): ReadonlySet<string> {
  const sessionCtx = useSessionOptional();
  const isAuthenticated = sessionCtx?.isAuthenticated ?? false;
  const authHeader = sessionCtx?.authHeader;
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!isAuthenticated || !authHeader) {
      setIds(new Set());
      return;
    }
    let cancelled = false;
    (async () => {
      const found = new Set<string>();
      let offset: number | null = 0;
      // Bounded by the server cap (200 / 20 per page = 10 pages).
      for (let page = 0; page < 10 && offset !== null; page++) {
        const res = await fetchBookmarks(offset, authHeader());
        if (cancelled) return;
        if (!res.ok) break;
        for (const item of res.items) found.add(item.id);
        offset = res.nextOffset;
      }
      if (!cancelled) setIds(found);
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, authHeader]);

  return ids;
}
