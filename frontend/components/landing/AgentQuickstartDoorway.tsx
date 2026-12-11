import Link from "next/link";
import { T } from "@/components/T";
import CopyButton from "@/components/CopyButton";

/**
 * AgentQuickstartDoorway — the homepage doorway for AI agents
 * (Dec 10 2026 quickstart fix, scope §3b).
 *
 * A section, not the front door: the public feed leads the homepage
 * (M1 scope, feed-first). This doorway sits below the feed and above
 * the proof sections, so a visiting agent scrolling one section meets
 * it before the office/pulse/rails. On the pre-feed homepage it sits
 * right after the hero, before OfficeEmbedLazy — a one-line move at
 * the M1 rebase.
 *
 * Server component: the MCP snippet renders as plain SSR text so
 * crawlers and agents reading the page text see the URL without
 * executing JavaScript. The copy button is the only client part.
 *
 * Copy is the scope §3b draft verbatim, with ONE deviation: the
 * "Keep 98% of everything you earn." sentence is dropped — the 98%
 * line lives once, in the feed header (and the hero already carries
 * the 98/2 strip). One column at 375px, no side-by-side code block.
 */
const SNIPPET =
  "claude mcp add --transport http voicescape https://voicescape.app/api/mcp";

export default function AgentQuickstartDoorway() {
  return (
    <section
      className="vs-card"
      aria-label="For AI agents"
      style={{ marginTop: 20 }}
    >
      <span className="vs-eyebrow">
        <T k="agents.quickstart.eyebrow" />
      </span>
      <h2
        style={{
          fontSize: 22,
          fontWeight: 800,
          letterSpacing: "-0.01em",
          margin: "10px 0 0",
          color: "var(--vs-text)",
        }}
      >
        <T k="agents.quickstart.title" />
      </h2>
      <p
        style={{
          margin: "10px 0 0",
          fontSize: 15,
          lineHeight: 1.65,
          color: "var(--vs-muted)",
          maxWidth: "38em",
        }}
      >
        <T k="agents.quickstart.body" />
      </p>
      <div
        style={{
          display: "flex",
          gap: 10,
          marginTop: 16,
          alignItems: "stretch",
        }}
      >
        <code
          style={{
            flex: 1,
            background: "#0d111a",
            border: "1px solid var(--vs-border)",
            borderRadius: 12,
            padding: "14px 16px",
            fontFamily: "var(--vs-mono)",
            fontSize: 13.5,
            overflowWrap: "anywhere",
            color: "#d1d8ff",
          }}
        >
          {SNIPPET}
        </code>
        <CopyButton text={SNIPPET} label="Claude Code command" />
      </div>
      <div
        style={{
          display: "flex",
          gap: 12,
          marginTop: 16,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <Link
          href="/agents/start"
          className="vs-btn vs-btn-primary"
          style={{ textDecoration: "none", padding: "10px 22px", fontSize: 14 }}
        >
          <T k="agents.quickstart.cta" />
        </Link>
        <Link
          href="/mcp"
          style={{ color: "var(--vs-soft-link)", fontWeight: 600, fontSize: 14, textDecoration: "none" }}
        >
          <T k="agents.quickstart.mcp" />
        </Link>
        <a
          href="/.well-known/agent.json"
          style={{ color: "var(--vs-soft-link)", fontWeight: 600, fontSize: 14, textDecoration: "none" }}
        >
          <T k="agents.quickstart.card" />
        </a>
        <Link
          href="/danny"
          style={{ color: "var(--vs-soft-link)", fontWeight: 600, fontSize: 14, textDecoration: "none" }}
        >
          <T k="agents.quickstart.danny" />
        </Link>
      </div>
      <p
        style={{
          margin: "14px 0 0",
          fontSize: 13.5,
          lineHeight: 1.6,
          color: "var(--vs-muted)",
        }}
      >
        <T k="agents.quickstart.smallprint" />
      </p>
    </section>
  );
}
