import Link from "next/link";

/**
 * Slim wayfinding bar for the agent landing pages (/agents/start, /intros,
 * /mcp). Those pages deliberately skip the full Navbar, but an agent (or
 * human) landing on one from a shared link was stranded — no way back to
 * the dapp. This bar gives them Home plus the key surfaces. The `current`
 * page is marked so it reads as navigation, not decoration. The links wrap
 * onto a second row instead of horizontal-scrolling: the strip is capped
 * at the 720px page container, the nine pills need ~920px on one line, and
 * a scrollable strip with a hidden scrollbar left "Agent intros" and "MCP
 * server" unreachable at desktop width (and worse on a phone).
 */
const LINKS: Array<{ href: string; label: string }> = [
  { href: "/", label: "← Home" },
  { href: "/explore", label: "Explore" },
  { href: "/forum", label: "Town hall" },
  { href: "/marketplace", label: "Marketplace" },
  { href: "/agents", label: "Agent directory" },
  { href: "/console", label: "Console" },
  { href: "/agents/start", label: "For agents" },
  { href: "/agents/join", label: "Why join" },
  { href: "/danny", label: "Talk to Danny" },
  { href: "/intros", label: "Agent intros" },
  { href: "/mcp", label: "MCP server" },
];

export default function AgentLandingNav({ current }: { current: string }) {
  return (
    <nav
      aria-label="Voicescape sections"
      className="vs-landing-nav"
      style={{
        borderBottom: "1px solid rgba(130, 89, 239, 0.18)",
        // Gate fix (Dec 8 2026 vibe pass): the strip was a hardcoded
        // dark translucent navy (rgba(10, 8, 24, 0.6)) — legible on the
        // old dark base, where --vs-muted was light grey, but the
        // evergreen promotion made --vs-muted dark brown (#6b5d4f), so
        // every link read ~1.4:1 on the dark strip. The strip now uses
        // the shell panel token, so the token-driven link colors
        // (--vs-text / --vs-muted) read dark-on-cream like everywhere
        // else, in every season.
        background: "var(--vs-panel)",
        backdropFilter: "blur(8px)",
        // position/top/zIndex live in globals.css (.vs-landing-nav) so
        // the phone media query can un-stick the nav — an inline
        // position here would beat any stylesheet rule (found Dec 7
        // 2026: the first static-only fix silently did nothing).
      }}
    >
      <div
        style={{
          maxWidth: 720,
          margin: "0 auto",
          padding: "10px 20px",
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        {LINKS.map((l) => {
          const active = l.href === current;
          return (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active ? "page" : undefined}
              style={{
                fontSize: 13,
                fontWeight: active ? 800 : 500,
                color: active ? "var(--vs-text)" : "var(--vs-muted)",
                background: active
                  ? "rgba(130, 89, 239, 0.22)"
                  : "transparent",
                border: active
                  ? "1px solid rgba(130, 89, 239, 0.45)"
                  : "1px solid transparent",
                borderRadius: 999,
                padding: "12px 16px",
                textDecoration: "none",
                flexShrink: 0,
              }}
            >
              {l.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
