/**
 * Regression guard for the pay_x402_service outage (2026-12-06):
 * lib/server/mcp-tools-x402.ts imported probeX402/payX402 from ../x402,
 * which starts with "use client" — legal for the browser modal, but the
 * Next.js server runtime throws when server code imports a client module,
 * so EVERY pay_x402_service prepare/complete failed live with
 * "Attempted to call probeX402() from the server...". The unit tests never
 * caught it because vitest ignores the directive. The probe + pay core now
 * lives in ./x402-core (no directive); this test pins that split.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1");
}

describe("x402-core stays server-safe", () => {
  it("has no 'use client' directive outside comments", () => {
    const src = stripComments(
      readFileSync(new URL("./x402-core.ts", import.meta.url), "utf8"),
    );
    expect(src).not.toMatch(/^\s*["']use client["'];/m);
    expect(src).toContain("export async function probeX402");
    expect(src).toContain("export async function payX402");
  });

  it("the MCP x402 tools import the probe from x402-core, never from the client module", () => {
    const src = readFileSync(
      new URL("./server/mcp-tools-x402.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain('from "../x402-core"');
    expect(src).not.toMatch(/from ["']\.\.\/x402["']/);
  });
});
