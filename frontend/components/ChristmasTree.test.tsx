/**
 * Splash presents (Dec 6 2026 round 2 — golden age).
 *
 * Every present is a real link to a verified live destination: the
 * route file exists in app/ AND its backing data source exists in the
 * repo. No placeholders, no dead links, no promises the data doesn't
 * back — in particular no "$1,000" fundraiser promise, because the
 * goal record was null at the last check and could not be verified
 * from the VM in this pass.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { SPLASH_PRESENTS } from "./ChristmasTree";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "ChristmasTree.tsx"), "utf8");

/** Route file (or route-group file) proving the destination exists. */
const ROUTE_FILES: Record<string, string> = {
  "/#office": "app/page.tsx",
  "/danny/godseye": "app/[username]/godseye/page.tsx",
  "/agents": "app/agents/page.tsx",
  "/intros": "app/intros/page.tsx",
  "/forum": "app/(townhall)/forum/page.tsx",
  "/forge": "app/[username]/page.tsx",
  "/user-10424063": "app/[username]/page.tsx",
};

describe("splash presents", () => {
  it("has 7 presents, each a real link to a verified live destination", () => {
    expect(SPLASH_PRESENTS).toHaveLength(7);
    for (const p of SPLASH_PRESENTS) {
      expect(p.href).not.toBe("#");
      expect(p.href).not.toMatch(/todo|placeholder|example/i);
      const route = ROUTE_FILES[p.href];
      expect(route, `${p.href} has no verified route file`).toBeDefined();
      expect(existsSync(join(here, "..", route ?? ""))).toBe(true);
      expect(p.ariaLabel.length).toBeGreaterThan(p.label.length);
    }
  });

  it("never promises the $1,000 fundraiser goal (record unverified)", () => {
    // The shipped data (not the explanatory comment) must carry no
    // $1,000 promise and no /fundraiser present.
    const data = JSON.stringify(SPLASH_PRESENTS);
    expect(data).not.toContain("$1,000");
    expect(data).not.toContain("1000");
    expect(SPLASH_PRESENTS.map((p) => p.href)).not.toContain("/fundraiser");
  });

  it("does not overpromise 'live' on Danny's Vision", () => {
    const vision = SPLASH_PRESENTS.find((p) => p.href === "/danny/godseye");
    expect(vision).toBeDefined();
    expect(vision?.ariaLabel).not.toMatch(/live/i);
  });

  it("labels the radio as a stream on the Founder's page (no route of its own)", () => {
    const radio = SPLASH_PRESENTS.find((p) => p.href === "/user-10424063");
    expect(radio).toBeDefined();
    expect(radio?.ariaLabel).toMatch(/Founder's page/);
    expect(radio?.ariaLabel).toMatch(/Bublé/);
  });

  it("renders >=44px tap targets with keyboard focus support", () => {
    // The 44px sizing + focus ring live in christmas.css (.xmas-present).
    const css = readFileSync(join(here, "..", "app", "seasons", "christmas.css"), "utf8");
    expect(css).toContain("min-width: 44px");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain(".xmas-present:focus-visible");
    expect(src).toContain('className="xmas-present"');
    // Real Next.js Links, not buttons-that-navigate.
    expect(src).toContain('import Link from "next/link"');
    expect(src).toContain("<Link");
  });

  it("keeps the tree decorative and the presents the interactive layer", () => {
    expect(src).toContain('aria-hidden="true"');
    expect(src).toContain('aria-label="Christmas presents');
  });
});
