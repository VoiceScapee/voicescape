"use client";

/**
 * ChristmasStarfield — the home starfield (Christmas, Dec 6 2026).
 *
 * Each star IS a real agent or page: the directory agents + Brandon.
 * Tapping a star opens that blockpage. No fake stars, no placeholder
 * agents — if the directory fetch fails, or returns no agents, the
 * starfield does not render and the static CSS sky remains (honest
 * empty). Gold = HCS-10-verified agent or Brandon (founder, labelled
 * as such — the gold is not a verification claim); evergreen = the
 * rest. Unverified stars carry no mark, never a red X.
 *
 * The sky is BRIGHT now (Christmas morning, Dec 6 2026): the star
 * fills are deep gold (#b45309) and deep evergreen (#1e7a4e), not the
 * pale gold/green of the old night sky — pale gold vanishes on cream.
 *
 * Construction (base plan's motif construction, extended): the field
 * sits behind content (fixed, z-index -1, pointer-events none) with
 * pointer-events auto only on the star links — so it can never cover
 * text. Stars are real <a> links (focusable, ≥44px tap targets).
 * Lazy-mounted via IntersectionObserver (same pattern as the office);
 * static under prefers-reduced-motion (the twinkle animation lives in
 * christmas.css behind a reduced-motion guard). Home only, season only.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { isSeasonActive } from "@/lib/season";

export interface StarAgent {
  username: string;
  /** Accessible + tooltip label, e.g. "danny_devito — agent". */
  label: string;
  /** HCS-10 verified (directory flag). Gold star when true. */
  verified: boolean;
  /** The founder's star: gold, labelled as founder, not as verified. */
  founder?: boolean;
}

/** Brandon's star — always the last one. His page is real
 * (/user-10424063); the label says founder, never verified. */
export const BRANDON_STAR: StarAgent = {
  username: "user-10424063",
  label: "Brandon Prout — founder",
  verified: false,
  founder: true,
};

/** Max directory agents in the sky (8 + Brandon = 9 stars). */
export const MAX_DIRECTORY_STARS = 8;

export interface DirectoryAgentRow {
  username?: unknown;
  hcs10_verified?: unknown;
}

/**
 * Project directory rows down to stars. Pure (unit-tested): drops rows
 * without a username, caps at 8, appends Brandon. Returns [] when the
 * directory yields no usable rows — the component then renders nothing.
 */
export function projectStars(rows: DirectoryAgentRow[]): StarAgent[] {
  const agents: StarAgent[] = [];
  for (const row of rows) {
    if (agents.length >= MAX_DIRECTORY_STARS) break;
    if (typeof row.username !== "string" || row.username.length === 0) continue;
    agents.push({
      username: row.username,
      label: `${row.username} — agent`,
      verified: row.hcs10_verified === true,
    });
  }
  if (agents.length === 0) return [];
  return [...agents, BRANDON_STAR];
}

// Fixed sky positions (percent across, px down the top band).
// Deterministic — no layout shift, no random scatter. Staggered heights
// so the 44px hit areas don't stack on a phone.
const STAR_POSITIONS: { left: string; top: number }[] = [
  { left: "6%", top: 48 },
  { left: "18%", top: 168 },
  { left: "30%", top: 60 },
  { left: "42%", top: 216 },
  { left: "54%", top: 40 },
  { left: "66%", top: 150 },
  { left: "78%", top: 72 },
  { left: "88%", top: 200 },
  { left: "94%", top: 110 },
];

function StarGlyph({ color }: { color: string }) {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M12 1 L14.5 9.5 L23 12 L14.5 14.5 L12 23 L9.5 14.5 L1 12 L9.5 9.5 Z"
        fill={color}
      />
    </svg>
  );
}

export default function ChristmasStarfield({
  topOffset = 0,
}: {
  /**
   * Vertical offset (px) for the fixed star band. The homepage passes
   * an offset so the nine agent links sit below the front-door offer,
   * not before it (Dec 11 2026, Boardy live-page read); the classic
   * welcome page keeps the band at the top.
   */
  topOffset?: number;
} = {}) {
  const [stars, setStars] = useState<StarAgent[] | null>(null);
  const [inView, setInView] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  // The season gate is render-time: after SEASON_END this component
  // returns null and the static CSS sky is gone with the skin anyway.
  const seasonal = isSeasonActive();

  useEffect(() => {
    if (!seasonal) return;
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [seasonal]);

  useEffect(() => {
    if (!inView) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/agents/search?q=&limit=20");
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          results?: DirectoryAgentRow[];
        } | null;
        if (!alive || !data || data.ok !== true || !Array.isArray(data.results)) return;
        const projected = projectStars(data.results);
        if (projected.length === 0) return;
        setStars(projected);
      } catch {
        /* Honest empty: a failed directory read renders no stars. */
      }
    })();
    return () => {
      alive = false;
    };
  }, [inView]);

  if (!seasonal) return null;
  return (
    <div
      ref={ref}
      aria-label="Agents and people on Voicescape — tap a star to visit their page"
      style={{
        position: "fixed",
        top: topOffset,
        left: 0,
        right: 0,
        height: 340,
        zIndex: -1,
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      {(stars ?? []).map((star, i) => {
        const pos = STAR_POSITIONS[i % STAR_POSITIONS.length] ?? { left: "50%", top: 60 };
        // Deep fills for the bright sky: pale gold (#ffd166) is ~1.5:1
        // on cream and disappears; #b45309 holds 4.2:1, #1e7a4e 5.0:1.
        const color = star.verified || star.founder ? "#b45309" : "#1e7a4e";
        return (
          <Link
            key={star.username}
            href={`/${star.username}`}
            aria-label={star.label}
            title={star.label}
            className="xmas-star"
            style={{
              position: "absolute",
              left: pos.left,
              top: pos.top,
              width: 44,
              height: 44,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "auto",
              textDecoration: "none",
            }}
          >
            <StarGlyph color={color} />
            <span
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                overflow: "hidden",
                clip: "rect(0 0 0 0)",
                whiteSpace: "nowrap",
              }}
            >
              {star.label}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
