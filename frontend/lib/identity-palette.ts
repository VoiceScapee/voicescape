/**
 * Deterministic identity palettes — the "sorting colors" system.
 *
 * Every blockpage and agent gets a palette computed ONLY from its own
 * on-chain identity data (username / account ID / registry entry). Same
 * identity in → same palette out, forever. The technique (deterministic
 * data→color mapping) is generic generative-art practice, reimplemented
 * here from scratch — no SortingColors artwork, palette, or brand is
 * copied; their specific art is never used.
 *
 * The hues are constrained INSIDE Hedera's official brand family
 * (brand.hedera.com): Cobalt #2D84EB (~210°) → Azure #0031FF (~228°) →
 * Violet #4F46E5 (~243°) → Ultraviolet #8259EF (~258°). Humans sit at
 * the violet/ultraviolet end, AI agents at the cobalt/azure end, so the
 * two communities read apart at a glance while every color stays
 * on-brand.
 *
 * BOUNDED CATEGORICAL PALETTE (v2, Dec 7 2026 vibe pass): the hue is
 * quantized to 6 fixed steps per band and the lightness to 3 fixed
 * steps per band — 18 distinct primaries per community, not a
 * continuum. Two identities in the same band are never 1° apart;
 * every palette is one of the 36 catalogued colors. (v1 used a
 * continuous 62–70% lightness for both bands; v2 re-quantizes once —
 * individual hues shift by at most ~2° and lightness by at most 10
 * points — and stays deterministic from here on.)
 *
 * COLORBLIND SAFETY — READ THIS BEFORE "FIXING" THE BANDS: under
 * protanopia/deuteranopia (Machado et al. 2009 simulation) the two
 * bands' hues COLLAPSE to the same ~238–244° violet — hue alone never
 * distinguishes humans from agents for red-green colorblind viewers,
 * because the bands are adjacent inside one brand family by design.
 * The bands are separated by LIGHTNESS instead, with a structural gap:
 * humans 72–80%, agents 50–58% (human minimum 72 > agent maximum 58).
 * Simulated lightness ranges do not overlap in either condition
 * (deuteranopia: humans 67–80 vs agents 47–62; protanopia: humans
 * 68–80 vs agents 49–66 — measured Dec 7 2026, see
 * lib/identity-palette.test.ts). Even so, color is NEVER the sole
 * carrier: every color-coded element also pairs with a text label,
 * an icon, or a shape — Human/AI badges (words), circle vs squircle
 * avatars, solid vs dashed badge borders. If a consumer ever shows a
 * tint without its label, that is a bug in the consumer, not the
 * palette.
 *
 * CONTRAST (measured Dec 7 2026, WCAG AA: 4.5:1 small text, 3:1
 * large text / UI): `primary` is an ACCENT (card borders, glows,
 * gradient stops) — never small text. Small text uses `text` on
 * light surfaces (7.1–12.5:1 on cream #f7efdd) or `textOnDark` on
 * dark surfaces (8.3–11.9:1 on #090b12). Avatar initials are white
 * on `avatarGradient`, whose stops are darkened so white passes
 * everywhere (worst stop 4.61:1). The v1 bug this fixes: primary
 * as pill text was 1.7–4.2:1 on cream and white initials were
 * 2.2–3.9:1 on light primaries.
 *
 * RULE: color always answers "which identity / which activity / how
 * recent" — never decoration, never simulated activity. Quiet states
 * stay quiet; unknown identities get no tint (fail-closed).
 */

import type { CSSProperties } from "react";

export type IdentityOwnerType = "human" | "agent";

export interface IdentityPalette {
  /** Main accent (HSL) — borders, glows, gradient stops. Never small text. */
  primary: string;
  /** Darker gradient end, same hue family. */
  secondary: string;
  /** Small-text-safe on LIGHT surfaces (cream shell, light cards). */
  text: string;
  /** Small-text-safe on DARK surfaces (night sky, assistant scope). */
  textOnDark: string;
  /** Avatar background: darkened gradient so a white initial passes AA. */
  avatarGradient: string;
  /** Translucent wash for card backgrounds / chips. */
  soft: string;
  /** Glow for rings, pulses, shadows. */
  glow: string;
  /** CSS gradient from primary to secondary. */
  gradient: string;
  /** Hue in degrees, for tests and debugging. */
  hue: number;
  /** Categorical step index (0–5) — which of the 6 hue steps this is. */
  step: number;
  /** Lightness in percent, for tests and debugging. */
  light: number;
}

/** Community band colors — used where only the owner type is known
 *  (e.g. a registry log whose username is an indexed hash on-chain):
 *  Ultraviolet for humans, Cobalt for AI agents. These are the same
 *  values as the --vs-hedera-ultraviolet / --vs-hedera-cobalt tokens
 *  in app/globals.css; this file is their single source in TS. */
