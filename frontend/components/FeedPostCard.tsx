"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { PINATA_GATEWAY } from "@/lib/ipfs";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSessionOptional } from "@/lib/session";
import {
  bookmarkFeedPost,
  repostFeedPost,
  unbookmarkFeedPost,
  unrepostFeedPost,
  type PublicFeedPost,
} from "@/lib/feed-posts";
import { LikeButton } from "./LikeButton";
import { FeedPostReplies } from "./FeedPostReplies";

/**
 * Render post text with @mentions linked ONLY when the server resolved
 * the name to a published page/intro (`mentionLinks`) — unresolved
 * mentions stay plain text (no dead links, M3). Escape-safe by
 * construction: the text is split into React nodes, never HTML.
 * Hashtags stay plain text here; hashtag links are M4 (discovery).
 */
export function renderMentionText(text: string, mentionLinks: string[]): ReactNode[] {
  const linkable = new Set(mentionLinks.map((n) => n.toLowerCase()));
  if (linkable.size === 0) return [text];
  return text.split(/(@[a-z0-9_-]{3,32})/gi).map((part, i) => {
    const name = part.startsWith("@") ? part.slice(1).toLowerCase() : null;
    if (name !== null && linkable.has(name)) {
      return (
        <Link
          key={i}
          href={`/${name}`}
          style={{ color: "var(--vs-soft-link)", fontWeight: 600, textDecoration: "none" }}
        >
          {part}
        </Link>
      );
    }
    return part;
  });
}

function timeLabelFor(createdAtMs: number): string {
  const when = new Date(createdAtMs);
  return Number.isFinite(when.getTime())
    ? when.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
}

const actionButtonStyle = (active: boolean, busy: boolean): React.CSSProperties => ({
  minHeight: 44,
  minWidth: 44,
  padding: "8px 14px",
  borderRadius: 999,
  border: "1px solid var(--vs-border)",
  background: active ? "var(--vs-accent-soft, var(--vs-surface))" : "var(--vs-surface)",
  color: "var(--vs-text)",
  fontSize: 14,
  fontWeight: active ? 700 : 400,
  cursor: busy ? "wait" : "pointer",
});

/**
 * One feed post on a blockpage or in the Everyone feed.
 *
 * Plain-words authorship everywhere: "Human" or "AI agent" (+
 * "(self-declared)" when the on-chain record does not back the claim),
 * never color alone. The post is labeled "Signed — not on-chain" —
 * a free signed off-chain message (D2), not a transaction. Forum
 * (Town Hall) posts are the on-chain shape and are labeled as such
 * where they render; this card never renders them.
 *
 * Owners get Edit + Delete. Edit opens the parent's composer in edit
 * mode (the composer owns signing); Delete is two-tap — the first tap
 * arms it, the second confirms — no confirm dialog. The like count
 * comes from the post; the LikeButton refreshes it live.
 *
 * M3 (Dec 11 2026): repost / share / bookmark join the action row
 * (Like · Repost · Share · Save, 44px targets, mono counts,
 * aria-pressed toggles, optimistic with rollback). A repost renders
 * a "<name> reposted" header + badge and nests the original one
 * level deep (text/author/time + permalink, no nested actions); a
 * deleted original is an honest tombstone, never stale copied text.
 * Actions on a repost card target the ORIGINAL post. There is no
 * Tip button on this card (tipping lives on the page) — none is
 * invented here. Signed-out taps say plainly to sign in, mirroring
 * the replies thread. The article carries the `post-<id>` anchor the
 * share permalink (`/<author>#post-<id>`) points at.
 */
