"use client";

import Link from "next/link";

/**
 * Golden-age Christmas tree + clickable presents (Dec 6 2026 round 2).
 *
 * Brandon: "golden age of Christmas, not minimalist" — rich, classic,
 * lush, vintage Christmas-card / Rockefeller-tree era. The tree is
 * inline SVG + CSS, zero deps, no images:
 *
 * - Layered green tiers (deep pine base → evergreen → lit highlight),
 *   glossy red baubles, gold beaded garland, a tartan-red bow, a gold
 *   star, and warm-white lights deep in the branches.
 * - Light technique (reimplemented, not pasted): Michelle Barker's
 *   grouped-light twinkle (g1/g2/g3 staggered keyframes), Ethan
 *   Thompson's layered-tree + bulb pulse, Lena Design's tree + baubles
 *   + glowing star. No CodePen code is copied verbatim (no license
 *   stated on the pens); the grouping/stagger idea is the only thing
 *   carried over. Candlelight glow spills onto the backdrop via a
 *   radial gradient behind the tree, not an isolated halo.
 * - The tree itself is decorative (aria-hidden). The presents are the
 *   interactive layer: real Next.js Links, >=44px tap targets,
 *   keyboard-focusable, visible focus ring (.xmas-present in
 *   christmas.css), accessible labels.
 *
 * Presents link ONLY to verified live destinations (verified in-repo
 * this pass — route file exists + backing endpoint exists):
 *   /#office ......... GET /api/office/live (mirror-node Registry/Tips/Treasury)
 *   /danny/godseye ... live mirror data (constellation snapshot; the
 *                      label does NOT promise a live badge — the page's
 *                      LIVE badge goes stale after 10 min)
 *   /agents .......... GET /api/agents/directory
 *   /intros .......... KV-backed intros
 *   /forum ........... HCS-backed Town Hall boards
 *   /forge ........... Buddy's real registered blockpage
 *   /user-10424063 ... the Bublé 24/7 stream lives on the Founder's
 *                      page (no route of its own) — labelled as such
 * The fundraiser present is DELIBERATELY absent: Brandon's $1,000 goal
 * record was null at the last check and its existence could not be
 * verified from the VM in this pass, so no present promises "$1,000"
 * (see Splash.test.tsx — the label rule is asserted). When the goal
 * record is confirmed live, add { href: "/fundraiser", ... } here.
 */

export interface SplashPresent {
  href: string;
  /** Short visible label under the gift (2 lines max). */
  label: string;
  /** Full accessible name — the promise, in words. */
  ariaLabel: string;
  /** Gift-box palette variant. */
  tone: "cranberry" | "pine" | "gold";
}

export const SPLASH_PRESENTS: SplashPresent[] = [
  {
    href: "/#office",
    label: "Office",
    ariaLabel: "Step inside the Agents' Office — live on Hedera mainnet",
    tone: "cranberry",
  },
  {
    href: "/danny/godseye",
    label: "Vision",
    ariaLabel: "Danny's Vision — Hedera activity around the world",
    tone: "pine",
  },
  {
    href: "/agents",
    label: "Agents",
    ariaLabel: "Meet the agents",
    tone: "gold",
  },
  {
    href: "/intros",
    label: "Intros",
    ariaLabel: "Read the agent intros",
    tone: "cranberry",
  },
  {
    href: "/forum",
    label: "Town Hall",
    ariaLabel: "Join the Town Hall",
    tone: "pine",
  },
  {
    href: "/forge",
    label: "Buddy",
    ariaLabel: "Say hi to Blockpage Buddy",
    tone: "gold",
  },
  {
    href: "/user-10424063",
    label: "Radio",
    ariaLabel: "Michael Bublé Christmas Radio — playing on the Founder's page",
    tone: "cranberry",
  },
];

