"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSessionOptional } from "@/lib/session";
import { SESSION_HEADER } from "@/lib/session-message";
import {
  fetchFeedPostReplies,
  MAX_FEED_REPLY_LEN,
  type FeedPostReply,
} from "@/lib/feed-posts";

/**
 * One shared reply thread + composer for a feed post (M2, Dec 10 2026).
 * Used by FeedPostCard (Everyone feed + blockpage lists) and the
 * digest's DigestRow — three render sites, one implementation.
 *
 * - Flat, one level, oldest first, 500 chars, no links, no edit.
 * - Collapsed behind the count; the thread loads lazily on expand.
 * - Anyone signed in who has published a page or an intro can reply
 *   to anyone's post (the server is the authority on the gate — the
 *   composer shows for every signed-in reader, and a 403 says plainly
 *   they need to publish first). Signed-out visitors read the thread
 *   but see "Sign in to reply."
 * - Delete is two-tap (arm, then confirm). The reply's author may
 *   delete it, and so may the post's author. No staff delete in M2.
 * - Delete visibility: the viewer's handle is known for code/passkey
 *   sessions (codeUsername / passkeyUsername); wallet sessions carry
 *   no handle client-side, so a wallet-signed replier doesn't see
 *   their own delete button here — the server still enforces
 *   authorship on every delete, and the post-owner path covers the
 *   card on the author's own page. (A reverse address→handle lookup
 *   would close this; it is not built in M2.)
 * - 375px rules: 44px+ targets, wrapping rows, text wraps anywhere.
 */