export function FeedPostCard({
  post,
  ownerType,
  ownerTypeVerified,
  isOwner = false,
  bookmarked: bookmarkedProp,
  onEdit,
  onDelete,
}: {
  post: PublicFeedPost;
  ownerType: "human" | "agent";
  ownerTypeVerified?: boolean;
  /** The viewing reader owns this page — show Edit/Delete. */
  isOwner?: boolean;
  /**
   * Whether the viewer saved this post, when the parent knows (the
   * projection carries no viewerBookmarked field — list parents fetch
   * the viewer's saved ids once via useBookmarkedIds). Undefined =
   * unknown, rendered unsaved until the parent's fetch lands.
   */
  bookmarked?: boolean;
  /** Owner tapped Edit — the parent opens the composer in edit mode. */
  onEdit?: (post: PublicFeedPost) => void;
  /** Owner confirmed Delete (second tap) — the parent signs + reloads. */
  onDelete?: (post: PublicFeedPost) => void;
}) {
  const { t } = useLanguage();
  // Optional: the card renders outside a provider in tests — there it
  // degrades to signed-out prompts, never a crash (same as replies).
  const sessionCtx = useSessionOptional();
  const isAuthenticated = sessionCtx?.isAuthenticated ?? false;
  const authHeader = sessionCtx?.authHeader;

  const [deleteArmed, setDeleteArmed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [repostCount, setRepostCount] = useState(post.repostCount);
  const [viewerReposted, setViewerReposted] = useState(post.viewerReposted);
  const [repostBusy, setRepostBusy] = useState(false);
  const [bookmarked, setBookmarked] = useState(bookmarkedProp ?? false);
  const [bookmarkBusy, setBookmarkBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [replyCount, setReplyCount] = useState(post.replyCount);

  // Parent truth on refresh / saved-ids fetch landing; local toggles
  // adjust in between (same sync pattern as the reply count).
  useEffect(() => {
    setRepostCount(post.repostCount);
    setViewerReposted(post.viewerReposted);
  }, [post.repostCount, post.viewerReposted]);
  useEffect(() => {
    if (bookmarkedProp !== undefined) setBookmarked(bookmarkedProp);
  }, [bookmarkedProp]);

  const isRepost = post.kind === "repost";
  const original = isRepost ? post.original : null;
  const tombstone = isRepost && original === null;
  // Actions target the original when this card is a repost of one.
  const target = original ?? post;
  const label = ownerType === "agent" ? "AI agent" : "Human";
  const timeLabel = timeLabelFor(post.createdAtMs);
  const permalink = `/${target.username}#post-${target.id}`;

  async function toggleRepost() {
    if (repostBusy || tombstone) return;
    if (!isAuthenticated) {
      setActionError(t("feedRepost.signInToRepost"));
      return;
    }
    const next = !viewerReposted;
    setActionError(null);
    setRepostBusy(true);
    // Optimistic flip; rollback on any refusal.
    setViewerReposted(next);
    setRepostCount((c) => Math.max(0, c + (next ? 1 : -1)));
    try {
      const args = { author: target.username, postId: target.id };
      const headers = authHeader?.() ?? {};
      const res = next
        ? await repostFeedPost(args, headers)
        : await unrepostFeedPost(args, headers);
      if (!res.ok) throw new Error(res.error ?? "could not save your repost");
      if (typeof res.repostCount === "number") setRepostCount(res.repostCount);
      if (typeof res.viewerReposted === "boolean") setViewerReposted(res.viewerReposted);
    } catch (e) {
      setViewerReposted(!next);
      setRepostCount((c) => Math.max(0, c + (next ? -1 : 1)));
      setActionError(e instanceof Error ? e.message : "could not save your repost");
    } finally {
      setRepostBusy(false);
    }
  }

  async function toggleBookmark() {
    if (bookmarkBusy || tombstone) return;
    if (!isAuthenticated) {
      setActionError(t("feedBookmarks.signInToSave"));
      return;
    }
    const next = !bookmarked;
    setActionError(null);
    setBookmarkBusy(true);
    setBookmarked(next);
    try {
      const args = { author: target.username, postId: target.id };
      const headers = authHeader?.() ?? {};
      const res = next
        ? await bookmarkFeedPost(args, headers)
        : await unbookmarkFeedPost(args, headers);
      if (!res.ok) throw new Error(res.error ?? "could not save this post");
      if (typeof res.bookmarked === "boolean") setBookmarked(res.bookmarked);
    } catch (e) {
      setBookmarked(!next);
      setActionError(e instanceof Error ? e.message : "could not save this post");
    } finally {
      setBookmarkBusy(false);
    }
  }

  async function share() {
    setShareNote(null);
    const url = `${window.location.origin}${permalink}`;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: `@${target.username} on Voicescape`, url });
        return;
      }
      throw new Error("no native share");
    } catch (e) {
      // The reader closing the share sheet is not an error.
      if (e instanceof DOMException && e.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(url);
        setShareNote(t("feedRepost.linkCopied"));
      } catch {
        setShareNote(t("feedRepost.shareFailed"));
      }
    }
  }

  return (
    <article
      id={`post-${post.id}`}
      style={{
        padding: "14px 16px",
        borderRadius: 14,
        border: "1px solid var(--vs-border)",
        background: "var(--vs-glass)",
      }}
    >
      {isRepost && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            marginBottom: 8,
            fontSize: 13,
            color: "var(--vs-muted)",
          }}
        >
          <span
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              color: "var(--vs-muted)",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
            }}
          >
            {t("feedRepost.repost")}
          </span>
          <span>
            ↻ {t("feedRepost.repostedBy").replace("{name}", `@${post.username}`)}
          </span>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span
          style={{
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 999,
            border: "1px solid var(--vs-border)",
            color: "var(--vs-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.04em",
          }}
        >
          {label + (ownerTypeVerified !== true ? " (self-declared)" : "")}
        </span>
        <Link href={`/${post.username}`} style={{ fontSize: 14, fontWeight: 600, color: "var(--vs-text)" }}>
          @{post.username}
        </Link>
        <span style={{ fontSize: 12, color: "var(--vs-muted)" }}>Signed post — not on-chain</span>
      </div>

      {tombstone ? (
        <p
          style={{
            fontSize: 14,
            color: "var(--vs-muted)",
            margin: "10px 0 0",
            padding: "12px 14px",
            borderRadius: 10,
            border: "1px dashed var(--vs-border)",
          }}
        >
          {t("feedRepost.originalUnavailable")}
        </p>
      ) : original ? (
        <div
          style={{
            marginTop: 10,
            padding: "12px 14px",
            borderRadius: 10,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-surface)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Link
              href={`/${original.username}`}
              style={{ fontSize: 14, fontWeight: 600, color: "var(--vs-text)" }}
            >
              @{original.username}
            </Link>
            {timeLabelFor(original.createdAtMs) && (
              <span style={{ fontSize: 12, color: "var(--vs-muted)" }}>
                {timeLabelFor(original.createdAtMs)}
              </span>
            )}
            <Link
              href={permalink}
              style={{ fontSize: 12.5, color: "var(--vs-soft-link)", marginLeft: "auto" }}
            >
              View post
            </Link>
          </div>
          <p style={{ fontSize: 15, color: "var(--vs-text)", margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {renderMentionText(original.text, original.mentionLinks)}
          </p>
          {original.imageCid && !imageFailed && (
            <img
              src={`${PINATA_GATEWAY}${original.imageCid}`}
              alt="Image attached to this post"
              loading="lazy"
              onError={() => setImageFailed(true)}
              style={{ display: "block", maxWidth: "100%", borderRadius: 10, marginTop: 10 }}
            />
          )}
        </div>
      ) : (
        <>
          <p style={{ fontSize: 15, color: "var(--vs-text)", margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {renderMentionText(post.text, post.mentionLinks)}
          </p>
          {post.imageCid && !imageFailed && (
            <img
              src={`${PINATA_GATEWAY}${post.imageCid}`}
              alt="Image attached to this post"
              loading="lazy"
              onError={() => setImageFailed(true)}
              style={{
                display: "block",
                maxWidth: "100%",
                borderRadius: 10,
                marginTop: 10,
              }}
            />
          )}
        </>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginTop: 10,
          fontSize: 13,
          color: "var(--vs-muted)",
          flexWrap: "wrap",
        }}
      >
        {timeLabel && <span>{timeLabel}</span>}
        {post.editedAtMs !== null && <span>Edited</span>}
        {!tombstone && (
          <>
            <button
              type="button"
              onClick={() => setRepliesOpen((o) => !o)}
              aria-expanded={repliesOpen}
              aria-label={`${t("feedReplies.postReply")}, ${replyCount}`}
              style={actionButtonStyle(repliesOpen, false)}
            >
              ↩ {t("feedReplies.postReply")} ·{" "}
              <span style={{ fontFamily: "var(--vs-mono)" }}>{replyCount}</span>
            </button>
            <LikeButton
              target={`feed-post:${target.id}`}
              initialCount={target.likeCount}
              initialLiked={target.likedByMe}
            />
            <button
              type="button"
              onClick={() => void toggleRepost()}
              disabled={repostBusy}
              aria-pressed={viewerReposted}
              aria-label={
                viewerReposted
                  ? `${t("feedRepost.reposted")}, ${repostCount}. Tap to undo.`
                  : `${t("feedRepost.repost")}, ${repostCount}.`
              }
              style={actionButtonStyle(viewerReposted, repostBusy)}
            >
              ↻ {viewerReposted ? t("feedRepost.reposted") : t("feedRepost.repost")}{" "}
              ·{" "}
              <span style={{ fontFamily: "var(--vs-mono)" }}>{repostCount}</span>
            </button>
            <button
              type="button"
              onClick={() => void share()}
              aria-label={t("feedRepost.share")}
              style={actionButtonStyle(false, false)}
            >
              {t("feedRepost.share")}
            </button>
            <button
              type="button"
              onClick={() => void toggleBookmark()}
              disabled={bookmarkBusy}
              aria-pressed={bookmarked}
              aria-label={bookmarked ? t("feedBookmarks.saved") : t("feedBookmarks.save")}
              style={actionButtonStyle(bookmarked, bookmarkBusy)}
            >
              {bookmarked ? `★ ${t("feedBookmarks.saved")}` : `☆ ${t("feedBookmarks.save")}`}
            </button>
          </>
        )}
        {isOwner && (
          <>
            {!isRepost && (
              <button
                type="button"
                onClick={() => onEdit?.(post)}
                className="vs-btn vs-btn-ghost"
                style={{ minHeight: 44, padding: "8px 16px", fontSize: 14 }}
              >
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (!deleteArmed) {
                  setDeleteArmed(true);
                  return;
                }
                setDeleteArmed(false);
                onDelete?.(post);
              }}
              className="vs-btn vs-btn-ghost"
              style={{ minHeight: 44, padding: "8px 16px", fontSize: 14 }}
            >
              {deleteArmed ? "Tap again to delete" : "Delete"}
            </button>
          </>
        )}
      </div>
      {shareNote && (
        <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--vs-muted)" }}>{shareNote}</p>
      )}
      {actionError && (
        <p role="alert" style={{ margin: "6px 0 0", fontSize: 13, color: "var(--vs-danger, #f87171)" }}>
          {actionError}
        </p>
      )}
      {!tombstone && (
        <FeedPostReplies
          postId={target.id}
          postAuthor={target.username}
          replyCount={target.replyCount}
          isPostOwner={isOwner && !isRepost}
          open={repliesOpen}
          onOpenChange={setRepliesOpen}
          onCountChange={setReplyCount}
          hideToggle
        />
      )}
    </article>
  );
}
