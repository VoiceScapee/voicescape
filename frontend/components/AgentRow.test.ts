/**
 * AgentRow + VerifyBadge tests (source assertions, repo convention).
 *
 * The shared agent card (nav simplification Phase 2, Dec 5 2026, C7/C8)
 * is capability-first, price appears ONLY next to a listed service, and
 * an empty services list says so honestly — while a failed page load
 * says "Page data unavailable" instead, never the same copy. The
 * HCS-10 badge is an earned signal only: it renders nothing when
 * unverified (never a red X), and links to HashScan only when the
 * verifier confirms a registry registration with a topic id.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "AgentRow.tsx"), "utf8");
const agentsClientSrc = readFileSync(join(here, "..", "app", "agents", "AgentsClient.tsx"), "utf8");
const exploreSrc = readFileSync(join(here, "..", "app", "explore", "page.tsx"), "utf8");

describe("AgentRow (C7: capability-first, honest empty states)", () => {
  it("says 'No services listed yet' only when the page loaded and lists none", () => {
    expect(src).toContain("No services listed yet.");
    // Gated on !pageFailed: a failed page load must not claim the
    // agent has no services.
    expect(src).toMatch(/!pageFailed && \(/);
  });

  it("shows 'Page data unavailable' when the page fetch failed", () => {
    expect(src).toContain("Page data unavailable");
    expect(src).toContain("page_fetch_failed === true");
  });

  it("prices a service only when a service exists", () => {
    expect(src).toContain("services.length > 0");
    expect(src).toContain("formatUsdCents(service.priceUsdCents)");
  });

  it("is the one card used by both the directory and Explore", () => {
    expect(agentsClientSrc).toContain('from "@/components/AgentRow"');
    expect(agentsClientSrc).toContain("<AgentRow");
    expect(exploreSrc).toContain('from "@/components/AgentRow"');
    expect(exploreSrc).toContain("<AgentRow");
  });
});

describe("VerifyBadge (C8: earned signal, HashScan proof link)", () => {
  it("renders nothing when unverified — never a red X or a warning", () => {
    expect(src).toContain("if (verified !== true && !liveVerified) return null");
    expect(src).not.toContain("❌");
    expect(src).not.toContain("✗");
    expect(src).not.toContain("NOT VERIFIED");
  });

  it("links the badge to HashScan only on a confirmed registry registration", () => {
    expect(src).toContain("https://hashscan.io/mainnet/topic/${registryTopicId}");
    expect(src).toMatch(/reg\?\.status === "confirmed"/);
    expect(src).toMatch(/typeof reg\?\.topicId === "string"/);
  });

  it("states what verification does and does not prove", () => {
    expect(src).toContain("HCS-10 VERIFIED");
    expect(src).toContain("This proves identity, not that endpoints work");
    expect(src).toContain("verify with a 402 handshake before paying");
  });
});
