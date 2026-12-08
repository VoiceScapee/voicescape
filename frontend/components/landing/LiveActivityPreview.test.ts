/**
 * LiveActivityPreview component regression tests (source assertions, repo convention).
 *
 * The landing page's live-activity preview must show only real, live rows
 * (splash-home plan §2): the four existing endpoints, no invented rows,
 * never a raw 0x address, self-tips labeled honestly, the whole section
 * hidden when every source is empty — and it must sit on the landing page
 * between the hero and the pulse, above the 98/2 split bar.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "LiveActivityPreview.tsx"), "utf8");
const pageSrc = readFileSync(join(here, "..", "..", "app", "page.tsx"), "utf8");
const cssSrc = readFileSync(join(here, "..", "..", "app", "globals.css"), "utf8");

const ALLOWED_ENDPOINTS = [
  "/api/activity/recent",
  "/api/landing/fresh",
  "/api/intros",
  "/api/townhall/chat/lobby",
];

describe("LiveActivityPreview (landing section)", () => {
  it("uses only the four existing endpoints — no new endpoint", () => {
    for (const ep of ALLOWED_ENDPOINTS) {
      expect(src, `missing endpoint ${ep}`).toContain(ep);
    }
    const found = [...src.matchAll(/"\/api\/[a-z0-9/._-]+"/gi)].map((m) =>
      m[0].slice(1, -1),
    );
    for (const ep of found) {
      expect(ALLOWED_ENDPOINTS, `unexpected endpoint ${ep}`).toContain(ep);
    }
  });

  it("never renders a raw 0x address — unresolvable rows are skipped", () => {
    expect(src).not.toContain("shortAddr");
    expect(src).not.toContain("slice(0, 6)");
    expect(src).not.toContain("slice(-4)");
    expect(src).toContain("tip.fromUsername && tip.toUsername");
  });

  it("labels self-tips with the activity.selfTip i18n key", () => {
    expect(src).toContain("activity.selfTip");
    expect(src).toContain("{name}");
  });

  it("shows the section heading from the landing.activityLabel key", () => {
    expect(src).toContain("landing.activityLabel");
  });

  it("returns null when every source is empty or errors", () => {
    expect(src).toContain("return null;");
  });

  it("re-reads every 60s while visible, skipping hidden ticks", () => {
    expect(src).toContain("60_000");
    expect(src).toContain("document.hidden");
  });

  it("is mounted on the landing page between the hero and the pulse", () => {
    expect(pageSrc).toContain("<LiveActivityPreview />");
    const ctaIdx = pageSrc.indexOf("<BuildCtaButton />");
    const previewIdx = pageSrc.indexOf("<LiveActivityPreview />");
    const barIdx = pageSrc.indexOf("vs-split-bar");
    const pulseIdx = pageSrc.indexOf("<ChainPulseStats />");
    expect(ctaIdx).toBeGreaterThanOrEqual(0);
    expect(previewIdx).toBeGreaterThan(ctaIdx);
    expect(barIdx).toBeGreaterThan(previewIdx);
    expect(pulseIdx).toBeGreaterThan(barIdx);
  });

  it("split bar uses the site's gold + teal vars, no new palette", () => {
    expect(pageSrc).toContain("vs-split-bar");
    expect(pageSrc).toContain('aria-hidden="true"');
    expect(pageSrc).toContain("landing.splitExplain");
    const barIdx = cssSrc.indexOf(".vs-split-bar");
    expect(barIdx).toBeGreaterThanOrEqual(0);
    // Scope to the bar rules only (up to the next section divider) so
    // unrelated CSS below — e.g. a "violet border" comment on the card
    // rules — cannot trip this assertion.
    const dividerIdx = cssSrc.indexOf(
      "/* ------------------------------------------------------------------ */",
      barIdx,
    );
    expect(dividerIdx).toBeGreaterThan(barIdx);
    const barCss = cssSrc.slice(barIdx, dividerIdx);
    expect(barCss).toContain("var(--vs-gold-strong)");
    expect(barCss).toContain("var(--vs-status-working)");
    expect(barCss).not.toMatch(/violet|purple|cyan/i);
  });
});
