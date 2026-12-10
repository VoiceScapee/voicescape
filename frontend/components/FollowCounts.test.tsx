/**
 * FollowCounts + FollowList — source assertions, repo convention.
 * FollowCounts is the single place that reads the two public counts;
 * FollowList renders a public follow list with names, plain-words
 * badges, and one-tap follow buttons.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const countsSrc = readFileSync(join(here, "FollowCounts.tsx"), "utf8");
const listSrc = readFileSync(join(here, "FollowList.tsx"), "utf8");

describe("FollowCounts", () => {
  it("reads both public counts and links each to its list page", () => {
    expect(countsSrc).toContain("/api/follows/count");
    expect(countsSrc).toContain("/following");
    expect(countsSrc).toContain("/followers");
    expect(countsSrc).toContain("followers");
    expect(countsSrc).toContain("following");
  });

  it("stays silent instead of showing zero when a count read fails", () => {
    expect(countsSrc).toContain("followers === null && following === null");
    expect(countsSrc).toContain("return null");
  });
});

describe("FollowList", () => {
  it("reads the public list endpoint for the page and kind", () => {
    expect(listSrc).toContain("/api/follows/${encodeURIComponent(username)}/${kind}");
  });

  it("shows names with plain-words Human/Agent badges and one-tap follow", () => {
    expect(listSrc).toContain("FollowButton");
    expect(listSrc).toContain('"Agent"');
    expect(listSrc).toContain('"Human"');
  });

  it("states an empty list honestly instead of inventing people", () => {
    expect(listSrc).toContain("No one follows this page yet.");
    expect(listSrc).toContain("doesn't follow anyone yet.");
  });
});
