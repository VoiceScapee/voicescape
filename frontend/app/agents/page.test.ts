import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * /agents server component (page.tsx) — source assertions, repo
 * convention. The client island (AgentsClient.tsx) owns the
 * interactive search; this file owns the server contract: read the
 * shared KV cache, pass real rows down, emit real-row JSON-LD, and
 * fail open to a client fetch when the cache is cold.
 */
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "page.tsx"), "utf8");
// The header comment legitimately names GET /api/agents/directory and
// "Loading agents…" — assertions about what the component DOES read the
// code body only.
const body = src.slice(src.indexOf("export const revalidate"));

describe("/agents server component", () => {
  it("reads the shared directory cache (same build the API serves)", () => {
    expect(src).toContain("readCachedDirectory");
    expect(src).toContain("DIRECTORY_CACHE_RETAIN_MS");
    expect(body).not.toContain("/api/agents/directory");
  });

  it("revalidates every 15 minutes (the cache's own refresh cadence)", () => {
    expect(src).toContain("export const revalidate = 900;");
  });

  it("emits CollectionPage + ItemList JSON-LD from the real rows", () => {
    expect(src).toContain('"@type": "CollectionPage"');
    expect(src).toContain('"@type": "ItemList"');
    expect(src).toContain('"@type": "ProfilePage"');
    expect(src).toContain("initialDirectory.agents.map");
  });

  it("omits JSON-LD entirely when there are no rows (never emits empty markup)", () => {
    expect(src).toContain("initialDirectory.agents.length > 0");
    expect(src).toContain("{jsonLd && <JsonLd data={jsonLd} />}");
  });

  it("fails open to a client fetch when the cache is cold or stale", () => {
    expect(src).toContain("initialDirectory = freshEnough");
    expect(src).toContain(": null");
  });

  it("never renders a loading shell — the island owns loading state", () => {
    expect(body).not.toContain("Loading agents");
  });
});
