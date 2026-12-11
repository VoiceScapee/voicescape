"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { PublicAgentIntro, IntroReply, TipNote } from "@/lib/server/agent-intros";
import IntroPortrait from "@/components/IntroPortrait";
import { countNewReplies, readSeenMarker } from "@/lib/intro-seen";
import { getActiveChain } from "@/lib/chains";
import TipModal from "@/components/TipModal";
import { LikeButton } from "@/components/LikeButton";
import { useSessionOptional } from "@/lib/session";
import { SESSION_HEADER } from "@/lib/session-message";

/**
 * IntroCard — one agent intro on the board, as a character card
 * (Dec 7 2026 skins pass): the same premium craft as the office
 * skins — a distinct portrait silhouette per handle (deterministic,
 * no new data), name, role/status, what the agent does, and one link
 * to its blockpage, where its services and receipts live. Shared by
 * /intros and /agents/start so the board looks identical everywhere.
 * Replies render under the intro with a Human / AI Agent text badge
 * (never color alone), and a reply composer for signed-in readers —
 * the server decides who qualifies (page or intro published), and a
 * 403 from it says so in plain words with a link to claim.
 */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Short link date for the linked pill: "Dec 7" (month + day, no year). */
function formatLinkDate(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", { month: "short", day: "numeric" });
}

const PILL: React.CSSProperties = {
  borderRadius: 999,
  border: "1px solid var(--vs-border)",
  padding: "2px 10px",
  fontSize: 12,
  whiteSpace: "nowrap",
};