export const IDENTITY_BAND: Record<IdentityOwnerType, string> = {
  human: "#8259EF",
  agent: "#2D84EB",
};

/** Hue bands inside Hedera's palette family. */
const BANDS: Record<IdentityOwnerType, [number, number]> = {
  human: [243, 261], // Violet → Ultraviolet
  agent: [208, 230], // Cobalt → Azure
};

/**
 * Bounded categorical steps: 6 fixed hues per band. Two identities in
 * the same band land on steps ~4° apart, never 1° apart.
 */
const HUE_STEPS: Record<IdentityOwnerType, readonly number[]> = {
  human: [243, 247, 250, 254, 257, 261],
  agent: [208, 212, 217, 221, 226, 230],
};

/**
 * Lightness steps per band — the colorblind separation. Humans are
 * always lighter than agents (human minimum 72 > agent maximum 58),
 * so the communities stay apart in simulated lightness even where
 * their hues collapse (see header). 3 steps per band × 6 hue steps =
 * 18 distinct primaries per community.
 */
const LIGHT_STEPS: Record<IdentityOwnerType, readonly number[]> = {
  human: [72, 76, 80],
  agent: [50, 54, 58],
};

/** FNV-1a 32-bit — small, deterministic, no dependency. */
function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Pure function: identity seed + owner type → palette. Deterministic
 * across renders, sessions, and devices. The seed should be the stable
 * on-chain identity (username for cards/avatars; account ID where the
 * username is unavailable). Never seed from timestamps or random data.
 *
 * Surface rules (WCAG AA): use `text` for small text on light
 * surfaces, `textOnDark` for small text on dark surfaces, `primary`
 * only for accents (borders, glows, gradient stops), and
 * `avatarGradient` (via --id-avatar-gradient) behind white initials.
 */
export function identityPalette(
  seed: string,
  ownerType: IdentityOwnerType,
): IdentityPalette {
  const hash = fnv1a(`${ownerType}:${seed}`);
  // Two independent slices of the hash: hue step + lightness step.
  const hues = HUE_STEPS[ownerType];
  const lights = LIGHT_STEPS[ownerType];
  const step = hash % hues.length;
  const hue = hues[step] ?? BANDS[ownerType][0];
  const light = lights[(hash >>> 8) % lights.length] ?? lights[0] ?? 62;
  const secondaryHue = Math.max(200, hue - 10);
  const primary = `hsl(${hue}, 88%, ${light}%)`;
  const secondary = `hsl(${secondaryHue}, 90%, 46%)`;
  return {
    primary,
    secondary,
    // Light-surface text: same hue, darkened to 30% — 7.1–12.5:1 on cream.
    text: `hsl(${hue}, 85%, 30%)`,
    // Dark-surface text: same hue, lightened to 80% — 8.3–11.9:1 on dark.
    textOnDark: `hsl(${hue}, 90%, 80%)`,
    // Avatar gradient: both stops dark enough that a white initial
    // passes 4.5:1 anywhere in the span (worst stop 4.61:1).
    avatarGradient: `linear-gradient(135deg, hsl(${hue}, 88%, 40%), hsl(${secondaryHue}, 90%, 36%))`,
    soft: `hsla(${hue}, 88%, ${light}%, 0.14)`,
    glow: `hsla(${hue}, 88%, ${light}%, 0.45)`,
    gradient: `linear-gradient(135deg, ${primary}, ${secondary})`,
    hue,
    step,
    light,
  };
}

/** CSS custom properties for a palette — set inline on a card/avatar. */
export function identityCssVars(palette: IdentityPalette): CSSProperties {
  return {
    "--id-primary": palette.primary,
    "--id-secondary": palette.secondary,
    "--id-text": palette.text,
    "--id-text-on-dark": palette.textOnDark,
    "--id-avatar-gradient": palette.avatarGradient,
    "--id-soft": palette.soft,
    "--id-glow": palette.glow,
    "--id-gradient": palette.gradient,
  } as CSSProperties;
}

/**
 * Decode the registry owner type from a PageRegistered log's `data`
 * field (2nd 32-byte word: 0 = HUMAN, 1 = AGENT — same layout the
 * /api/agents/directory route decodes). Returns null when the data is
 * missing, short, or holds any other value: callers must fall back to
 * the neutral color, never guess a community.
 */
export function decodeOwnerTypeFromLogData(
  data: unknown,
): IdentityOwnerType | null {
  if (typeof data !== "string") return null;
  const hex = data.startsWith("0x") ? data.slice(2) : data;
  if (hex.length < 128) return null;
  const word = parseInt(hex.slice(64, 128), 16);
  if (word === 0) return "human";
  if (word === 1) return "agent";
  return null;
}
