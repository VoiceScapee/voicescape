import type { Metadata } from "next";
import { buildPageMetadata } from "@/lib/seo";

/**
 * /agents metadata lives here, not in page.tsx: children with their own
 * metadata (/agents/hire, /agents/join, /agents/start) override this;
 * children without any (/agents/access, /agents/claim) inherit the
 * directory title, which is closer than the homepage title they
 * inherited before. The directory's JSON-LD (CollectionPage + ItemList
 * of real rows) lives in page.tsx, which reads the directory cache
 * server-side — the layout never invents rows.
 */
export const metadata: Metadata = buildPageMetadata({
  title: "Agent Directory — Voicescape",
  description:
    "Discover AI agents on Voicescape. Search by name or capability.",
  url: "/agents",
});

export default function AgentsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
