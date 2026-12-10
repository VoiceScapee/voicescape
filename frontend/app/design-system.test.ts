/**
 * Design-system regression tests for the "Voicescape at 100 Users" reskin.
 *
 * The reskin is visual-only: these tests pin the approved palette, type,
 * and identity tokens in app/globals.css so a later edit can't silently
 * drift off the approved system (e.g. reintroducing the artifact's
 * misnamed --green violet token).
 *
 * TRIPWIRE MOVED ON PURPOSE (Dec 7 2026 vibe pass, Brandon's call):
 * the approved palette is now the evergreen warm commons — cream base,
 * pine accent, cranberry secondary, bronze the only gold for small text
 * (the Christmas golden-age warmth carried forward WITHOUT the seasonal
 * decorations). The old near-black navy / violet values below were the
 * pre-pass tripwire; they were updated deliberately in this same pass,
 * not drifted. If a future pass moves the palette again, update these
 * assertions deliberately too — never silently, never by deletion.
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
  it("defines the approved warm-commons cream page base (evergreen, Dec 7 vibe pass)", () => {
    expect(css).toMatch(/--bg:\s*#f7efdd/);
    expect(css).toMatch(/--panel:\s*#fffdf8/);
    expect(css).toMatch(/--panel2:\s*#f6ead2/);
    expect(css).toMatch(/--line:\s*rgba\(23,\s*48,\s*31,\s*0?\.16\)/);
    expect(css).toMatch(/--text:\s*#17301f/);
    expect(css).toMatch(/--muted:\s*#6b5d4f/);
  });

  it("defines the signature palette (pine accent, deep gold-brown, cranberry secondary)", () => {
    // --violet is a legacy token NAME: it now holds pine, the accent
    // role. --mint now holds the deep gold-brown. The names lie; the
    // values are the evergreen palette.
    expect(css).toMatch(/--violet:\s*#177245/);
    expect(css).toMatch(/--mint:\s*#92400e/);
    expect(css).toMatch(/--amber:\s*#b45309/);
    expect(css).toMatch(/--blue:\s*#1d4ed8/);
    expect(css).toMatch(/--azure:\s*#0031ff/);
    expect(css).toMatch(
      /--gradient:\s*linear-gradient\(118deg,\s*#14532d 0%,\s*#8c2434 44%,\s*#92400e 100%\)/
    );
  });

  it("defines the evergreen depth tokens (warm commons, Dec 7 vibe pass)", () => {
    expect(css).toMatch(/--vs-burgundy:\s*#7a1f2b/);
    expect(css).toMatch(/--vs-bronze:\s*#755a1d/);
    expect(css).toMatch(/--vs-candle:\s*#ffd97a/);
    expect(css).toMatch(/--vs-gold-display:\s*#c9a24b/);
    expect(css).toMatch(/--vs-gold-antique:\s*#d4af37/);
    expect(css).toMatch(/--vs-pine:\s*#177245/);
    expect(css).toMatch(/--vs-cranberry:\s*#8c2434/);
    // Antique gold / candle glow are display/ornament only — never body
    // copy on cream (fails AA). No `color:` rule may use them.
    expect(css).not.toMatch(/color:\s*#c9a24b/);
    expect(css).not.toMatch(/color:\s*#d4af37/);
    expect(css).not.toMatch(/color:\s*#ffd97a/);
  });

  it("defines one live color (deep green) and the dark-shell twins", () => {
    expect(css).toMatch(/--vs-live-ok:\s*#166534/);
    expect(css).toMatch(/--vs-status-working:\s*#0f766e/);
    expect(css).toMatch(/--vs-status-waiting:\s*#92400e/);
    // Error red that passes AA on cream (the old #f87171 was drawn for
    // the dark shell).
    expect(css).toMatch(/--vs-error:\s*#b91c1c/);
    // Verified green (Dec 7 vibe pass, worker 3): one token for every
    // "verified / on" mark. #047857 is 4.79:1 on cream; the old #10b981
    // literal was 2.22:1 on cream as text.
    expect(css).toMatch(/--vs-verified:\s*#047857/);
    // The old near-black shell survives only as distinct dark-surface
    // tokens — never overloaded onto the light tokens.
    expect(css).toMatch(/--vs-dark-bg:\s*#090b12/);
    expect(css).toMatch(/--vs-dark-panel:\s*#11151d/);
    expect(css).toMatch(/--vs-live-on-dark:\s*#7cfc9a/);
    // Every live dot reads the one live color.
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

  it("maps the legacy --vs-cyan alias to mint (not emerald)", () => {
    // Mint is now the warm deep-gold brown (#92400e), not the old mint
    // blue — the alias mapping is unchanged, the value moved with the
    // evergreen palette. Still never emerald.
    expect(css).toMatch(/--vs-cyan:\s*var\(--mint\)/);
    expect(css).not.toMatch(/#10b981|#34d399|#6ee7b7/);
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
  const splash = readFileSync(join(here, "../components/Splash.tsx"), "utf8");
  // Phase 1A (Dec 9 2026): the landing moved to LandingHome.tsx,
  // unchanged — the root page is just the home gate now.
  const landing = readFileSync(join(here, "../components/landing/LandingHome.tsx"), "utf8");
  const seo = readFileSync(join(here, "../lib/seo.ts"), "utf8");
  const footer = readFileSync(join(here, "../components/BuiltOnHedera.tsx"), "utf8");

  it("splash hero uses the approved voicescape-logo lockup (or its optimized splash variant), not the stale banner", () => {
    expect(splash).toMatch(/\/voicescape-logo(-splash)?\.webp/);
    expect(splash).not.toContain("voicescape-banner");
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
