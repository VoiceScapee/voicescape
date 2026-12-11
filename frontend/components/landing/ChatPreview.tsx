"use client";

/**
 * Live lobby preview for the landing page ("Happening in the lobby").
 *
 * Same read-only feed as the town-hall preview: the last few public lobby
 * messages from /api/townhall/chat/lobby, auto-refreshing. Renders as the
 * mock's simple message list — no card chrome, no title, no CTA.
 * Dev/test posts are filtered out (lobbyTestFilter) so the homepage never
 * showcases test spam as community activity.
 * Nothing to show (or chat unreachable) → renders nothing.
 */
import { useEffect, useState } from "react";
import { T } from "@/components/T";
import { isLobbyTestMessage } from "./lobbyTestFilter";
import { startVisiblePoll } from "@/lib/visible-poll";

interface ChatMsg {
  seq: number;
  author: string;
  body: string;
  ts: number;
}

function shortAuthor(a: string): string {
  if (!a) return "?";
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function ChatPreview() {
  const [msgs, setMsgs] = useState<ChatMsg[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/townhall/chat/lobby", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setFailed(true);
          return;
        }
        const json = (await res.json()) as { messages?: ChatMsg[] };
        if (alive && Array.isArray(json.messages)) {
          // Skip dev/test posts — the landing showcase must never present
          // test spam as community activity (see lobbyTestFilter).
          setMsgs(json.messages.filter((m: ChatMsg) => !isLobbyTestMessage(m.body)).slice(-6));
        }
      } catch {
        /* preview stays hidden on failure */
        if (alive) setFailed(true);
      }
    };
    // 60s, visible tab only (Dec 11 2026 cost diet, was 30s).
    const stop = startVisiblePoll(load, 60_000, { immediate: true });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Loading: reserve the section's space with the same shimmer shape the
  // other sections use, so late-arriving messages don't shove content
  // down. Failed or empty: hide entirely — never a dead box, and the
  // hide-when-empty honesty contract is unchanged.
  if (msgs === null && !failed) {
    return (
      <section className="vs-section" style={{ paddingTop: 0 }} aria-hidden="true">
        <p className="vs-label">
          <T k="landing.lobbyLabel" />
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="vs-glass vs-anim-shimmer"
              style={{ borderRadius: 14, padding: "12px 14px", minHeight: 64, maxWidth: "92%" }}
            />
          ))}
        </div>
      </section>
    );
  }

  // Nothing to show (or chat unreachable) — hide, don't show an empty box.
  if (!msgs || msgs.length === 0) return null;

  return (
    <section className="vs-section" style={{ paddingTop: 0 }}>
      <p className="vs-label">
        <T k="landing.lobbyLabel" />
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {msgs.map((m) => (
          <div
            key={m.seq}
            className="vs-glass"
            style={{
              borderRadius: 14,
              padding: "12px 14px",
              fontSize: 14,
              lineHeight: 1.5,
              maxWidth: "92%",
            }}
          >
            <span
              className="vs-mono"
              style={{
                fontSize: 11,
                color: "var(--vs-soft-link)",
                display: "block",
                marginBottom: 4,
              }}
            >
              {shortAuthor(m.author)}
            </span>
            {m.body}
          </div>
        ))}
      </div>
    </section>
  );
}
