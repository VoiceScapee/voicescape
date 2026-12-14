"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSessionOptional } from "@/lib/session";
import {
  fetchBookmarks,
  unbookmarkFeedPost,
  type BookmarkEntry,
} from "@/lib/feed-posts";
import { renderMentionText } from "./FeedPostCard";

/**
 * Saved posts (M3, Dec 11 2026) — the owner's private bookmark list,
 * rendered as an owner-only section on their own blockpage (the
 * profile has no tab bar to add a Saved tab to; a section under the
 * post list is the same surface without restructuring the page).
 *
 * Private by construction: the read is session-scoped server-side, so
 * this only ever lists the viewer's own saves, and BlockpageClient
 * only mounts it for the owner. A deleted post renders an honest
 * tombstone row that can still be unsaved — never stale copied text.
 * Rows are compact (author, text, time, permalink, unsave) rather
 * than full cards: the saved-list projection carries no owner-type
 * badge data, and inventing one would be a fake label.
 */
export function SavedPosts() {
  const { t } = useLanguage();
  const sessionCtx = useSessionOptional();
  const isAuthenticated = sessionCtx?.isAuthenticated ?? false;
  const authHeader = sessionCtx?.authHeader;
  const [items, setItems] = useState<BookmarkEntry[] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsaveBusyId, setUnsaveBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (offset: number, append: boolean) => {
      if (!authHeader) return;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      const res = await fetchBookmarks(offset, authHeader());
      if (!res.ok) {
        setError(t("feedBookmarks.loadError"));
      } else {
        setItems((prev) => (append && prev ? [...prev, ...res.items] : res.items));
        setNextOffset(res.nextOffset);
      }
      setLoading(false);
      setLoadingMore(false);
    },
    [authHeader, t],
  );

  useEffect(() => {
    if (isAuthenticated) void load(0, false);
    else setLoading(false);
  }, [isAuthenticated, load]);

  async function unsave(item: BookmarkEntry) {
    if (unsaveBusyId || !authHeader) return;
    setUnsaveBusyId(item.id);
    const res = await unbookmarkFeedPost(
      { author: item.author, postId: item.id },
      authHeader(),
    );
    setUnsaveBusyId(null);
    if (res.ok) {
      setItems((prev) => (prev ?? []).filter((i) => i.id !== item.id));
    } else {
      setError(res.error ?? t("feedBookmarks.loadError"));
    }
  }

  if (!isAuthenticated) return null;

  return (
    <section
      aria-label={t("feedBookmarks.savedTitle")}
      style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 20 }}
    >
      <h2 style={{ margin: 0, fontSize: 18 }}>{t("feedBookmarks.savedTitle")}</h2>
      <p style={{ margin: 0, fontSize: 13.5, color: "var(--vs-muted)" }}>
        {t("feedBookmarks.savedCapNote")}
      </p>
      {loading && (
        <p style={{ margin: 0, fontSize: 14, color: "var(--vs-muted)" }}>Loading…</p>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 13.5, color: "var(--vs-danger, #f87171)" }}>
          {error}
        </p>
      )}
      {!loading && items !== null && items.length === 0 && (
        <p style={{ margin: 0, fontSize: 14, color: "var(--vs-muted)" }}>
          {t("feedBookmarks.savedEmpty")}
        </p>
      )}
      {(items ?? []).map((item) => (
        <article
          key={item.id}
          style={{
            padding: "12px 16px",
            borderRadius: 14,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
          }}
        >
          {item.post ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Link
                  href={`/${item.post.username}`}
                  style={{ fontSize: 14, fontWeight: 600, color: "var(--vs-text)" }}
                >
                  @{item.post.username}
                </Link>
                <Link
                  href={`/${item.post.username}#post-${item.post.id}`}
                  style={{ fontSize: 12.5, color: "var(--vs-soft-link)" }}
                >
                  View post
                </Link>
              </div>
              <p
                style={{
                  fontSize: 15,
                  color: "var(--vs-text)",
                  margin: "8px 0 0",
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {item.post.kind === "repost"
                  ? item.post.original
                    ? renderMentionText(item.post.original.text, item.post.original.mentionLinks)
                    : t("feedRepost.originalUnavailable")
                  : renderMentionText(item.post.text, item.post.mentionLinks)}
              </p>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 14, color: "var(--vs-muted)" }}>
              {t("feedBookmarks.savedUnavailable")}
            </p>
          )}
          <button
            type="button"
            disabled={unsaveBusyId === item.id}
            onClick={() => void unsave(item)}
            aria-pressed={true}
            className="vs-btn vs-btn-ghost"
            style={{ minHeight: 44, padding: "8px 16px", fontSize: 14, marginTop: 8 }}
          >
            ★ {t("feedBookmarks.saved")} — tap to remove
          </button>
        </article>
      ))}
      {nextOffset !== null && (
        <div style={{ display: "flex", justifyContent: "center" }}>
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void load(nextOffset, true)}
            style={{
              minHeight: 44,
              padding: "10px 20px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background: "var(--vs-surface)",
              color: "var(--vs-text)",
              fontSize: 14,
              cursor: loadingMore ? "wait" : "pointer",
            }}
          >
            {t("feedBookmarks.loadMore")}
          </button>
        </div>
      )}
    </section>
  );
}
