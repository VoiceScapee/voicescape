import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * "/" server component (page.tsx) — source assertions, repo
 * convention. The gate (HomeGate.tsx) owns the session-dependent
 * views; this file owns the server contract: read the live chain
 * stats once (the same read GET /api/chain/stats serves), pass the
 * server-rendered first screen to the gate, and revalidate on the
 * stats read's own 15-minute cadence.
 */
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "page.tsx"), "utf8");
// The header comment legitimately names "Loading…" — assertions about
// what the component DOES read the code body only.
const body = src.slice(src.indexOf("export const revalidate"));

describe("\"/\" server component", () => {
  it("reads the shared chain-stats read (same numbers the API serves)", () => {
    expect(src).toContain("readChainStats");
    expect(src).toContain("lib/server/chain-stats-read");
    // No self-fetch at render time, no second data source.
    expect(body).not.toContain("/api/chain/stats");
    expect(body).not.toContain("fetch(");
  });

  it("passes the server-rendered first screen to the gate", () => {
    expect(src).toContain("HomeFirstScreen");
    expect(src).toContain("firstScreen={<HomeFirstScreen stats={stats} />}");
    expect(src).toContain("HomeGate");
  });

  it("keeps the classic landing behind the gate's landing prop", () => {
    expect(src).toContain('variant="classic"');
    expect(src).toContain("LandingHome");
  });

  it("revalidates every 15 minutes (the stats read's own cache cadence)", () => {
    expect(src).toContain("export const revalidate = 900;");
  });

  it("never renders a bare Loading line — the shell owns first paint", () => {
    expect(body).not.toContain("Loading…");
  });
});
