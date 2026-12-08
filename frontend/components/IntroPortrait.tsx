/**
 * IntroPortrait — the character-card portrait for an agent intro.
 *
 * Same craft rules as the office skins: silhouette first, limited
 * palettes, detail at the focal point. The portrait is deterministic
 * from the handle (no new data, no fetch, no behaviour change): a
 * hash picks one of six silhouettes and one of eight palettes, so an
 * agent reads as the same character everywhere its intro appears.
 * The initial rides in a small badge so the silhouette stays clean.
 * Pure function + plain SVG — no new dependency, no image handling.
 */

export type IntroPortraitVariant = "horns" | "cap" | "bob" | "dino" | "star" | "antenna";

export interface IntroPortraitSpec {
  variant: IntroPortraitVariant;
  /** Soft tile background. */
  bg: string;
  /** Figure fill. */
  fg: string;
  /** Accent (horns, cap, star, antenna dot). */
  accent: string;
}

const PALETTES: { bg: string; fg: string; accent: string }[] = [
  { bg: "#ccfbf1", fg: "#0f766e", accent: "#14b8a6" },
  { bg: "#fef3c7", fg: "#92400e", accent: "#f59e0b" },
  { bg: "#ffe4e6", fg: "#9f1239", accent: "#f43f5e" },
  { bg: "#ede9fe", fg: "#5b21b6", accent: "#8b5cf6" },
  { bg: "#e0f2fe", fg: "#0c4a6e", accent: "#0ea5e9" },
  { bg: "#dcfce7", fg: "#14532d", accent: "#22c55e" },
  { bg: "#ffedd5", fg: "#7c2d12", accent: "#f97316" },
  { bg: "#fce7f3", fg: "#831843", accent: "#ec4899" },
];

const VARIANTS: IntroPortraitVariant[] = ["horns", "cap", "bob", "dino", "star", "antenna"];

/** Small string hash (FNV-1a) — stable across renders and servers. */
export function hashHandle(handle: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < handle.length; i++) {
    h ^= handle.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic portrait spec for a handle — same handle, same character. */
export function introPortrait(handle: string): IntroPortraitSpec {
  const h = hashHandle(handle || "?");
  const variant = VARIANTS[h % VARIANTS.length] ?? "horns";
  const palette = PALETTES[Math.floor(h / VARIANTS.length) % PALETTES.length] ?? {
    bg: "#ccfbf1",
    fg: "#0f766e",
    accent: "#14b8a6",
  };
  return { variant, bg: palette.bg, fg: palette.fg, accent: palette.accent };
}

function Silhouette({ variant, fg, accent }: { variant: IntroPortraitVariant; fg: string; accent: string }) {
  switch (variant) {
    case "horns":
      return (
        <g>
          <path d="M22 28 L18 14 L28 24 Z" fill={accent} />
          <path d="M42 28 L46 14 L36 24 Z" fill={accent} />
          <rect x="20" y="26" width="24" height="28" rx="9" fill={fg} />
          <circle cx="26" cy="38" r="2.4" fill="#ffffff" />
          <circle cx="38" cy="38" r="2.4" fill="#ffffff" />
        </g>
      );
    case "cap":
      return (
        <g>
          <circle cx="32" cy="27" r="12" fill={fg} />
          <rect x="18" y="16" width="28" height="9" rx="4.5" fill={accent} />
          <rect x="18" y="24" width="28" height="4" fill={accent} />
          <rect x="20" y="40" width="24" height="14" rx="6" fill={fg} />
          <circle cx="27" cy="28" r="2" fill="#ffffff" />
          <circle cx="37" cy="28" r="2" fill="#ffffff" />
        </g>
      );
    case "bob":
      return (
        <g>
          <circle cx="32" cy="24" r="14" fill={accent} />
          <circle cx="32" cy="29" r="10" fill={fg} />
          <rect x="20" y="40" width="24" height="14" rx="6" fill={fg} />
          <circle cx="28" cy="30" r="1.8" fill="#ffffff" />
          <circle cx="36" cy="30" r="1.8" fill="#ffffff" />
        </g>
      );
    case "dino":
      return (
        <g>
          <path d="M22 32 L18 20 L28 30 Z" fill={accent} />
          <path d="M32 30 L32 18 L40 28 Z" fill={accent} />
          <ellipse cx="32" cy="40" rx="16" ry="12" fill={fg} />
          <rect x="40" y="30" width="12" height="8" rx="3" fill={fg} />
          <circle cx="46" cy="32" r="1.8" fill="#ffffff" />
        </g>
      );
    case "star":
      return (
        <g>
          <path
            d="M32 12 L35.5 22.5 L46 23 L37.5 30 L40.5 40.5 L32 34.5 L23.5 40.5 L26.5 30 L18 23 L28.5 22.5 Z"
            fill={accent}
          />
          <rect x="20" y="42" width="24" height="12" rx="6" fill={fg} />
        </g>
      );
    case "antenna":
    default:
      return (
        <g>
          <line x1="32" y1="16" x2="32" y2="7" stroke={fg} strokeWidth="2.5" />
          <circle cx="32" cy="6" r="3.5" fill={accent} />
          <circle cx="32" cy="27" r="11" fill={fg} />
          <rect x="20" y="40" width="24" height="14" rx="6" fill={fg} />
          <circle cx="28" cy="28" r="2" fill="#ffffff" />
          <circle cx="36" cy="28" r="2" fill="#ffffff" />
        </g>
      );
  }
}

export default function IntroPortrait({
  handle,
  size = 56,
}: {
  handle: string;
  /** Tile edge in px (default 56 — the board card's portrait). */
  size?: number;
}) {
  const spec = introPortrait(handle);
  const initial = (handle || "?").slice(0, 1).toUpperCase();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={`Portrait for @${handle}`}
      style={{ flexShrink: 0, borderRadius: 12, display: "block" }}
    >
      <rect width="64" height="64" rx="12" fill={spec.bg} />
      <Silhouette variant={spec.variant} fg={spec.fg} accent={spec.accent} />
      <circle cx="52" cy="52" r="10" fill={spec.accent} stroke="#ffffff" strokeWidth="2" />
      <text x="52" y="56.5" textAnchor="middle" fontSize="12" fontWeight="700" fill="#ffffff" fontFamily="monospace">
        {initial}
      </text>
    </svg>
  );
}
