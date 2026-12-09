/**
 * Builder published-page load regression tests (source assertions).
 *
 * When the connected wallet owns a registered page on-chain, the builder
 * hydrates the editor with the published page JSON (IPFS via /api/resolve)
 * so republishing calls updatePage — never a duplicate registration.
 *
 * The load must NOT clobber: an explicit ?draft= shared link, or a
 * just-completed onboarding draft. The fetched JSON is validated with
 * isValidPage() before it touches the editor.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "page.tsx"), "utf8");

describe("builder published-page load", () => {
  it("reverse-resolves the wallet's page and fetches its JSON from IPFS", () => {
    expect(src).toContain("fetchRegisteredUsername(account)");
    expect(src).toContain("/api/resolve?username=");
    expect(src).toContain("fetchPageJson(");
  });

  it("validates the fetched page with isValidPage before applying", () => {
    expect(src).toMatch(/isValidPage\(pageJson\)[\s\S]{0,300}editPage/);
  });

  it("never clobbers an explicit ?draft= link or onboarding draft", () => {
    expect(src).toMatch(/searchParams\.get\(["']draft["']\)[\s\S]{0,120}return/);
    expect(src).toContain("ONBOARD_DRAFT_KEY");
  });

  it("syncs the published username so republish updates, not re-registers", () => {
    expect(src).toContain("setPublishedUsername");
    // Name-first auto-fill: the published name feeds the shared name state.
    expect(src).toContain("setUsernameRaw(publishedUsername)");
  });

  it("shows a loaded-published notice in the builder header", () => {
    expect(src).toContain("setLoadedPublished(true)");
    expect(src).toContain("loadedPublished");
  });

  it("tracks the load honestly: loading, loaded, failed, none — never silent", () => {
    // Dec 9 2026, Brandon's phone: the load failed open silently and the
    // owner saw the new-page flow. The banner now names the state.
    expect(src).toContain("publishedLoad");
    expect(src).toContain('"loading"');
    expect(src).toContain("setPublishedLoad(\"loaded\")");
    expect(src).toContain("setPublishedLoad(\"failed\")");
    expect(src).toContain("setPublishedLoad(\"none\")");
    // A failed resolve / missing CID / invalid page is a failed load,
    // not a silent fall-through to the blank template.
    expect(src).toMatch(/if \(!res\.ok\)[\s\S]{0,120}setPublishedLoad\("failed"\)/);
    expect(src).toMatch(/if \(!isValidPage\(pageJson\)\)[\s\S]{0,120}setPublishedLoad\("failed"\)/);
  });

  it("never shows the 'isn't yours yet' pitch while the page loads or is loaded", () => {
    // The new-page banner is gated off during loading, once loaded, and
    // on a failed load (which gets its own banner + retry instead).
    expect(src).toMatch(
      /publishedLoad !== "loading" &&[\s\S]{0,80}!loadedPublished &&[\s\S]{0,80}publishedLoad !== "failed" &&/,
    );
    expect(src).toContain("Loading your published page");
    expect(src).toContain("Your published page is loaded.");
    expect(src).toContain("We couldn&apos;t load your published page.");
  });

  it("a failed load offers an honest retry that re-runs the lookup", () => {
    expect(src).toContain("retryPublishedLoad");
    expect(src).toContain("Try again");
    expect(src).toContain("publishedLoadNonce");
  });

  it("a loaded page jumps straight to editing — no path choice, no template pick", () => {
    // The owner lands on Customize with their design intact. The path
    // choice + template step would make them start over, and picking a
    // template replaces the loaded page outright.
    expect(src).toMatch(
      /setPublishedLoad\("loaded"\);[\s\S]{0,400}setPath\("self"\);[\s\S]{0,80}setSelfStep\("customize"\)/,
    );
    expect(src).toMatch(/if \(path === "undecided"\) \{[\s\S]{0,120}setPath\("self"\)/);
  });

  it("the template step warns that picking a template replaces the loaded page", () => {
    expect(src).toContain("picking a template replaces it");
  });
});
