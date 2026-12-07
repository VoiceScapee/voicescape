/**
 * AgentChat — Buddy FAB never covers text (Dec 7 2026 phone test).
 *
 * The FAB is draggable and its position persists in localStorage, but
 * the stored position was used verbatim on mount: a drag saved on a
 * wider viewport (desktop-site, landscape) landed mid-screen — or
 * off-viewport entirely — on a narrower one, parking the button over
 * the hero 98/2 explainer and the blockpage cards. Source assertions
 * (repo convention) for the three guards: clamp on mount, snap to the
 * nearest horizontal edge on drop, and idle fade so text under a
 * resting FAB stays readable.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "AgentChat.tsx"), "utf8");

describe("AgentChat FAB — never covers text", () => {
  it("clamps the stored position on mount (stale wide-viewport drag)", () => {
    // The initializer must run the stored position through clampFabPos,
    // not trust readFabPos() verbatim.
    const init = src.slice(src.indexOf("const [fabPos, setFabPos]"), src.indexOf("const [fabIdle, setFabIdle]"));
    expect(init).toContain("readFabPos()");
    expect(init).toContain("clampFabPos(p.x, p.y)");
  });

  it("snaps to the nearest horizontal edge when a drag ends", () => {
    expect(src).toContain("edgeX");
    expect(src).toContain("window.innerWidth - FAB_SIZE - 8");
    // The snapped position is what gets persisted, not the drop point.
    const drop = src.slice(src.indexOf("const onFabPointerUp"), src.indexOf("const onFabClick"));
    expect(drop).toContain("clampFabPos(edgeX, d.pos.y)");
    expect(drop).toContain("JSON.stringify(snapped)");
  });

  it("fades while idle so text underneath stays readable", () => {
    expect(src).toContain("fabIdle");
    expect(src).toContain("opacity: fabIdle ? 0.35 : 1");
    // 4s of no interaction before fading; any contact wakes it.
    expect(src).toContain("setTimeout(() => setFabIdle(true), 4000)");
    expect(src).toContain("onPointerEnter={pokeFab}");
    expect(src).toContain("onFocus={pokeFab}");
  });

  it("still hides while the chat or a tip panel is open", () => {
    expect(src).toContain("{!open && !tipOpen && (");
  });
});
