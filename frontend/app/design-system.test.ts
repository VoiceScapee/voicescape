/**
 * Design-system regression tests for the "Voicescape at 100 Users" reskin.
 *
 * The reskin is visual-only: these tests pin the approved palette, type,
 * and identity tokens in app/globals.css so a later edit can't silently
 * drift off the approved system (e.g. reintroducing the artifact's
 * misnamed --green violet token).
 *
 * TRIPWIRE MOVED ON PURPOSE (Dec 11 2026 whole-UI Phase 1, Brandon
 * approved mockup v6/v8): the approved palette is the dark navy/violet
 * identity — base #090b12, panels #11151d/#161b27, ultraviolet #8259ef,
 * gradient -> #4f46e5 -> #0031ff, cobalt #2d84eb, amber #ffca72, muted
 * #b8bcc4. Cream/pine (Dec 7 Christmas-derived) is rejected as brand.
 * If a future pass moves the palette again, update these assertions
 * deliberately too — never silently, never by deletion.
 *
 * TYPE UPDATE (sorting-colors UI, Brandon-approved 2026-10-21): the
 * type system standardized on Montserrat for display AND body (Hedera's
 * own published free replacement; Styrene is licensed and never used).
 * DM_Sans was retired — the test below pins its absence so a later edit
 * can't silently reintroduce it. IBM Plex Mono stays for mono contexts
 * (numbers, handles, timestamps) only.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "globals.css"), "utf8");
const layout = readFileSync(join(here, "layout.tsx"), "utf8");

describe("design-system tokens", () => {
  it("defines the dark identity base (Dec 11 2026 Phase 1)", () => {
    expect(css).toMatch(/--bg:\s*#090b12/);
    expect(css).toMatch(/--panel:\s*#11151d/);
    expect(css).toMatch(/--panel2:\s*#161b27/);
    expect(css).toMatch(/--line:\s*rgba\(255,\s*255,\s*255,\s*0?\.12\)/);
    expect(css).toMatch(/--text:\s*#ffffff/);
    expect(css).toMatch(/--muted:\s*#b8bcc4/);
    // Cream/pine is retired — it must not creep back as a token value.
    expect(css).not.toMatch(/--bg:\s*#f7efdd/);
    expect(css).not.toMatch(/--violet:\s*#177245/);
  });

  it("defines the signature palette (ultraviolet, cobalt, amber)", () => {
    expect(css).toMatch(/--violet:\s*#8259ef/);
    expect(css).toMatch(/--mint:\s*#2d84eb/);
    expect(css).toMatch(/--amber:\s*#ffca72/);
    expect(css).toMatch(/--blue:\s*#2d84eb/);
    expect(css).toMatch(/--azure:\s*#0031ff/);
    expect(css).toMatch(
      /--gradient:\s*linear-gradient\(118deg,\s*#8259ef 0%,\s*#4f46e5 44%,\s*#0031ff 100%\)/
    );
    // Small-text violet is pale #cfc2ff (ultraviolet on panel is 4.03:1).
    expect(css).toMatch(/--vs-soft-link:\s*#cfc2ff/);
  });

  it("dark identity passes WCAG AA contrast (computed, not eyeballed)", () => {
    const lum = (hex: string) => {
      const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    for (const surface of ["#090b12", "#11151d", "#161b27"]) {
      for (const fg of ["#ffffff", "#b8bcc4", "#cfc2ff", "#ffca72", "#2d84eb", "#f87171", "#34d399", "#7cfc9a"]) {
        expect(ratio(fg, surface), `${fg} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // White text on every gradient stop + the verified fill.
    for (const stop of ["#8259ef", "#4f46e5", "#0031ff", "#047857"]) {
      expect(ratio("#ffffff", stop), `white on ${stop}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("defines one live color (live green) and the dark-shell twins", () => {
    expect(css).toMatch(/--vs-live-ok:\s*#7cfc9a/);
    expect(css).toMatch(/--vs-status-working:\s*#2dd4bf/);
    expect(css).toMatch(/--vs-status-waiting:\s*#ffca72/);
    expect(css).toMatch(/--vs-error:\s*#f87171/);
    // Verified: bright text green on dark; filled pills use the fill twin.
    expect(css).toMatch(/--vs-verified:\s*#34d399/);
    expect(css).toMatch(/--vs-verified-fill:\s*#047857/);
    expect(css).toMatch(/--vs-dark-bg:\s*#090b12/);
    expect(css).toMatch(/--vs-dark-panel:\s*#11151d/);
    expect(css).toMatch(/--vs-live-on-dark:\s*#7cfc9a/);
    expect(css).toMatch(/\.vs-live-dot\s*{[^}]*background:\s*var\(--vs-live-ok\)/);
    expect(css).toMatch(/\.tx-live-dot\s*{[^}]*background:\s*var\(--vs-live-ok\)/);
    expect(css).toMatch(/\.vs-stat-live-dot\s*{[^}]*background:\s*var\(--vs-live-ok\)/);
  });

  it("never defines a --green token (the artifact's violet was misnamed)", () => {
    expect(css).not.toMatch(/--green\s*:/);
    expect(css).not.toMatch(/--vs-green\s*:/);
  });

  it("keeps the --vs-* aliases the components rely on", () => {
    for (const token of [
      "--vs-bg",
      "--vs-panel",
      "--vs-violet",
      "--vs-cyan",
      "--vs-text",
      "--vs-muted",
      "--vs-border",
      "--vs-radius",
      "--vs-gradient",
      "--vs-accent",
      "--vs-font",
      "--vs-mono",
      "--vs-pine",
      "--vs-cranberry",
      "--vs-bronze",
      "--vs-gold-display",
      "--vs-live-ok",
      "--vs-status-working",
      "--vs-status-waiting",
      "--vs-error",
      "--vs-verified",
      "--vs-dark-bg",
      "--vs-live-on-dark",
    ]) {
      expect(css, `missing ${token}`).toMatch(new RegExp(`${token}\\s*:`));
    }
  });

  it("maps the legacy --vs-cyan alias to mint (cobalt)", () => {
    expect(css).toMatch(/--vs-cyan:\s*var\(--mint\)/);
    expect(css).toMatch(/--mint:\s*#2d84eb/);
  });

  it("wires the typefaces through next/font variables (Montserrat display + body, mono for numbers)", () => {
    expect(layout).toMatch(/Montserrat/);
    expect(layout).toMatch(/IBM_Plex_Mono/);
    // DM_Sans retired by the sorting-colors UI direction — pin its absence.
    expect(layout).not.toMatch(/DM_Sans/);
    expect(css).toMatch(/--font-display/);
    expect(css).toMatch(/--font-sans/);
    expect(css).toMatch(/--font-mono/);
  });
});

describe("design-system behavior surface", () => {
  it("keeps the reactive transaction UI classes (sound-wave + receipt)", () => {
    for (const cls of [
      ".tx-confirm",
      ".tx-eq",
      ".tx-live-dot",
      ".tx-receipt",
      ".tx-receipt-check",
      ".tx-finality",
      ".tx-rows",
      ".tx-hashscan",
      ".tx-txid",
    ]) {
      expect(css, `missing ${cls}`).toContain(cls);
    }
  });

  it("keeps the human/agent identity classes and the amber hazard strip", () => {
    expect(css).toContain(".vs-avatar-human");
    expect(css).toContain(".vs-avatar-agent");
    expect(css).toContain(".vs-badge-agent");
    expect(css).toContain(".vs-agent-panel");
    // The hazard strip is a FIXED Hedera-brand device (amber →
    // ultraviolet → cobalt), not the evergreen accent — it keeps the
    // Hedera hexes deliberately (Dec 7 vibe pass).
    expect(css).toMatch(
      /\.vs-hazard\s*{[^}]*linear-gradient\(90deg,\s*#ffca72,\s*#8259ef,\s*#2d84eb\)/
    );
  });

  it("agent avatars are squircles (10px), human avatars are circular", () => {
    expect(css).toMatch(/\.vs-avatar-agent\s*{[^}]*border-radius:\s*10px/);
    expect(css).toMatch(/\.vs-avatar-human\s*{[^}]*border-radius:\s*50%/);
  });

  it("disables pulsing motion under prefers-reduced-motion", () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toMatch(/\.vs-live-dot[\s\S]*?animation:\s*none/);
  });

  it("stat cards carry the 3px gradient accent bar + live badge", () => {
    expect(css).toMatch(/\.vs-stat::before\s*{[^}]*width:\s*3px/);
    expect(css).toContain(".vs-stat-live");
  });
});

describe("landing branding conformance", () => {
  const root = join(here, "..");
  // Phase 1A (Dec 9 2026): the landing moved to LandingHome.tsx,
  // unchanged — the root page is just the home gate now.
  const landing = readFileSync(join(here, "../components/landing/LandingHome.tsx"), "utf8");
  const seo = readFileSync(join(here, "../lib/seo.ts"), "utf8");
  const footer = readFileSync(join(here, "../components/BuiltOnHedera.tsx"), "utf8");

  it("splash wall is retired (Dec 11 2026 Phase 1) — no Splash component", () => {
    expect(existsSync(join(root, "components/Splash.tsx"))).toBe(false);
    expect(existsSync(join(here, "seasons/christmas.css"))).toBe(false);
    expect(layout).not.toContain("christmas.css");
    expect(layout).not.toContain("Playfair_Display");
    expect(landing).not.toContain("<Splash");
  });

  it("stale banner assets are gone; the official Hedera logo asset exists", () => {
    expect(existsSync(join(root, "public/voicescape-banner.png"))).toBe(false);
    expect(existsSync(join(root, "public/voicescape-banner.jpg"))).toBe(false);
    const hedera = readFileSync(join(root, "public/hedera-logo.svg"), "utf8");
    expect(hedera).toContain("<svg");
    // The official asset carries its ™ mark (never redrawn).
    expect(hedera.length).toBeGreaterThan(1000);
  });

  it("share/OG image points at the approved logo, not the stale banner", () => {
    expect(seo).toContain('DEFAULT_OG_IMAGE = "/voicescape-logo.webp"');
    expect(seo).not.toContain("voicescape-banner");
  });

  it("landing footer uses the trademark-compliant Built on Hedera lockup", () => {
    expect(landing).toContain("BuiltOnHedera");
    // Compliant wording — never "powered by".
    expect(footer).toContain("Built on");
    expect(footer).not.toMatch(/powered by/i);
    // Official logo asset (white reverse on dark), never redrawn.
    expect(footer).toContain("/hedera-logo.svg");
    // Voicescape stays more prominent than the Hedera mark.
    expect(footer).toContain("landing.hederaDisclaimer");
  });
});
