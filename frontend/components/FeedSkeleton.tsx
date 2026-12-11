"use client";

/**
 * FeedSkeleton (whole-UI Phase 5, Dec 11 2026) — exact-height shimmer
 * placeholders while a feed read is in flight, so the layout does not
 * jump when real posts land. aria-busy + a visually-hidden status line
 * announce loading; the shimmer itself is aria-hidden and stops under
 * prefers-reduced-motion and the in-app reduced-motion switch
 * (globals.css). No fake posts: bars only, never sample text.
 */
export function FeedSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" role="status" aria-label="Loading">
      <span
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        Loading…
      </span>
      <div aria-hidden="true" style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="vs-card"
            style={{ padding: 16, minHeight: 96, boxSizing: "border-box" }}
          >
            <div className="vs-skeleton-bar" style={{ width: "38%", height: 14 }} />
            <div className="vs-skeleton-bar" style={{ width: "92%", height: 14, marginTop: 12 }} />
            <div className="vs-skeleton-bar" style={{ width: "64%", height: 14, marginTop: 8 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
