"use client";

/**
 * Shared loading skeleton for landing sections (splash-home plan §5).
 *
 * One shared loading pattern for the landing page: a section label plus
 * shimmer blocks — no glyph characters, no text, no invented numbers.
 * The page never shows a dash, a zero, or a placeholder row while live
 * data is in flight. Used by the new live-activity preview. The
 * community-pulse stat cards use the same shimmer-block pattern inline
 * (their 98% card must render immediately while its siblings load, so a
 * section-level skeleton would hide it — see ChainPulseStats).
 */
import type { CSSProperties } from "react";
import { T } from "@/components/T";
import type { I18nKey } from "@/lib/i18n/dictionaries";

export function SectionSkeleton({
  labelKey,
  blocks = 3,
  blockStyle,
}: {
  labelKey?: I18nKey;
  blocks?: number;
  blockStyle?: CSSProperties;
}) {
  return (
    <section className="vs-section" style={{ paddingTop: 0 }} aria-hidden="true">
      {labelKey ? (
        <p className="vs-label">
          <T k={labelKey} />
        </p>
      ) : null}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {Array.from({ length: blocks }, (_, i) => (
          <div
            key={i}
            className="vs-glass vs-anim-shimmer"
            style={{
              borderRadius: 14,
              padding: "12px 14px",
              minHeight: 64,
              ...blockStyle,
            }}
          />
        ))}
      </div>
    </section>
  );
}
