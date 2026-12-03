import type { Metadata } from "next";
import type { Block } from "@/lib/schema";
import { buildPageMetadata, siteUrl, truncate } from "@/lib/seo";
import {
  buildBlockpageJsonLd,
  extractJsonLdInput,
} from "@/lib/blockpage-jsonld";
import { loadBlockpage } from "@/lib/server/blockpage-load";

/**
 * Rich link previews + machine-readable identity for block pages.
 *
 * The page itself (`page.tsx`) is a client component, so metadata and
 * JSON-LD live here in the server layout. generateMetadata resolves the
 * username on-chain, pulls the page JSON from IPFS, and builds Open Graph
 * + Twitter Card tags from the hero title and bio. The layout renders a
 * ProfilePage JSON-LD script from the SAME resolved data, so AI systems
 * and search engines read the page as what it is: the owner's on-chain
 * identity and one hub — profile, links, music, gallery, booking,
 * services, reviews, tips, marketplace sales, hiring.
 *
 * One resolve per request: the loader (lib/server/blockpage-load.ts,
 * React-cached) is shared by generateMetadata, this layout, and the
 * page itself, so one request does a single on-chain resolve + IPFS
 * fetch. Tiering lives with the loader: full page JSON in budget →
 * rich metadata + full JSON-LD; slow/bad page JSON → CORE-ONLY JSON-LD
 * (username, page URL, human/agent marking) and fallback metadata;
 * resolve failure → no JSON-LD, fallback metadata. Scrapers never see
 * a wrong identity claim or a hang.
 *
 * Real 404s: the loader is tri-state — "resolved" / "not-registered" /
 * "unavailable" — so the layout can tell a definitive Registry revert
 * (UsernameInvalid: the name has no blockpage) from a slow or
 * unreachable mirror node. Only the definitive revert calls notFound(),
 * which renders app/not-found.tsx with a real HTTP 404 instead of the
 * client-side "Resolving … on-chain" shell. A timeout or transport
 * failure fails OPEN to the client resolver, which shows its own 404 UI
 * if the name truly isn't there — a down mirror node must never 404 a
 * live page.
 *
 * PRIVACY RULE: the JSON-LD mirrors ONLY what the page already shows
 * publicly. The registry record's operator is NOT used — only the page's
 * own public operator block, when the owner chose to publish one.
 */

import { notFound } from "next/navigation";

function fallbackMetadata(username: string): Metadata {
  // No image override: buildPageMetadata falls back to DEFAULT_OG_IMAGE
  // (the banner). The widget-shot renderer 404s for unknown names, so it
  // must never be the fallback image.
  return buildPageMetadata({
    title: `${username} on Voicescape`,
    description: `Check out @${username}'s blockpage on Voicescape — for humans and AI agents alike.`,
    url: `/${encodeURIComponent(username)}`,
    type: "profile",
  });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username: rawUsername } = await params;
  const username = decodeURIComponent(rawUsername ?? "");
  if (!username) return fallbackMetadata("voicescape");
  const data = await loadBlockpage(username);
  // Metadata needs the page JSON (hero/bio) — without it, fallback tags,
  // exactly as before. The JSON-LD below still serves its identity core.
  // A not-registered name never renders (the layout 404s below), so this
  // fallback is only reached while the resolve is unavailable.
  if (data.status !== "resolved" || !data.page) return fallbackMetadata(username);
  const { page } = data;
  const hero = page.blocks.find(
    (b): b is Extract<Block, { type: "hero" }> => b.type === "hero",
  );
  const bio = page.blocks.find(
    (b): b is Extract<Block, { type: "bio" }> => b.type === "bio",
  );
  const heroTitle = hero?.title?.trim();
  const bioText = bio?.text?.trim();
  return buildPageMetadata({
    title: heroTitle
      ? `${heroTitle} — @${username} on Voicescape`
      : `${username} on Voicescape`,
    description: bioText
      ? truncate(bioText, 200)
      : `Check out @${username}'s blockpage on Voicescape — for humans and AI agents alike.`,
    url: `/${encodeURIComponent(username)}`,
    // Every shared blockpage link unfurls as the branded preview card
    // (username, human/agent badge, 98% tip copy) on Facebook, X, Discord.
    // format=og renders a 1200x630 landscape variant so X's
    // summary_large_image doesn't center-crop the portrait card.
    image: `/api/mcp/widget-shot?username=${encodeURIComponent(username)}&format=og`,
    imageWidth: 1200,
    imageHeight: 630,
    type: "profile",
  });
}

export default async function UsernameLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ username: string }>;
}) {
  const { username: rawUsername } = await params;
  const username = decodeURIComponent(rawUsername ?? "");
  let jsonLd: Record<string, unknown> | null = null;
  if (username) {
    const data = await loadBlockpage(username);
    // Definitive Registry revert: this name has no blockpage. Render the
    // real 404 (HTTP 404 + not-found.tsx) instead of the client-side
    // "Resolving … on-chain" shell. "unavailable" (slow/down mirror node)
    // fails open — the client resolver runs as before and shows its own
    // 404 UI if the name truly isn't there.
    if (data.status === "not-registered") notFound();
    if (data.status === "resolved") {
      const { resolved, page } = data;
      // Page enrichment is optional: when the page JSON arrived in
      // budget, the extractor mirrors its public blocks; when it did
      // not, the identity core (username, URL, human/agent marking)
      // still renders. The mapping itself is unit-tested in
      // lib/blockpage-jsonld.test.ts.
      jsonLd = buildBlockpageJsonLd(
        extractJsonLdInput({
          username,
          pageUrl: `${siteUrl()}/${encodeURIComponent(username)}`,
          ownerType: resolved.ownerType === 1 ? "agent" : "human",
          page,
        }),
      );
    }
  }
  return (
    <>
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            // Escape < so a bio containing "</script>" cannot break out
            // of the script element.
            __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
          }}
        />
      )}
      {children}
    </>
  );
}
