import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// More-sheet grouping — source assertions (repo convention): the Dec 6
// 2026 restructure groups the rows into 4 intent groups. No route may
// be added, removed, renamed, or duplicated by the grouping — MORE_ROWS
// stays the flat source of truth, groups only reference hrefs, so a
// dropped row fails here instead of silently vanishing.
//
// Human-simple cut (Dec 6 2026, second pass — Brandon: the nav is
// "still a lot"): 11 rows, down from 18. Rows that left the sheet did
// NOT leave the dapp — every route stays live as a deep link; agent
// tools moved to the /agents/start hub, /new-to-web3 to the homepage
// footer, /trust to LegalLinks, /status and /mining-depin to URL-only
// + sitemap. The grouping test pins the new count so a future
// regroup can't silently re-add rows.
//
// Dec 7 2026 (unified login): +1 row — /account joins the Community
// group, so the count below is 12, not 11.

const src = readFileSync(new URL("./NavShell.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function blockAfter(marker: string): string {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error(`${marker} not found in NavShell.tsx`);
  const end = src.indexOf("];", i);
  return src.slice(i, end);
}

const rowHrefs = [...blockAfter("const MORE_ROWS").matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
const groupHeadings = [...blockAfter("const MORE_GROUPS").matchAll(/heading: "([^"]+)"/g)].map((m) => m[1]);
const groupedHrefs = [...blockAfter("const MORE_GROUPS").matchAll(/"(\/[^"]+)"/g)].map((m) => m[1]);

describe("NavShell — More sheet grouped by intent (Dec 6 2026)", () => {
  it("groups into exactly 4 generic groups, Community first, About last", () => {
    expect(groupHeadings).toEqual(["Community", "Discover", "Build", "About"]);
  });

  it("covers every More row exactly once — no route dropped, none duplicated", () => {
    expect(rowHrefs).toHaveLength(12);
    expect(groupedHrefs).toHaveLength(12);
    expect([...groupedHrefs].sort()).toEqual([...rowHrefs].sort());
    expect(new Set(groupedHrefs).size).toBe(12);
  });

  it("renders groups, not the flat list — the flat map is gone", () => {
    expect(src).not.toContain("MORE_ROWS.map");
    expect(src).toContain("MORE_GROUPS.map");
    expect(src).toContain("vs-sheet-group");
    expect(src).toContain("vs-sheet-group-head");
  });

  it("keeps Support inside the About group (last row, same as before)", () => {
    const render = src.slice(src.indexOf("MORE_GROUPS.map"), src.indexOf("vs-sheet-tools"));
    expect(render).toContain('g.heading === "About"');
    expect(render).toContain("SUPPORT_HREF");
  });

  it("preserves the C13 Town Hall back-stack inside the shared row helper", () => {
    expect(src).toContain("const moreRow");
    expect(src).toContain("townhallHref");
    expect(src).toContain("markViaBar()");
  });

  it("styles groups as rounded containers with 44px touch-target rows", () => {
    expect(css).toContain(".vs-sheet-group {");
    expect(css).toContain(".vs-sheet-group-head {");
    const head = css.slice(css.indexOf(".vs-sheet-group-head"));
    expect(head).toContain("text-transform: uppercase");
    const row = css.slice(css.indexOf(".vs-sheet-row {"));
    expect(row).toContain("min-height: 44px");
  });
});