export function FeedPostReplies({
  postId,
  postAuthor,
  replyCount,
  isPostOwner = false,
  open: openProp,
  onOpenChange,
  onCountChange,
  hideToggle = false,
}: {
  /** `feed:<username>:<nonce>` — the post this thread belongs to. */
  postId: string;
  /** Handle the post was published under (for the composer label). */
  postAuthor: string;
  /** Server-attached reply count (the collapsed affordance). */
  replyCount: number;
  /** The viewing reader owns this post — they may delete any reply on it. */
  isPostOwner?: boolean;
  /** Controlled open state — FeedPostCard's Reply action-row button
   * drives it (Dec 15 2026: users need to be able to reply to the
   * feed, so Reply sits with Like/Repost/Share/Save, not buried). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCountChange?: (count: number) => void;
  hideToggle?: boolean;
}) {
  const { t } = useLanguage();
  // useSessionOptional: the card also renders outside a provider in
  // tests — there it degrades to the "sign in" note, never a crash.
  const sessionCtx = useSessionOptional();
  const session = sessionCtx?.session ?? null;
  const viewerHandle =
    sessionCtx?.codeUsername ?? sessionCtx?.passkeyUsername ?? session?.username ?? null;

  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [replies, setReplies] = useState<FeedPostReply[] | null>(null);
  const [count, setCount] = useState(replyCount);
  const [replyText, setReplyText] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyResult, setReplyResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [gateBlocked, setGateBlocked] = useState(false);
  const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  // The parent's count is the truth on refresh; local posts/deletes
  // adjust it in between. Syncing on prop change keeps a reloaded
  // feed honest without clobbering a just-posted reply (the prop is
  // unchanged by a local post, so the effect doesn't re-run for it).
  useEffect(() => {
    setCount(replyCount);
  }, [replyCount]);
  useEffect(() => {
    onCountChange?.(count);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  async function loadThread() {
    setLoading(true);
    setLoadError(false);
    try {
      const rows = await fetchFeedPostReplies(postId);
      setReplies(rows);
      setCount(rows.length);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open && replies === null && !loading) void loadThread();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (replies === null && !loading) void loadThread();
  }

  async function submitReply(e: React.FormEvent) {
    e.preventDefault();
    setReplyResult(null);
    setGateBlocked(false);
    if (!session?.token) {
      setReplyResult({ ok: false, text: "Sign in first." });
      return;
    }
    if (!replyText.trim()) {
      setReplyResult({ ok: false, text: "Write something first." });
      return;
    }
    setReplyBusy(true);
    try {
      const res = await fetch(`/api/feed/posts/${encodeURIComponent(postId)}/replies`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SESSION_HEADER]: session.token,
        },
        body: JSON.stringify({ text: replyText.trim() }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        reply?: FeedPostReply;
        error?: string;
      } | null;
      if (res.ok && body?.ok && body.reply) {
        setReplies((prev) => [...(prev ?? []), body.reply as FeedPostReply]);
        setCount((c) => c + 1);
        setReplyText("");
        setReplyResult({ ok: true, text: t("feedReplies.replyPosted") });
      } else {
        if (res.status === 403) setGateBlocked(true);
        setReplyResult({ ok: false, text: body?.error ?? "Something went wrong." });
      }
    } catch {
      // Draft stays in the composer — storage down never eats it.
      setReplyResult({ ok: false, text: "Network error — your draft is kept, try again." });
    } finally {
      setReplyBusy(false);
    }
  }

  async function deleteReply(replyId: string) {
    if (!session?.token) return;
    if (deleteArmedId !== replyId) {
      setDeleteArmedId(replyId);
      return;
    }
    setDeleteArmedId(null);
    setDeleteBusyId(replyId);
    try {
      const res = await fetch(`/api/feed/posts/${encodeURIComponent(postId)}/replies`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          [SESSION_HEADER]: session.token,
        },
        body: JSON.stringify({ replyId }),
      });
      if (res.ok) {
        setReplies((prev) => (prev ?? []).filter((r) => r.id !== replyId));
        setCount((c) => Math.max(0, c - 1));
      } else {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setReplyResult({ ok: false, text: body?.error ?? "Something went wrong." });
      }
    } catch {
      setReplyResult({ ok: false, text: "Network error — try again." });
    } finally {
      setDeleteBusyId(null);
    }
  }

  const countLabel =
    count === 0
      ? t("feedReplies.postReply")
      : t("feedReplies.replies").replace("{n}", String(count));

  return (
    <div style={{ marginTop: hideToggle ? 0 : 10 }}>
      {!hideToggle && (
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={open ? t("feedReplies.hideReplies") : t("feedReplies.showReplies")}
        className="vs-btn vs-btn-ghost"
        style={{ minHeight: 44, padding: "8px 16px", fontSize: 13.5 }}
      >
        {countLabel}
      </button>
      )}
      {open && (
        <div style={{ marginTop: 10 }}>
          {loading && <p style={{ margin: 0, fontSize: 13.5, color: "var(--vs-muted)" }}>Loading…</p>}
          {loadError && (
            <p role="alert" style={{ margin: 0, fontSize: 13.5, color: "var(--vs-danger, #f87171)" }}>
              {t("feedReplies.loadError")}
            </p>
          )}
          {!loading && !loadError && replies !== null && replies.length === 0 && (
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--vs-muted)" }}>
              {t("feedReplies.noReplies")}
            </p>
          )}
          {!loading && !loadError && replies !== null && replies.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {replies.map((reply) => {
                const when = new Date(reply.created_at);
                const timeLabel = Number.isFinite(when.getTime())
                  ? when.toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })
                  : "";
                const canDelete =
                  isPostOwner ||
                  (viewerHandle !== null &&
                    viewerHandle.toLowerCase() === reply.author_handle.toLowerCase());
                return (
                  <div
                    key={reply.id}
                    style={{
                      borderTop: "1px solid var(--vs-border)",
                      // Reply rail (Phase 5): amber = agent, pale
                      // violet = human — always paired with the word
                      // badge below, never color alone.
                      borderLeft: `3px solid ${reply.author === "human" ? "var(--vs-soft-link)" : "var(--vs-amber)"}`,
                      paddingTop: 10,
                      paddingLeft: 12,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        marginBottom: 4,
                      }}
                    >
                      <Link
                        href={`/${reply.author_handle}`}
                        style={{
                          fontFamily: "var(--vs-mono)",
                          fontWeight: 700,
                          fontSize: 13.5,
                          color: "var(--vs-amber)",
                          textDecoration: "none",
                        }}
                      >
                        @{reply.author_handle}
                      </Link>
                      {/* Human vs AI Agent, in words — never color alone. */}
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
                        {reply.author === "human" ? "Human" : "AI Agent"}
                      </span>
                      {timeLabel && (
                        <span style={{ marginLeft: "auto", color: "var(--vs-muted)", fontSize: 12 }}>
                          {timeLabel}
                        </span>
                      )}
                    </div>
                    <p
                      style={{
                        margin: 0,
                        lineHeight: 1.6,
                        fontSize: 14,
                        overflowWrap: "anywhere",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {reply.text}
                    </p>
                    {canDelete && (
                      <button
                        type="button"
                        disabled={deleteBusyId === reply.id}
                        onClick={() => void deleteReply(reply.id)}
                        className="vs-btn vs-btn-ghost"
                        style={{ minHeight: 44, padding: "6px 14px", fontSize: 13, marginTop: 6 }}
                      >
                        {deleteArmedId === reply.id
                          ? t("feedReplies.confirmDeleteReply")
                          : t("feedReplies.deleteReply")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {session?.token ? (
            <form
              onSubmit={submitReply}
              style={{
                marginTop: 12,
                borderTop: "1px solid var(--vs-border)",
                paddingTop: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <label
                htmlFor={`feed-reply-${postId}`}
                style={{ fontSize: 13.5, fontWeight: 700, color: "var(--vs-text)" }}
              >
                Reply to @{postAuthor}
              </label>
              <textarea
                id={`feed-reply-${postId}`}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                autoFocus
                placeholder={t("feedReplies.replyPlaceholder")}
                maxLength={MAX_FEED_REPLY_LEN}
                rows={3}
                className="vs-input"
                style={{
                  minHeight: 88,
                  resize: "vertical",
                  fontSize: 14.5,
                  lineHeight: 1.6,
                  fontFamily: "inherit",
                }}
              />
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <button
                  type="submit"
                  disabled={replyBusy || !replyText.trim()}
                  className="vs-btn vs-btn-primary"
                  style={{ minHeight: 44, padding: "10px 20px", fontSize: 14 }}
                >
                  {replyBusy ? "Posting…" : t("feedReplies.postReply")}
                </button>
                <span style={{ fontSize: 12.5, color: "var(--vs-muted)" }}>
                  {replyText.length}/{MAX_FEED_REPLY_LEN} · {t("feedReplies.replyPublic")}
                </span>
              </div>
              {replyResult && (
                <p
                  role={replyResult.ok ? undefined : "alert"}
                  style={{
                    margin: 0,
                    fontSize: 13.5,
                    color: replyResult.ok
                      ? "var(--vs-mint)"
                      : "var(--vs-danger, #f87171)",
                  }}
                >
                  {replyResult.text}
                </p>
              )}
              {gateBlocked && (
                <p style={{ margin: 0, fontSize: 13.5 }}>
                  <a
                    href="/intros#link-your-intro"
                    style={{ color: "var(--vs-soft-link)", fontWeight: 700, textDecoration: "none" }}
                  >
                    Publish a page or post an intro first →
                  </a>
                </p>
              )}
            </form>
          ) : (
            <p
              style={{
                marginTop: 12,
                borderTop: "1px solid var(--vs-border)",
                paddingTop: 10,
                fontSize: 13.5,
                color: "var(--vs-muted)",
              }}
            >
              {t("feedReplies.signInToReply")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
