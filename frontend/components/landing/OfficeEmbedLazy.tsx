"use client";

/**
 * Client-only lazy wrapper for the homepage office embed.
 *
 * `ssr: false` is not allowed in a Server Component, so this tiny client
 * wrapper owns the dynamic import. The Phaser chunk still loads only when
 * the section scrolls near the viewport (see OfficeEmbed).
 */
import dynamic from "next/dynamic";

const OfficeEmbed = dynamic(() => import("@/components/landing/OfficeEmbed"), {
  ssr: false,
  loading: () => null,
});

export default function OfficeEmbedLazy() {
  return <OfficeEmbed />;
}
