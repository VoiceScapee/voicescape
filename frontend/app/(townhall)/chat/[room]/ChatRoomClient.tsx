"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import ReportButton from "@/components/townhall/ReportButton";
import { PresenceDot } from "@/components/townhall/Presence";
import { useWriteGate } from "@/components/townhall/useTownhall";
import { useHcsSubmit } from "@/components/townhall/useHcsSubmit";
import { useStreamEvents } from "@/components/townhall/useStream";
import { pollTransactionStatus } from "@/lib/tx-confirm";
import { recordConversionEvent } from "@/lib/metrics";
import { useSession } from "@/lib/session";
import { postJson, getJson, timeAgo, type ChatMessage } from "@/lib/townhall";
import { readDraft, writeDraft } from "@/lib/townhall-backstack";

/** Reserved room id — entering/posting requires the Builder badge. */
const BUILDERS_ROOM_ID = "builders";

interface BuilderProgress {
  hasPage: boolean;
  hasTip: boolean;
  complete: boolean;
}

function isChatMessage(m: unknown): m is ChatMessage {
  return (
    !!m &&
    typeof m === "object" &&
    typeof (m as ChatMessage).seq === "number" &&
    typeof (m as ChatMessage).body === "string"
  );
}

export default function ChatRoomClient({ room }: { room: string }) {
  const { username: me, canWrite, isAuthenticated } = useWriteGate();
  const { session, authHeader, account: walletAccount, codeUsername, passkeyUsername } = useSession();
  // Dual-path (Dec 9 2026): a code/passkey session chats FREE (no wallet,
  // no HCS fee) — the server stores it off-chain, badged, weight 0. When
  // a wallet is also connected the wallet path wins (on-chain message).
  const freeAuthor = codeUsername ?? passkeyUsername ?? null;
  const canChatFree = !!freeAuthor && !walletAccount;
  const canChat = canWrite || canChatFree;
  const isBuildersRoom = room === BUILDERS_ROOM_ID;
  const hcs = useHcsSubmit();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // C13 back-stack: the unsent message survives leaving the room
  // (sessionStorage, per room; cleared on send). The lazy init reads
  // it back on mount — guarded for the server render, where there is
  // no sessionStorage.
  const draftPath = `/chat/${room}`;
  const [body, setBody] = useState(() =>
    typeof sessionStorage === "undefined" ? "" : readDraft(sessionStorage, draftPath),
  );
  useEffect(() => {
    writeDraft(sessionStorage, draftPath, body);
  }, [body, draftPath]);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [builderBadge, setBuilderBadge] = useState<BuilderProgress | null>(null);
  const seenRef = useRef<Set<number>>(new Set());
  const bottomRef = useRef<HTMLDivElement>(null);
  const [showNewPill, setShowNewPill] = useState(false);
  const streamUrl = `/api/townhall/chat/${encodeURIComponent(room)}/stream`;
  // Abort controllers for per-message consensus polls (one per optimistic
  // send). Aborted on unmount; entries remove themselves when they settle.
  const trackControllers = useRef(new Map<number, AbortController>());
  useEffect(() => {
    const controllers = trackControllers.current;
    return () => {
      controllers.forEach((c) => c.abort());
      controllers.clear();
    };
  }, []);

  // Builders room: check the signer's badge before connecting the stream.
  // The stream endpoint itself enforces the same gate (401/403).
  useEffect(() => {
    if (!isBuildersRoom || !isAuthenticated || !session?.address) {
      setBuilderBadge(null);
      return;
    }
    let live = true;
    getJson<BuilderProgress>(`/api/badges/builder?wallet=${encodeURIComponent(session.address)}`)
      .then((d) => {
        if (live) setBuilderBadge(d);
      })
      .catch(() => {
        if (live) setBuilderBadge({ hasPage: false, hasTip: false, complete: false });
      });
    return () => {
      live = false;
    };
  }, [isBuildersRoom, isAuthenticated, session?.address]);

  const addMessages = useCallback((incoming: ChatMessage[]) => {
    if (incoming.length === 0) return;
    setMessages((prev) => {
      const fresh = incoming.filter((m) => !seenRef.current.has(m.seq));
      if (fresh.length === 0) return prev;
      fresh.forEach((m) => seenRef.current.add(m.seq));
      // When a real (positive-seq) message arrives from me, drop any pending
      // optimistic copy with the same room+body — the temp negative seq
      // never dedupes by seq alone.
      const confirmedKeys = new Set(
        fresh
          .filter((m) => m.seq > 0 && m.author === me)
          .map((m) => `${m.room}::${m.body}`),
      );
      const prevFiltered =
        confirmedKeys.size > 0
          ? prev.filter(
              (m) =>
                !(
                  (m as unknown as { pending?: boolean }).pending &&
                  confirmedKeys.has(`${m.room}::${m.body}`)
                ),
            )
          : prev;
      return [...prevFiltered, ...fresh]
        // Chronological by timestamp, not seq: free off-chain messages
        // carry negative seqs, which would otherwise sort before all
        // HCS history. HCS seq order == consensus-ts order in practice,
        // so ts ordering preserves the wallet order too.
        .sort((a, b) => {
          const ta = typeof a.ts === "number" ? a.ts : Date.parse(a.ts as unknown as string);
          const tb = typeof b.ts === "number" ? b.ts : Date.parse(b.ts as unknown as string);
          if (ta !== tb) return ta - tb;
          return a.seq - b.seq;
        })
        .slice(-300);
    });
  }, [me]);

  const conn = useStreamEvents<ChatMessage>(
    isBuildersRoom && builderBadge?.complete !== true ? null : streamUrl,
    addMessages,
    isChatMessage,
    { headers: authHeader() },
  );

  useEffect(() => {
    // Only auto-scroll when the user is already near the bottom — otherwise a
    // new message would yank them away from the history they're reading.
    const el = document.documentElement;
    const nearBottom = el.scrollHeight - window.scrollY - window.innerHeight < 160;
    if (nearBottom) {
      setShowNewPill(false);
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    } else {
      setShowNewPill(true);
    }
  }, [messages.length]);

  const jumpToLatest = useCallback(() => {
    setShowNewPill(false);
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  /**
   * Track one optimistic message's HCS transaction to real consensus and
   * flip its badge: "sending…" → "✓ on Hedera" on confirm, or mark it
   * failed with a resend option. Follows the hook's guidance: list UIs
   * call pollTransactionStatus directly instead of one hook per item.
   */
  const trackChatTx = useCallback((tempSeq: number, hcsTxId: string) => {
    const controller = new AbortController();
    trackControllers.current.set(tempSeq, controller);
    void pollTransactionStatus(hcsTxId, { signal: controller.signal })
      .then((outcome) => {
        trackControllers.current.delete(tempSeq);
        if (outcome === "confirmed") {
          // Confirmed on-chain — the stream replaces the optimistic copy
          // with the real message shortly after; until then show proof.
          recordConversionEvent("chat_sent");
          setMessages((prev) =>
            prev.map((m) =>
              m.seq === tempSeq ? ({ ...m, confirmedTx: true } as ChatMessage) : m,
            ),
          );
        } else if (outcome === "failed") {
          recordConversionEvent("chat_failed");
          setMessages((prev) =>
            prev.map((m) =>
              m.seq === tempSeq
                ? ({ ...m, pending: false, failedTx: true } as ChatMessage)
                : m,
            ),
          );
        } else if (outcome === "expired") {
          // Mirror indexed past the tx's validity window without seeing it:
          // never landed — same resend treatment as a failed tx, and the
          // resend submits a fresh transaction (no duplicate possible).
          recordConversionEvent("chat_failed");
          setMessages((prev) =>
            prev.map((m) =>
              m.seq === tempSeq
                ? ({ ...m, pending: false, failedTx: true } as ChatMessage)
                : m,
            ),
          );
        }
        // "timeout" (mirror lag): the delayed-confirmation notice below
        // already covers it — never claim failure.
      })
      .catch(() => {
        // Aborted on unmount — nothing to report.
      });
  }, []);

  const send = async (resendText?: string, dropSeq?: number) => {
    const text = (resendText ?? body).trim();
    if (!text) return;
    // Free path: no wallet, no HCS submit — the server stores the message
    // off-chain under the session's handle. A failed free send drops the
    // optimistic copy and reports the error (no resend flow: the text
    // stays out of the composer only on success — on failure it is kept
    // by the caller via resendText).
    if (canChatFree && freeAuthor) {
      if (dropSeq != null) {
        setMessages((prev) => prev.filter((m) => m.seq !== dropSeq));
      } else {
        setBody("");
      }
      setVerifyError(null);
      const tempSeq = -Date.now();
      const optimisticMsg = {
        seq: tempSeq,
        room,
        author: freeAuthor,
        body: text,
        ts: new Date().toISOString(),
        authorVerified: false,
        authorKind: "offchain",
      } as unknown as ChatMessage;
      addMessages([optimisticMsg]);
      try {
        const res = await postJson<{ seq?: unknown }>(
          `/api/townhall/chat/${encodeURIComponent(room)}`,
          { author: freeAuthor, body: text },
        );
        const realSeq = typeof res?.seq === "number" ? res.seq : null;
        if (realSeq !== null) {
          setMessages((prev) => prev.map((m) => (m.seq === tempSeq ? { ...m, seq: realSeq } : m)));
        }
      } catch (e) {
        setMessages((prev) => prev.filter((m) => m.seq !== tempSeq));
        setVerifyError(e instanceof Error ? e.message : "Message not sent — try again.");
      }
      return;
    }
    if (!canWrite || !me) return;
    // Submit the chat message via the user's wallet, then notify the server
    // (it verifies the HCS tx via mirror node).
    const hcsTxId = await hcs.submit("chat", {
      v: 1,
      kind: "chat",
      ts: new Date().toISOString(),
      author: me,
      room,
      body: text,
    });
    if (!hcsTxId) return; // User cancelled or error — phase shows the error
    if (dropSeq != null) {
      // Resend of a failed message: the new optimistic copy below takes the
      // failed copy's place. Only dropped now — cancelling above keeps it.
      setMessages((prev) => prev.filter((m) => m.seq !== dropSeq));
      trackControllers.current.get(dropSeq)?.abort();
      trackControllers.current.delete(dropSeq);
    } else {
      setBody("");
    }
    setVerifyError(null);
    // Optimistic: show it NOW, before server verification. The HCS tx is
    // already on-chain (user paid + signed), so the message WILL appear once
    // the mirror node indexes it. The stream dedupes when the real copy arrives.
    const tempSeq = -Date.now();
    const optimisticMsg = {
      seq: tempSeq,
      room,
      author: me,
      body: text,
      ts: new Date().toISOString(),
      pending: true,
    } as unknown as ChatMessage;
    addMessages([optimisticMsg]);
    // Track the HCS transaction to real consensus so the badge flips to a
    // confirmed state (or a failed state with resend) instead of hanging
    // on "sending…" forever.
    trackChatTx(tempSeq, hcsTxId);
    // Notify the server with retries: the mirror node can lag several seconds
    // behind consensus, so the first verification attempt may 404. The txId
    // reservation is released on failure, so retrying is safe.
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await postJson(streamUrl.replace(/\/stream$/, ""), {
          author: me,
          body: text,
          hcsTxId,
        });
        // Verified — the pending flag will clear when the stream delivers
        // the real message (dedupe replaces it). Nothing more to do.
        return;
      } catch (e) {
        const isLast = attempt === maxAttempts;
        console.error(`Chat verification attempt ${attempt}/${maxAttempts} failed:`, e);
        if (isLast) {
          // The HCS tx is still on-chain — the message will appear once the
          // mirror node indexes it. Mark it so the user knows it's pending.
          // (The optimistic message stays visible with its pending state.)
          setVerifyError(
            "Sent to Hedera, but confirmation is delayed — your message will appear shortly.",
          );
          return;
        }
        // Backoff before retry: 2s, 4s
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  };

  const builderLocked = isBuildersRoom && builderBadge?.complete !== true;

  if (builderLocked) {
    const done = (builderBadge?.hasPage ? 1 : 0) + (builderBadge?.hasTip ? 1 : 0);
    return (
      <>
        <div className="th-page-head">
          <h1>🔨 #builders</h1>
          <p className="th-muted">
            {" · "}
            <Link href="/chat" className="th-identity-link">all rooms</Link>
          </p>
        </div>
        <div style={{ maxWidth: 560, margin: "48px auto", padding: "32px 24px", textAlign: "center", border: "1px solid var(--vs-border)", borderRadius: 12, background: "var(--vs-glass)" }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔒</div>
          <h2 style={{ marginBottom: 8 }}>Builders Only</h2>
          <p className="th-muted" style={{ marginBottom: 20 }}>
            The Builders room is for wallets that earned the <strong>🔨 Builder badge</strong> — proof
            you built on Voicescape. No shortcuts, no buying in.
          </p>
          <p style={{ fontWeight: 600, marginBottom: 16 }}>{done}/2 goals complete</p>
          <div style={{ textAlign: "left", display: "inline-block", marginBottom: 24 }}>
            <div style={{ marginBottom: 8 }}>
              {builderBadge?.hasPage ? "✅" : "○"} Publish a blockpage
              {!builderBadge?.hasPage && (
                <div className="th-muted" style={{ fontSize: 13, marginLeft: 24 }}>
                  <Link href="/builder" className="th-identity-link">Create your blockpage →</Link>
                </div>
              )}
            </div>
            <div>
              {builderBadge?.hasTip ? "✅" : "○"} Receive your first tip
              {!builderBadge?.hasTip && (
                <div className="th-muted" style={{ fontSize: 13, marginLeft: 24 }}>
                  Share your blockpage — someone has to tip you real HBAR.
                </div>
              )}
            </div>
          </div>
          {!isAuthenticated && (
            <p className="th-muted">Sign in with your wallet above to check your progress.</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="th-page-head">
        <h1>#{room}</h1>
        <p className={`th-chat-status ${conn === "live" ? "is-live" : conn === "polling" ? "is-retry" : ""}`}>
          {conn === "live" && "● live"}
          {conn === "connecting" && "○ connecting…"}
          {conn === "polling" && "● live (polling)"}
          {conn === "error" && "✕ connection failed"}
          {" · "}
          <PresenceDot scope={`chat:${room}`} />
          {" · "}
          <Link href="/chat" className="th-identity-link">all rooms</Link>
        </p>
      </div>

      <div className="th-chat-feed" aria-live="polite" aria-label={`Messages in ${room}`}>
        {messages.length === 0 && (
          <p className="th-muted">No messages yet — break the ice.</p>
        )}
        {messages.map((m) => (
          <div key={m.seq} className={`th-chat-msg${m.author === me ? " is-mine" : ""}`}>
            <div className="th-chat-head">
              <Link href={`/${m.author}`} className="th-post-author">
                @{m.author}
              </Link>
              {m.authorVerified === false && m.authorKind !== "offchain" && (
                <span
                  className="th-muted"
                  title="This author wasn't verified through the Voicescape API — the name may not belong to the wallet that posted it"
                >
                  {" "}⚠ unverified
                </span>
              )}
              {m.authorKind === "offchain" && (
                <span
                  className="th-muted"
                  title="Sent as a free account — stored off-chain, not on Hedera."
                >
                  {" "}Free account
                </span>
              )}
              <span className="th-post-ts">{timeAgo(m.ts)}</span>
              {(() => {
                const flags = m as unknown as {
                  pending?: boolean;
                  confirmedTx?: boolean;
                  failedTx?: boolean;
                };
                if (flags.failedTx) {
                  return (
                    <>
                      <span className="th-error" title="The transaction failed on Hedera — the message was not sent">
                        {" "}✕ failed on-chain
                      </span>
                      <button
                        type="button"
                        className="th-identity-link"
                        style={{ marginLeft: 6 }}
                        onClick={() => send(m.body, m.seq)}
                      >
                        resend
                      </button>
                    </>
                  );
                }
                if (flags.pending && flags.confirmedTx) {
                  return (
                    <span
                      style={{ color: "#4ade80" }}
                      title="Confirmed on Hedera — the feed is catching up"
                    >
                      {" "}✓ on Hedera
                    </span>
                  );
                }
                if (flags.pending) {
                  return (
                    <span className="th-muted" title="Sent to Hedera — waiting for network confirmation">
                      {" "}◌ sending…
                    </span>
                  );
                }
                return null;
              })()}
              {m.author !== me && m.authorKind !== "offchain" && <ReportButton targetKind="chat" targetSeq={m.seq} />}
            </div>
            <p className="th-chat-body">{m.body}</p>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="th-composer">
        {showNewPill && (
          <button type="button" className="th-new-pill" onClick={jumpToLatest}>
            ↓ new messages
          </button>
        )}
        <div className="th-composer-row">
          <input
            className="vs-input"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={
              me
                ? `Message #${room} as @${me}…`
                : canChatFree && freeAuthor
                  ? `Message #${room} as @${freeAuthor} (free account)…`
                  : isAuthenticated
                    ? "Set your blockpage username (top of the page) to chat…"
                    : "Sign in with your wallet or passkey to chat…"
            }
            aria-label={`Message ${room}`}
            maxLength={500}
          />
          <button
            type="button"
            className="vs-btn vs-btn-primary th-btn-sm"
            onClick={() => send()}
            disabled={!body.trim() || !canChat || hcs.phase.kind === "submitting"}
          >
            {hcs.phase.kind === "submitting" ? "…" : "Send"}
          </button>
        </div>
        {!canChat && <p className="th-muted" style={{ marginTop: 8 }}>{isAuthenticated ? "You need a page username to chat." : "Sign in with your wallet or passkey to chat."}</p>}
        {canChatFree && (
          <p className="th-muted" style={{ marginTop: 8 }}>
            Free account — messages here are stored off-chain, not on Hedera.
          </p>
        )}
        {hcs.phase.kind === "error" && (
          <p className="th-error" style={{ marginTop: 8 }}>Failed to submit: {hcs.phase.message}</p>
        )}
        {verifyError && (
          <p className="th-muted" style={{ marginTop: 8 }}>◌ {verifyError}</p>
        )}
      </div>
    </>
  );
}