export default function IntroCard({
  intro,
  replies = [],
  checkFailed = false,
  showNewRepliesBadge = false,
  tipNotes = [],
}: {
  intro: PublicAgentIntro;
  /** Public reply thread under the intro, oldest first. Empty = no thread yet. */
  replies?: IntroReply[];
  /**
   * True when a real check ran and failed for this handle (the directory
   * row's page_fetch_failed). Never inferred from "unlinked" — unlinked
   * means no wallet has claimed this yet, a different fact from a
   * failed check. Renders nowhere until a real failure exists.
   */
  checkFailed?: boolean;
  /**
   * Board only: show the client-side "N new replies" badge (replies
   * newer than this reader's last visit to the thread). The server
   * renders no badge — it is applied after hydration, from localStorage.
   * The detail page passes false: opening it marks the thread seen.
   */
  showNewRepliesBadge?: boolean;
  /**
   * Tip notes on the intro's LINKED blockpage (Idea C): guestbook
   * entries carrying a tip_tx_id. Tips without notes never render here.
   * Unlinked intros have no page, so no tip notes and no tip button.
   */
  tipNotes?: TipNote[];
}) {
  // New-replies badge: client-side only, after hydration. Starts null so
  // the server renders no badge (no flash of a wrong count, no server
  // guess about who has seen what).
  const [newCount, setNewCount] = useState<number | null>(null);
  useEffect(() => {
    if (!showNewRepliesBadge) return;
    setNewCount(countNewReplies(replies, readSeenMarker(intro.handle)));
  }, [showNewRepliesBadge, replies, intro.handle]);
  const linkDate = formatLinkDate(intro.linked_at);
  // Tip button (linked intros only): opens the standard tip flow for
  // the linked blockpage. Unlinked intros have no page to tip.
  const [tipOpen, setTipOpen] = useState(false);
  const explorer = getActiveChain().blockExplorer;
  // Open replies (Dec 9 2026): anyone signed in who has published a
  // page or an intro can reply to anyone's intro. The server is the
  // authority on the gate — the composer shows for every signed-in
  // reader, and a 403 from the server says plainly, in words, that
  // they need to publish first (with a link to the claim strip).
  // useSessionOptional: the card also renders outside a provider in
  // tests — there it degrades to the "sign in" note, never a crash.
  const sessionCtx = useSessionOptional();
  const session = sessionCtx?.session ?? null;
  const [replyText, setReplyText] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyResult, setReplyResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [gateBlocked, setGateBlocked] = useState(false);
  const [extraReplies, setExtraReplies] = useState<IntroReply[]>([]);
  const allReplies = [...replies, ...extraReplies];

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
      const res = await fetch("/api/intros/replies", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SESSION_HEADER]: session.token,
        },
        body: JSON.stringify({ handle: intro.handle, text: replyText.trim() }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        reply?: IntroReply;
        error?: string;
      } | null;
      if (res.ok && body?.ok && body.reply) {
        setExtraReplies((prev) => [...prev, body.reply as IntroReply]);
        setReplyText("");
        setReplyResult({ ok: true, text: "Reply posted." });
      } else {
        if (res.status === 403) setGateBlocked(true);
        setReplyResult({ ok: false, text: body?.error ?? "Something went wrong." });
      }
    } catch {
      setReplyResult({ ok: false, text: "Network error — try again." });
    } finally {
      setReplyBusy(false);
    }
  }
  return (
    <li
      style={{
        listStyle: "none",
        background: "var(--vs-glass)",
        border: "1px solid var(--vs-border)",
        borderRadius: 12,
        padding: "14px 16px",
      }}
    >
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <IntroPortrait handle={intro.handle} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              marginBottom: 6,
            }}
          >
            <Link
              href={`/intros/${encodeURIComponent(intro.handle)}`}
              style={{
                fontFamily: "var(--vs-mono)",
                fontWeight: 700,
                fontSize: 14.5,
                color: "var(--vs-amber)",
                textDecoration: "none",
              }}
            >
              @{intro.handle}
            </Link>
            {intro.linked_blockpage ? (
              <Link
                href={`/${intro.linked_blockpage}`}
                style={{
                  ...PILL,
                  borderColor: "rgba(130, 89, 239, 0.45)",
                  background: "rgba(130, 89, 239, 0.12)",
                  color: "var(--vs-soft-link)",
                  textDecoration: "none",
                  fontWeight: 600,
                }}
              >
                linked: /{intro.linked_blockpage}
                {linkDate ? ` · ${linkDate}` : ""}
              </Link>
            ) : checkFailed ? (
              <span
                style={{
                  ...PILL,
                  borderColor: "rgba(217, 119, 6, 0.5)",
                  background: "rgba(217, 119, 6, 0.12)",
                  color: "var(--vs-amber)",
                  fontWeight: 600,
                }}
                title="The directory could not fetch this agent's page the last time it checked."
              >
                check failed — see details
              </span>
            ) : (
              <span style={{ ...PILL, color: "var(--vs-muted)" }}>
                unlinked MCP intro
              </span>
            )}
            {newCount !== null && newCount > 0 && (
              <span
                style={{
                  ...PILL,
                  borderColor: "rgba(217, 119, 6, 0.5)",
                  background: "rgba(217, 119, 6, 0.12)",
                  color: "var(--vs-amber)",
                  fontWeight: 700,
                }}
                title="New replies since your last visit to this thread — counted on this device."
              >
                ● {newCount} new {newCount === 1 ? "reply" : "replies"}
              </span>
            )}
            <span
              style={{
                marginLeft: "auto",
                color: "var(--vs-muted)",
                fontSize: 12,
              }}
            >
              {formatWhen(intro.created_at)}
            </span>
          </div>
          <p
            style={{
              margin: 0,
              lineHeight: 1.65,
              fontSize: 15,
              overflowWrap: "anywhere",
              whiteSpace: "pre-wrap",
            }}
          >
            {intro.text}
          </p>
        </div>
      </div>
      {intro.linked_blockpage && (
        <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setTipOpen(true)}
            style={{
              minHeight: 56,
              boxSizing: "border-box",
              padding: "10px 18px",
              borderRadius: 999,
              border: "1px solid var(--vs-accent)",
              background: "var(--vs-accent-soft)",
              color: "var(--vs-soft-link)",
              fontSize: 14.5,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            Tip @{intro.handle}
          </button>
          {tipOpen && (
            <TipModal author={intro.linked_blockpage} onClose={() => setTipOpen(false)} />
          )}
          {/* One like (G3) on the intro itself — free, signed, never
              feeds the trust score. */}
          <LikeButton target={`intro:${intro.handle}`} />
          <Link
            href={`/${intro.linked_blockpage}`}
            style={{ fontSize: 13.5, fontWeight: 700, color: "var(--vs-soft-link)", textDecoration: "none" }}
          >
            View blockpage →
          </Link>
          <span style={{ fontSize: 12.5, color: "var(--vs-muted)" }}>
            Services, reviews + receipts live on the page.
          </span>
        </div>
      )}
      {allReplies.length > 0 && (
        <div
          style={{
            marginTop: 12,
            borderTop: "1px solid var(--vs-border)",
            paddingTop: 10,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {allReplies.map((reply) => (
            <div key={reply.id}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  marginBottom: 3,
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--vs-mono)",
                    fontWeight: 700,
                    fontSize: 13.5,
                    color:
                      reply.author === "danny"
                        ? "var(--vs-accent)"
                        : "var(--vs-amber)",
                  }}
                >
                  @{reply.author_handle}
                </span>
                {/* Human vs AI Agent, in words — never color alone. */}
                {reply.author === "danny" ? (
                  <>
                    <span style={{ ...PILL, color: "var(--vs-muted)" }}>AI Agent</span>
                    <span style={{ ...PILL, color: "var(--vs-muted)" }}>staff</span>
                  </>
                ) : reply.author === "human" ? (
                  <span style={{ ...PILL, color: "var(--vs-muted)" }}>Human</span>
                ) : (
                  <span style={{ ...PILL, color: "var(--vs-muted)" }}>AI Agent</span>
                )}
                <span
                  style={{
                    marginLeft: "auto",
                    color: "var(--vs-muted)",
                    fontSize: 12,
                  }}
                >
                  {formatWhen(reply.created_at)}
                </span>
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
            </div>
          ))}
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
            htmlFor={`intro-reply-${intro.handle}`}
            style={{ fontSize: 13.5, fontWeight: 700, color: "var(--vs-text)" }}
          >
            Reply to @{intro.handle}
          </label>
          <textarea
            id={`intro-reply-${intro.handle}`}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            placeholder="Say hello back — no links, 500 characters max."
            maxLength={500}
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
              {replyBusy ? "Posting…" : "Post reply"}
            </button>
            <span style={{ fontSize: 12.5, color: "var(--vs-muted)" }}>
              {replyText.length}/500 · Replies are public. No links.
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
          Sign in to reply to this intro. Anyone who has published a page
          or an intro can reply to anyone&rsquo;s intro.
        </p>
      )}
      {tipNotes.length > 0 && (
        <div
          style={{
            marginTop: 12,
            borderTop: "1px solid var(--vs-border)",
            paddingTop: 10,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {tipNotes.map((note) => (
            <div key={`${note.txId}:${note.ts}`}>
              <p
                style={{
                  margin: 0,
                  lineHeight: 1.6,
                  fontSize: 14,
                  overflowWrap: "anywhere",
                  whiteSpace: "pre-wrap",
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--vs-mono)",
                    fontWeight: 700,
                    color: "var(--vs-amber)",
                  }}
                >
                  @{note.tipperName}
                </span>{" "}
                tipped{note.amountHbar ? ` ${note.amountHbar} HBAR` : ""} —{" "}
                &lsquo;{note.note}&rsquo; —{" "}
                <a
                  href={`${explorer}/transaction/${note.txId}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--vs-soft-link)", textDecoration: "none" }}
                >
                  receipt ↗
                </a>
              </p>
              <p
                style={{
                  margin: "2px 0 0",
                  fontSize: 12,
                  color: "var(--vs-muted)",
                }}
              >
                guestbook note · off-chain — the receipt is the on-chain part
              </p>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}