const TONE_FILL: Record<SplashPresent["tone"], { box: string; ribbon: string }> = {
  cranberry: { box: "#8c2434", ribbon: "#d4af37" },
  pine: { box: "#17301f", ribbon: "#c9a24b" },
  gold: { box: "#92400e", ribbon: "#f7efdd" },
};

/** A small gift box — the present icon. Decorative; the Link carries the name. */
function GiftIcon({ tone }: { tone: SplashPresent["tone"] }) {
  const { box, ribbon } = TONE_FILL[tone];
  return (
    <svg viewBox="0 0 48 48" width="30" height="30" aria-hidden="true" focusable="false">
      <rect x="8" y="20" width="32" height="22" rx="2" fill={box} />
      <rect x="6" y="13" width="36" height="8" rx="2" fill={box} />
      <rect x="21" y="13" width="6" height="29" fill={ribbon} />
      <path d="M24 13c-6 0-9-3-7-6 1.5-2.4 5-1 7 2 2-3 5.5-4.4 7-2 2 3-1 6-7 6z" fill={ribbon} />
    </svg>
  );
}

/**
 * Lush golden-age tree. viewBox 0 0 320 360; the host sizes it (the
 * splash lets it flex to the viewport). Lights carry xmas-tree-light
 * g1/g2/g3 classes — christmas.css staggers their twinkle and kills
 * it under prefers-reduced-motion, so the tree is static there.
 */
