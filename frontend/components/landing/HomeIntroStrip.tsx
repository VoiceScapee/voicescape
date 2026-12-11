import { T } from "@/components/T";

/**
 * Compact intro strip (G3, Dec 10 2026) — the homepage's first screen,
 * shared by the feed-leading homepage AND the server-rendered first
 * screen shell, so the H1 a crawler reads is byte-identical to the one
 * a visitor sees after hydration (no content shift at the swap).
 *
 * Moved verbatim out of LandingHome's home variant: eyebrow + compact
 * H1 + one-line sub, ≤150px, no CTAs, no split strip. The H1 is
 * Brandon's decided headline (Dec 10 2026): "Speak your blockpage into
 * existence." — the Leemon line is NOT the headline. The sub is
 * plain-language (what you get, no jargon above the fold): a page
 * that's yours, a tip jar that pays you in seconds, start without a
 * wallet. Copy lives here once; neither caller rewords it.
 */
export function HomeIntroStrip() {
  return (
    <section
      aria-label="About Voicescape"
      style={{ maxWidth: "var(--vs-reading)", margin: "0 auto", padding: "8px 24px 0", textAlign: "center" }}
    >
      <span
        style={{
          display: "block",
          fontSize: 12,
          fontWeight: 700,
          letterSpacing: "0.32em",
          textTransform: "uppercase",
          color: "var(--vs-muted)",
        }}
      >
        <T k="brand.eyebrow" />
      </span>
      <h1
        style={{
          fontFamily: 'var(--font-display, "Montserrat"), var(--vs-font)',
          fontSize: 24,
          lineHeight: 1.15,
          fontWeight: 800,
          letterSpacing: "-0.02em",
          margin: "10px 0 6px",
        }}
      >
        Speak your blockpage into existence.
      </h1>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "var(--vs-muted)" }}>
        <T k="everyone.introSub" />
      </p>
    </section>
  );
}
