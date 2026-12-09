"use client";

/**
 * Client-only lazy wrapper for the homepage office embed.
 *
 * `ssr: false` is not allowed in a Server Component, so this tiny client
 * wrapper owns the dynamic import. The Phaser chunk still loads only when
 * the section scrolls near the viewport (see OfficeEmbed).
 *
 * CLS (Dec 9 2026 human polish): the stage's `minHeight: 460` only
 * exists after the client import mounts, and the dynamic `loading`
 * renders nothing — so the wrapper reserves the stage's minimum
 * height up front, before mount, and the page below it never jumps.
 */
import dynamic from "next/dynamic";

const OfficeEmbed = dynamic(() => import("@/components/landing/OfficeEmbed"), {
  ssr: false,
  loading: () => null,
});

/** The office stage's minimum height — keep in sync with OfficeEmbed. */
export const OFFICE_STAGE_MIN_HEIGHT = 460;

export default function OfficeEmbedLazy() {
  return (
    <div style={{ minHeight: OFFICE_STAGE_MIN_HEIGHT }}>
      <OfficeEmbed />
    </div>
  );
}
