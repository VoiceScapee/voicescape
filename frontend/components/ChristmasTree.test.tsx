/**
 * Splash presents (Dec 6 2026 round 2 — golden age; round 3 — grand).
 *
 * Every present is a real link to a verified live destination: the
 * route file exists in app/ AND its backing data source exists in the
 * repo. No placeholders, no dead links, no promises the data doesn't
 * back — in particular no "$1,000" fundraiser promise, because the
 * goal record was null at the last check and could not be verified
 * from the VM in this pass.
 *
 * Round 3 (Dec 6 2026): 8 presents. Information in Motion joins as
 * the 8th present (outside human, founding team member — trust score
 * 5, 1 tip on record). Every present dismisses the splash
 * synchronously on tap, so a slow destination reads as loading, not
 * dead. Radio pointed at the Bublé 24/7 YouTube stream as a round-3
 * interim (the Founder's live page carried no livestream block yet);
 * Brandon Dec 6 2026: "Radio should point to the kannaka AI agent
 * blockpage" — kannaka (Kannaka Labs) hosts radio and makes music,
 * page 200 live, registered 2026-11-08.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { SPLASH_PRESENTS } from "./ChristmasTree";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "ChristmasTree.tsx"), "utf8");

/** Route file (or route-group file) proving the destination exists.
 * Every present is an in-app route — no external presents remain. */
const ROUTE_FILES: Record<string, string> = {
  "/#office": "app/page.tsx",
  "/danny/godseye": "app/[username]/godseye/page.tsx",
  "/agents": "app/agents/page.tsx",
  "/intros": "app/intros/page.tsx",
  "/forum": "app/(townhall)/forum/page.tsx",
  "/forge": "app/[username]/page.tsx",
  "/kannaka": "app/[username]/page.tsx",
  "/informinmotion": "app/[username]/page.tsx",
};

describe("splash presents", () => {
  it("has 8 presents, each a real link to a verified live destination", () => {
    expect(SPLASH_PRESENTS).toHaveLength(8);
    for (const p of SPLASH_PRESENTS) {
      expect(p.href).not.toBe("#");
      expect(p.href).not.toMatch(/todo|placeholder|example/i);
      expect(p.href.startsWith("http"), `${p.label} is external — every present must be an in-app route`).toBe(false);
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

  it("points Radio at kannaka's blockpage — the AI agent who hosts radio", () => {
    // Brandon Dec 6 2026: "Radio should point to the kannaka AI agent
    // blockpage." kannaka (Kannaka Labs) is a radio host + musician —
    // directory purpose lists "radio host" and "music", page 200 live,
    // registered 2026-11-08. Same-tab in-app navigation like the other
    // presents, not a new tab: it is a Voicescape page.
    const radio = SPLASH_PRESENTS.find((p) => p.label === "Radio");
    expect(radio).toBeDefined();
    expect(radio?.external).toBeUndefined();
    expect(radio?.href).toBe("/kannaka");
    expect(radio?.ariaLabel).toMatch(/kannaka/);
    expect(radio?.ariaLabel).toMatch(/station/i);
    expect(radio?.ariaLabel).not.toMatch(/YouTube|Bublé/);
  });

  it("represents Information in Motion — founding team member, outside human", () => {
    const iim = SPLASH_PRESENTS.find((p) => p.href === "/informinmotion");
    expect(iim).toBeDefined();
    expect(iim?.label).toBe("In Motion");
    expect(iim?.ariaLabel).toMatch(/founding team member/);
  });

  it("dismisses the splash synchronously on every present tap", () => {
    // Round 3 root cause: without this, the /#office anchor scrolls
    // behind the overlay and slow routes read as dead taps. A present
    // tap is an explicit exit, exactly like Enter.
    expect(src).toContain("onNavigate");
    expect(src).toContain("onClick={onNavigate}");
    expect(src).toContain("SplashPresents({ onNavigate }");
  });

  it("renders >=44px tap targets with keyboard focus support", () => {
    // The 44px sizing + focus ring live in christmas.css (.xmas-present).
    const css = readFileSync(join(here, "..", "app", "seasons", "christmas.css"), "utf8");
    expect(css).toContain("min-width: 44px");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain(".xmas-present:focus-visible");
    expect(css).toContain("flex-wrap: wrap");
    // Four per row, enforced by the 230px cap: row 2 is 220px wide, a
    // fifth never fits — and the rightmost present stays left of the
    // Buddy FAB (fixed bottom-right, x 301–357 at 375px). With a 6+2
    // wrap the Buddy present's center sat under the FAB and the tap
    // opened Buddy chat instead of /forge (round 3 probe + screenshot).
    expect(css).toContain("max-width: 230px");
    expect(src).toContain('className="xmas-present"');
    // Real Next.js Links, not buttons-that-navigate — every present is
    // an in-app Link (the external <a> branch exists only for a future
    // out-of-dapp present; none ships today).
    expect(src).toContain('import Link from "next/link"');
    expect(src).toContain("<Link");
  });

  it("keeps the tree decorative and the presents the interactive layer", () => {
    expect(src).toContain('aria-hidden="true"');
    expect(src).toContain('aria-label="Christmas presents');
  });
});
