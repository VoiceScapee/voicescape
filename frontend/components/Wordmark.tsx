import type { CSSProperties } from "react";

/**
 * Voicescape wordmark (Brandon Dec 15 2026): "Voic" in white, "escape"
 * in purple — the split teaches the pronunciation: voice escape.
 * Screen readers get the full name + pronunciation, not the split.
 */
export default function Wordmark({ style, className }: { style?: CSSProperties; className?: string }) {
  return (
    <span
      className={className}
      style={{ fontWeight: 800, letterSpacing: "-0.01em", whiteSpace: "nowrap", ...style }}
      role="img"
      aria-label="Voicescape (pronounced voice escape)"
    >
      <span aria-hidden="true" style={{ color: "#ffffff" }}>Voic</span>
      <span aria-hidden="true" style={{ color: "var(--vs-accent, #a78bfa)" }}>escape</span>
    </span>
  );
}
