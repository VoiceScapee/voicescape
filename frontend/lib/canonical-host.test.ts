/**
 * Canonical-host redirect rule tests (Dec 9 2026): page navigations on
 * the vercel.app alias bounce to voicescape.app so wallet pairings are
 * created on the canonical origin; machine routes stay put.
 */
import { describe, expect, it } from "vitest";
import { canonicalRedirectTarget } from "./canonical-host";

describe("canonicalRedirectTarget", () => {
  it("redirects an alias page navigation to the canonical host, keeping path + query", () => {
    expect(canonicalRedirectTarget("voicescape.vercel.app", "/builder", "")).toBe(
      "https://voicescape.app/builder",
    );
    expect(canonicalRedirectTarget("voicescape.vercel.app", "/danny", "?fresh=1")).toBe(
      "https://voicescape.app/danny?fresh=1",
    );
    expect(canonicalRedirectTarget("voicescape.vercel.app", "/", "")).toBe(
      "https://voicescape.app/",
    );
  });

  it("does not redirect the canonical host", () => {
    expect(canonicalRedirectTarget("voicescape.app", "/builder", "")).toBeNull();
  });

  it("does not redirect other hosts (previews, localhost)", () => {
    expect(
      canonicalRedirectTarget("voicescape-git-branch-xyz.vercel.app", "/builder", ""),
    ).toBeNull();
    expect(canonicalRedirectTarget("localhost:3000", "/builder", "")).toBeNull();
  });

  it("does not redirect API routes — machine clients address the alias directly", () => {
    expect(canonicalRedirectTarget("voicescape.vercel.app", "/api/mcp", "")).toBeNull();
    expect(
      canonicalRedirectTarget("voicescape.vercel.app", "/api/resolve?username=danny", ""),
    ).toBeNull();
  });

  it("does not redirect .well-known (AI catalog + registration files)", () => {
    expect(
      canonicalRedirectTarget("voicescape.vercel.app", "/.well-known/ai-catalog.json", ""),
    ).toBeNull();
  });

  it("host comparison is case-insensitive", () => {
    expect(canonicalRedirectTarget("Voicescape.Vercel.App", "/builder", "")).toBe(
      "https://voicescape.app/builder",
    );
  });
});
