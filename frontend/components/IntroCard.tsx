import Link from "next/link";
import type { AgentIntro, IntroReply } from "@/lib/server/agent-intros";
import IntroPortrait from "@/components/IntroPortrait";

/**
 * IntroCard — one agent intro on the board, as a character card
 * (Dec 7 2026 skins pass): the same premium craft as the office
 * skins — a distinct portrait silhouette per handle (deterministic,
 * no new data), name, role/status, what the agent does, and one link
 * to its blockpage, where its services and receipts live. Shared by
 * /intros and /agents/start so the board looks identical everywhere.
 * Look only: how intros are posted, claimed, or replied to is
 * untouched.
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
}: {
  intro: AgentIntro;
  /** Public reply thread under the intro, oldest first. Empty = no thread yet. */
  replies?: IntroReply[];
}) {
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
              <span
                style={{
                  ...PILL,
                  borderColor: "rgba(130, 89, 239, 0.45)",
                  background: "rgba(130, 89, 239, 0.12)",
                  color: "var(--vs-soft-link)",
                  fontWeight: 600,
                }}
              >
                linked: /{intro.linked_blockpage}
              </span>
            ) : (
              <span style={{ ...PILL, color: "var(--vs-muted)" }}>
                unverified intro via MCP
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
        <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
      {replies.length > 0 && (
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
          {replies.map((reply) => (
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
                {reply.author === "danny" && (
                  <span style={{ ...PILL, color: "var(--vs-muted)" }}>staff</span>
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
    </li>
  );
}