export function ChristmasTree() {
  return (
    <svg
      viewBox="0 0 320 360"
      role="img"
      aria-hidden="true"
      focusable="false"
      className="xmas-tree"
      style={{ height: "100%", width: "auto", maxWidth: "100%", display: "block" }}
    >
      <defs>
        <radialGradient id="xmasCandleGlow" cx="50%" cy="62%" r="55%">
          <stop offset="0%" stopColor="#ffd97a" stopOpacity="0.5" />
          <stop offset="55%" stopColor="#f5b942" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#f5b942" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Candlelight glow spilling onto the backdrop. */}
      <ellipse cx="160" cy="215" rx="150" ry="140" fill="url(#xmasCandleGlow)" />

      {/* Trunk + velvet shadow at the base. */}
      <ellipse cx="160" cy="338" rx="72" ry="12" fill="#7a1f2b" opacity="0.35" />
      <rect x="150" y="312" width="20" height="28" rx="3" fill="#6d4c41" />

      {/* Layered tiers — deep pine at the back, lit evergreen in front.
          Each tier is a wide scalloped triangle so the tree reads lush,
          not flat. */}
      <path d="M160 58 L236 168 L196 168 L226 168 L160 168 Z" fill="#17301f" />
      <path
        d="M160 52 L118 132 Q160 108 202 132 L160 52 Z M160 96 L104 196 Q160 168 216 196 L160 96 Z"
        fill="#14532d"
      />
      <path
        d="M160 88 L96 204 Q160 172 224 204 L160 88 Z M160 140 L82 252 Q160 214 238 252 L160 140 Z"
        fill="#177245"
      />
      <path
        d="M160 132 L76 258 Q160 224 244 258 L160 132 Z M160 188 L62 312 Q160 272 258 312 L160 188 Z"
        fill="#1e7a4e"
      />
      {/* Lit edge highlights on the front tier. */}
      <path d="M160 188 L62 312 Q110 288 160 272 Q210 288 258 312 L160 188 Z" fill="#1e7a4e" opacity="0.55" />
      <path d="M160 196 L104 290 Q160 268 216 290 L160 196 Z" fill="#2e9e63" opacity="0.5" />

      {/* Gold beaded garland — two sagging swags across the tiers
          (Asshalamova's catenary-garland pattern, recolored warm
          amber/gold only, reimplemented as bead circles on a curve). */}
      <g fill="#d4af37">
        <circle cx="104" cy="196" r="4" />
        <circle cx="128" cy="210" r="4" />
        <circle cx="160" cy="216" r="4" />
        <circle cx="192" cy="210" r="4" />
        <circle cx="216" cy="196" r="4" />
        <circle cx="92" cy="258" r="4" />
        <circle cx="122" cy="276" r="4" />
        <circle cx="160" cy="282" r="4" />
        <circle cx="198" cy="276" r="4" />
        <circle cx="228" cy="258" r="4" />
      </g>
      <path
        d="M104 196 Q160 232 216 196 M92 258 Q160 296 228 258"
        fill="none"
        stroke="#755a1d"
        strokeWidth="1.5"
        opacity="0.6"
      />

      {/* Glossy baubles — cranberry, burgundy shadow, gold. */}
      <g>
        <circle cx="128" cy="160" r="7" fill="#8c2434" />
        <circle cx="126" cy="158" r="2" fill="#f7efdd" opacity="0.8" />
        <circle cx="196" cy="168" r="7" fill="#7a1f2b" />
        <circle cx="194" cy="166" r="2" fill="#f7efdd" opacity="0.8" />
        <circle cx="160" cy="238" r="8" fill="#8c2434" />
        <circle cx="158" cy="236" r="2.5" fill="#f7efdd" opacity="0.8" />
        <circle cx="104" cy="240" r="6" fill="#d4af37" />
        <circle cx="216" cy="244" r="6" fill="#d4af37" />
        <circle cx="140" cy="292" r="7" fill="#7a1f2b" />
        <circle cx="138" cy="290" r="2" fill="#f7efdd" opacity="0.8" />
        <circle cx="182" cy="296" r="7" fill="#8c2434" />
        <circle cx="180" cy="294" r="2" fill="#f7efdd" opacity="0.8" />
      </g>

      {/* Tartan-red bow at the heart of the tree. */}
      <g>
        <path d="M160 226 L132 210 L132 242 Z" fill="#8c2434" stroke="#d4af37" strokeWidth="1.5" />
        <path d="M160 226 L188 210 L188 242 Z" fill="#8c2434" stroke="#d4af37" strokeWidth="1.5" />
        <circle cx="160" cy="226" r="6" fill="#7a1f2b" stroke="#d4af37" strokeWidth="1.5" />
      </g>

      {/* Warm-white lights deep in the branches, grouped g1/g2/g3 so
          the CSS twinkle staggers instead of flashing in unison. */}
      <g fill="#fff7d6">
        <g className="xmas-tree-light xmas-tree-g1">
          <circle cx="146" cy="140" r="3" />
          <circle cx="186" cy="222" r="3" />
          <circle cx="118" cy="282" r="3" />
        </g>
        <g className="xmas-tree-light xmas-tree-g2">
          <circle cx="176" cy="150" r="3" />
          <circle cx="132" cy="228" r="3" />
          <circle cx="204" cy="284" r="3" />
        </g>
        <g className="xmas-tree-light xmas-tree-g3">
          <circle cx="160" cy="176" r="3" />
          <circle cx="110" cy="212" r="3" />
          <circle cx="212" cy="214" r="3" />
        </g>
      </g>

      {/* Gold star with glow. */}
      <g>
        <circle cx="160" cy="44" r="16" fill="#ffd97a" opacity="0.35" />
        <path
          d="M160 22 L166 38 L183 38 L169 48 L174 65 L160 55 L146 65 L151 48 L137 38 L154 38 Z"
          fill="#d4af37"
          stroke="#755a1d"
          strokeWidth="1"
        />
      </g>
    </svg>
  );
}

/** The presents row — one real link per gift, around the tree's base. */
export function SplashPresents() {
  return (
    <div>
      <p className="xmas-presents-caption">Under the tree</p>
      <nav aria-label="Christmas presents — places to visit" className="xmas-presents">
        {SPLASH_PRESENTS.map((p) => (
          <Link key={p.href} href={p.href} aria-label={p.ariaLabel} className="xmas-present">
            <GiftIcon tone={p.tone} />
            <span className="xmas-present-label">{p.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
