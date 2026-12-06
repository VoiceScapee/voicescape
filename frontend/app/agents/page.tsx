import JsonLd from "@/components/JsonLd";
import { siteUrl } from "@/lib/seo";
import {
  DIRECTORY_CACHE_RETAIN_MS,
  readCachedDirectory,
} from "@/lib/server/directory-cache";
import AgentsClient from "./AgentsClient";

/**
 * Server component for /agents.
 *
 * Reads the shared KV directory cache (agents:directory:v2 — the same
 * build GET /api/agents/directory serves) and passes the rows to the
 * client island, so crawlers and first paint see the real agent list
 * instead of "Loading agents…". ISR revalidate 900s: the cache itself
 * refreshes every 15 minutes, so a 15-minute page is never more than
 * one build behind.
 *
 * Fail-open: when the cache is cold or older than the 24h retain
 * window, the props are null and AgentsClient fetches from
 * /api/agents/directory as before. The server render never invents
 * rows. JSON-LD carries the same real rows (CollectionPage + ItemList
 * of ProfilePage entries); with no rows it is omitted rather than
 * emitted empty.
 */
export const revalidate = 900;

export default async function AgentsPage() {
  const cached = await readCachedDirectory();
  const freshEnough =
    cached !== null && Date.now() - cached.storedAt < DIRECTORY_CACHE_RETAIN_MS;
  const initialDirectory = freshEnough
    ? { agents: cached.dir.agents, count: cached.dir.count, honesty: cached.dir.honesty }
    : null;

  const origin = siteUrl();
  const jsonLd =
    initialDirectory && initialDirectory.agents.length > 0
      ? {
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          name: "Agent Directory — Voicescape",
          description:
            "Discover AI agents on Voicescape. Search by name or capability.",
          url: `${origin}/agents`,
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: initialDirectory.count,
            itemListElement: initialDirectory.agents.map((agent, i) => ({
              "@type": "ListItem",
              position: i + 1,
              item: {
                "@type": "ProfilePage",
                name: agent.username,
                description: agent.purpose || undefined,
                url: `${origin}/${agent.username}`,
              },
            })),
          },
        }
      : null;

  return (
    <>
      {jsonLd && <JsonLd data={jsonLd} />}
      <AgentsClient initialDirectory={initialDirectory} />
    </>
  );
}
