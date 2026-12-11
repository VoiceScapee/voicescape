"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/lib/session";
import { getHederaPairing } from "@/lib/wallet";
import {
  fetchFeedPosts,
  signAndSubmitFeedPost,
  type PublicFeedPost,
} from "@/lib/feed-posts";
import { FeedPostComposer } from "./FeedPostComposer";
import { FeedPostCard } from "./FeedPostCard";
import { useBookmarkedIds } from "./useBookmarkedIds";

/**
 * A page's feed posts: composer (owner only) + newest-first list.
 *
 * Reads are public; the list loads with the caller's session attached
 * so like counts and liked-by-me are correct. Empty state is honest
 * — "No posts yet." — never invented activity.
 */
export function FeedPostList({
  username,
  isOwner = false,
  ownerType,
  ownerTypeVerified,
}: {
  username: string;
  isOwner?: boolean;
  ownerType: "human" | "agent";
  ownerTypeVerified?: boolean;
}) {
  const { session, authHeader } = useSession();
  const bookmarkedIds = useBookmarkedIds();
  const [posts, setPosts] = useState<PublicFeedPost[]>([]);
  const [nextNonce, setNextNonce] = useState(1);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<PublicFeedPost | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchFeedPosts(username, authHeader());
      setPosts(res.posts);
      setNextNonce(res.nextNonce);
      setError(null);
    } catch {
      setError("Could not load posts. Try again.");
    } finally {
      setLoading(false);
    }
  }, [username, authHeader]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDelete = useCallback(
    async (post: PublicFeedPost) => {
      setError(null);
      try {
        const res = await signAndSubmitFeedPost({
          username,
          action: "delete",
          postId: post.id,
          nonce: nextNonce,
          walletSession: session ? { address: session.address } : null,
          pairing: session ? getHederaPairing() : null,
          headers: authHeader(),
        });
        if (!res.ok) throw new Error(res.error ?? "could not delete the post");
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "could not delete the post");
      }
    },
    [username, nextNonce, session, authHeader, load],
  );

  return (
    <section aria-label="Feed posts" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {isOwner && !editing && (
        <FeedPostComposer
          username={username}
          nextNonce={nextNonce}
          onPosted={() => void load()}
        />
      )}
      {isOwner && editing && (
        <FeedPostComposer
          username={username}
          nextNonce={nextNonce}
          initialPost={editing}
          onPosted={() => {
            setEditing(null);
            void load();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {loading && <p style={{ fontSize: 14, color: "var(--vs-muted)" }}>Loading posts…</p>}
      {!loading && posts.length === 0 && (
        <p style={{ fontSize: 14, color: "var(--vs-muted)" }}>
          {isOwner ? "No posts yet — share your first one above." : "No posts yet."}
        </p>
      )}
      {posts.map((post) => (
        <FeedPostCard
          key={post.id}
          post={post}
          ownerType={ownerType}
          ownerTypeVerified={ownerTypeVerified}
          isOwner={isOwner}
          bookmarked={bookmarkedIds.has(post.original?.id ?? post.id)}
          onEdit={isOwner ? setEditing : undefined}
          onDelete={isOwner ? (p) => void handleDelete(p) : undefined}
        />
      ))}
      {error && (
        <p role="alert" style={{ fontSize: 13, color: "#f87171" }}>
          {error}
        </p>
      )}
    </section>
  );
}
