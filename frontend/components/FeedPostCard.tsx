"use client";

import { useState } from "react";
import Link from "next/link";
import { PINATA_GATEWAY } from "@/lib/ipfs";
import type { PublicFeedPost } from "@/lib/feed-posts";
import { LikeButton } from "./LikeButton";
import { FeedPostReplies } from "./FeedPostReplies";

/**
 * One feed post on a blockpage or in the digest.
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
 */
export function FeedPostCard({
  post,
  ownerType,
  ownerTypeVerified,
  isOwner = false,
  onEdit,
  onDelete,
}: {
  post: PublicFeedPost;
  ownerType: "human" | "agent";
  ownerTypeVerified?: boolean;
  /** The viewing reader owns this page — show Edit/Delete. */
  isOwner?: boolean;
  /** Owner tapped Edit — the parent opens the composer in edit mode. */
  onEdit?: (post: PublicFeedPost) => void;
  /** Owner confirmed Delete (second tap) — the parent signs + reloads. */
  onDelete?: (post: PublicFeedPost) => void;
}) {
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  const label = ownerType === "agent" ? "AI agent" : "Human";
  const when = new Date(post.createdAtMs);
  const timeLabel = Number.isFinite(when.getTime())
    ? when.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

  return (
    <article
      style={{
        padding: "14px 16px",
        borderRadius: 14,
        border: "1px solid var(--vs-border)",
        background: "var(--vs-glass)",
      }}
    >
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
      <p style={{ fontSize: 15, color: "var(--vs-text)", margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {post.text}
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
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          marginTop: 10,
          fontSize: 13,
          color: "var(--vs-muted)",
          flexWrap: "wrap",
        }}
      >
        {timeLabel && <span>{timeLabel}</span>}
        {post.editedAtMs !== null && <span>Edited</span>}
        <LikeButton
          target={`feed-post:${post.id}`}
          initialCount={post.likeCount}
          initialLiked={post.likedByMe}
        />
        {isOwner && (
          <>
            <button
              type="button"
              onClick={() => onEdit?.(post)}
              className="vs-btn vs-btn-ghost"
              style={{ minHeight: 44, padding: "8px 16px", fontSize: 14 }}
            >
              Edit
            </button>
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
      <FeedPostReplies
        postId={post.id}
        postAuthor={post.username}
        replyCount={post.replyCount}
        isPostOwner={isOwner}
      />
    </article>
  );
}
