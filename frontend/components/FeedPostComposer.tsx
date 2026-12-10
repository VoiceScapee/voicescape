"use client";

import { useState } from "react";
import { useSession } from "@/lib/session";
import { getHederaPairing } from "@/lib/wallet";
import { pinImageFile, PINATA_GATEWAY } from "@/lib/ipfs";
import {
  MAX_FEED_POST_TEXT_LEN,
  signAndSubmitFeedPost,
  type PublicFeedPost,
} from "@/lib/feed-posts";

/**
 * Compose a feed post (text + optional image) — create or edit.
 *
 * Posting is free: a signed off-chain message, no transaction, no
 * fee. Wallet sessions sign with their own key; code/passkey sessions
 * post via the session itself (dual-path). The composer says so in
 * plain words: "Signed — not recorded on-chain." Images reuse the
 * builder's IPFS path (pinImageFile → /api/pin, Pinata server-side).
 * Video is deferred to Phase 5 — the composer takes images only.
 */
export function FeedPostComposer({
  username,
  nextNonce,
  initialPost = null,
  onPosted,
  onCancel,
}: {
  username: string;
  /** The nonce the next create/edit signs with (from the list read). */
  nextNonce: number;
  /** Set for edit mode — the post being edited. */
  initialPost?: PublicFeedPost | null;
  /** After a successful create/edit — the parent reloads the list. */
  onPosted: (post: PublicFeedPost) => void;
  /** Edit mode only — abandon the edit. */
  onCancel?: () => void;
}) {
  const { session, authHeader } = useSession();
  const [text, setText] = useState(initialPost?.text ?? "");
  const [imageCid, setImageCid] = useState<string | null>(initialPost?.imageCid ?? null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEdit = initialPost !== null;
  const remaining = MAX_FEED_POST_TEXT_LEN - text.length;

  const attachImage = async (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("That is not an image file.");
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const cid = await pinImageFile(file);
      setImageCid(cid);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Image upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError("Write something first.");
      return;
    }
    if (text.length > MAX_FEED_POST_TEXT_LEN) {
      setError(`Posts are at most ${MAX_FEED_POST_TEXT_LEN} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await signAndSubmitFeedPost({
        username,
        action: isEdit ? "edit" : "create",
        postId: initialPost?.id,
        text,
        imageCid,
        nonce: nextNonce,
        walletSession: session ? { address: session.address } : null,
        pairing: session ? getHederaPairing() : null,
        headers: authHeader(),
      });
      if (!res.ok) throw new Error(res.error ?? "could not post");
      if (!res.post) throw new Error("the post did not come back — reload and check");
      setText("");
      setImageCid(null);
      onPosted(res.post);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not post");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        padding: "14px 16px",
        borderRadius: 14,
        border: "1px solid var(--vs-border)",
        background: "var(--vs-surface)",
      }}
    >
      <label
        htmlFor={isEdit ? "feed-post-edit" : "feed-post-new"}
        style={{ display: "block", fontSize: 15, fontWeight: 600, marginBottom: 8 }}
      >
        {isEdit ? "Edit your post" : "Share a post"}
      </label>
      <textarea
        id={isEdit ? "feed-post-edit" : "feed-post-new"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MAX_FEED_POST_TEXT_LEN}
        rows={4}
        placeholder="What's happening on your blockpage?"
        aria-label={isEdit ? "Edit your post" : "Write a post"}
        style={{
          width: "100%",
          minHeight: 88,
          padding: "10px 12px",
          borderRadius: 10,
          border: "1px solid var(--vs-border)",
          background: "var(--vs-glass)",
          color: "var(--vs-text)",
          fontSize: 15,
          resize: "vertical",
        }}
      />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginTop: 6,
          fontSize: 13,
          color: "var(--vs-muted)",
          flexWrap: "wrap",
        }}
      >
        <span>
          {remaining} characters left · Signed — not recorded on-chain · Free to post
        </span>
      </div>
      {imageCid && (
        <div style={{ marginTop: 10 }}>
          <img
            src={`${PINATA_GATEWAY}${imageCid}`}
            alt="Attached image preview"
            style={{ display: "block", maxWidth: "100%", borderRadius: 10 }}
          />
          <button
            type="button"
            onClick={() => setImageCid(null)}
            className="vs-btn vs-btn-ghost"
            style={{ minHeight: 44, padding: "8px 16px", fontSize: 14, marginTop: 8 }}
          >
            Remove image
          </button>
        </div>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <label
          htmlFor="feed-post-image"
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            padding: "8px 16px",
            borderRadius: 10,
            border: "1px solid var(--vs-border)",
            fontSize: 14,
            cursor: uploading ? "wait" : "pointer",
          }}
        >
          {uploading ? "Uploading…" : "Add an image"}
          <input
            id="feed-post-image"
            type="file"
            accept="image/*"
            disabled={uploading || busy}
            onChange={(e) => {
              void attachImage(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
            style={{ display: "none" }}
          />
        </label>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || uploading || !text.trim()}
          className="vs-btn vs-btn-primary"
          style={{ minHeight: 44, padding: "8px 22px", fontSize: 15 }}
        >
          {busy ? "Posting…" : isEdit ? "Save edit" : "Post"}
        </button>
        {isEdit && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="vs-btn vs-btn-ghost"
            style={{ minHeight: 44, padding: "8px 16px", fontSize: 14 }}
          >
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p role="alert" style={{ fontSize: 13, color: "#f87171", margin: "8px 0 0" }}>
          {error}
        </p>
      )}
    </div>
  );
}
