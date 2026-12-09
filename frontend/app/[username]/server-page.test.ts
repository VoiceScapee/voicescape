import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * /{username} server component (page.tsx) — source assertions, repo
 * convention. The client island (BlockpageClient.tsx) owns the
 * interactive page; this file owns the server contract: resolve once
 * through the shared cached loader, pass the page + registry meta +
 * tip totals down, and fail open to a client resolve when the server
 * could not resolve. It never invents content and never 404s — only
 * the layout's definitive Registry revert does that.
 */
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "page.tsx"), "utf8");
// The header comment legitimately names the client fallback
// (/api/resolve, "Resolving…") — assertions about what the component
// DOES read the code body only.
const body = src.slice(src.indexOf("export default async function"));

describe("[username] server component", () => {
  it("resolves through the shared cached loader (one resolve per request)", () => {
    expect(src).toContain("loadBlockpage(username)");
    // The server never fetches /api/resolve (the inline comment may
    // still name it as the source of the assessment convention).
    expect(body).not.toContain("`/api/resolve");
  });

  it("builds registry meta with the Clearance F2 assessment, not the raw ownerType", () => {
    expect(src).toContain("assessOwnerType(");
    expect(src).toContain("ownerTypeVerified: assessed.owner_type_verified");
  });

  it("passes the resolved page and tip totals to the client island", () => {
    expect(src).toContain("initialPage={{");
    expect(src).toContain("page: data.page");
    expect(src).toContain("meta,");
    // The signed off-chain update the served page came from rides
    // along so the client island can show the visitor-facing mark —
    // null when the on-chain version was served.
    expect(src).toContain("signedUpdate: data.signedUpdate");
    expect(src).toContain("initialEarnings={initialEarnings}");
  });

  it("bounds the earnings fetch and fails open when the mirror node is slow", () => {
    expect(src).toContain("fetchEarningsSummary(meta.owner.toLowerCase())");
    expect(src).toMatch(/setTimeout\(\(\) => resolve\(null\), 3000\)/);
    expect(src).toContain(": null");
  });

  it("fails open to a client resolve when the server could not resolve", () => {
    expect(src).toContain('if (data.status !== "resolved" || !data.page)');
    expect(src).toContain("<BlockpageClient username={username} />");
  });

  it("renders a free off-chain page with the off-chain mark and no tip totals", () => {
    expect(body).toContain('if (data.status === "offchain")');
    expect(body).toContain("offChain: { createdAt: data.createdAt, updatedAt: data.updatedAt }");
    // No owner wallet exists for a free page: the meta carries the
    // deterministic handle-derived address (no key exists for it) and
    // the type is never presented as on-chain-verified.
    expect(body).toContain("accountIdentityAddress(username, null)");
    expect(body).toContain("ownerTypeVerified: false");
    expect(body).toContain("initialEarnings={null}");
  });

  it("never renders the resolving shell itself", () => {
    expect(body).not.toContain("Resolving");
  });
});
