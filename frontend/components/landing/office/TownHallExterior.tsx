"use client";

/**
 * Clean 2.5D Town Hall exterior (Dec 15 2026, Brandon approved the
 * January mockup): the office building first, then go inside to the
 * agents working — one smooth scene, not a separate image stacked
 * above a floor plan.
 *
 * Redrawn clean as layered SVG planes (dusk sky / building / foreground
 * trees + pavement) with slight pointer parallax for depth — no new
 * dependency, no WebGL, phone-safe. Every broadcast ticker / player
 * label from the Ep 1 Facebook capture is gone; the clock tower is
 * whole, the
 * facade sign is the real Voic-white / escape-purple wordmark, and the
 * Information in Motion partnership plaque stays by the door — Brandon
 * asked to remove only what is irrelevant to Voicescape or IIM.
 *
 * This is an illustration of the Town Hall IIM built, never a live
 * camera, and it says so. Entering dollies toward the lit arched door
 * (scale + warm fade, transform-origin on the doorway) and reveals the
 * existing office stage underneath in the same frame; stepping outside
 * reverses it. prefers-reduced-motion swaps instantly (globals.css).
 * The interior — rooms, custom skins, cameras, through-their-eyes,
 * intent cards — is untouched underneath.
 */
import Wordmark from "@/components/Wordmark";

/** Lit arched windows, generated so the facade stays even. */
function windows(xs: number[], ys: number[], lit: ReadonlySet<string>) {
  return ys.flatMap((y) =>
    xs.map((x) => {
      const on = lit.has(`${x},${y}`);
      return (
        <g key={`${x}-${y}`}>
          <path
            d={`M ${x} ${y + 34} L ${x} ${y + 10} Q ${x + 9} ${y - 4} ${x + 18} ${y + 10} L ${x + 18} ${y + 34} Z`}
            fill={on ? "#ffd98a" : "#2c3550"}
            stroke="#e8dcc3"
            strokeWidth="1.6"
          />
          <line x1={x + 9} y1={y + 2} x2={x + 9} y2={y + 34} stroke="#8a5a44" strokeWidth="1.4" />
          {on && <ellipse cx={x + 9} cy={y + 18} rx="20" ry="24" fill="#ffca6a" opacity="0.16" />}
        </g>
      );
    }),
  );
}

const LIT = new Set([
  "150,300", "205,300", "260,300", "150,370", "260,370",
  "540,300", "595,300", "650,300", "595,370", "650,370",
  "355,285", "425,285", "355,355", "425,355",
]);

export default function TownHallExterior({
  entered,
  onEnter,
}: {
  /** True once the visitor goes inside — the facade dollies past. */
  entered: boolean;
  onEnter: () => void;
}) {
  return (
    <div
      data-townhall-exterior
      aria-hidden={entered || undefined}
      onClick={entered ? undefined : onEnter}
      onPointerMove={(e) => {
        if (entered) return;
        const r = e.currentTarget.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width - 0.5).toFixed(3);
        const py = ((e.clientY - r.top) / r.height - 0.5).toFixed(3);
        e.currentTarget.style.setProperty("--th-px", px);
        e.currentTarget.style.setProperty("--th-py", py);
      }}
      className="vs-townhall-exterior"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 4,
        overflow: "hidden",
        background: "linear-gradient(180deg,#141a33 0%,#232a4d 46%,#4a3350 78%,#6d4c41 100%)",
        opacity: entered ? 0 : 1,
        transform: entered ? "scale(2.7)" : "scale(1)",
        transformOrigin: "50% 82%",
        pointerEvents: entered ? "none" : "auto",
        cursor: entered ? "default" : "pointer",
        touchAction: "pan-y",
      }}
    >
      <svg
        viewBox="0 0 800 560"
        preserveAspectRatio="xMidYMid slice"
        role="img"
        aria-label="Voicescape Town Hall at dusk — Georgian brick, warm lit arched windows, clock tower. Voicescape, in partnership with Information in Motion."
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }}
      >
        <defs>
          <linearGradient id="th-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10162e" />
            <stop offset="55%" stopColor="#2a2f57" />
            <stop offset="100%" stopColor="#7a4a52" />
          </linearGradient>
          <linearGradient id="th-brick" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9c5a44" />
            <stop offset="100%" stopColor="#6e3b2c" />
          </linearGradient>
          <radialGradient id="th-door-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffe9b0" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#ffca6a" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Back plane: dusk sky, moon, stars, distant rooftops. */}
        <g className="vs-townhall-layer-back">
          <rect x="-30" y="-20" width="860" height="470" fill="url(#th-sky)" />
          <circle cx="688" cy="74" r="26" fill="#f5efe0" opacity="0.92" />
          <circle cx="678" cy="66" r="22" fill="#232a4d" opacity="0.55" />
          {[
            [60, 60], [140, 40], [230, 84], [320, 48], [470, 62], [560, 38], [620, 110], [90, 130], [720, 150],
          ].map(([x, y]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r="2" fill="#f5efe0" opacity="0.8" />
          ))}
          <path d="M-30 452 L60 420 L120 438 L210 408 L300 436 L520 410 L620 438 L710 414 L830 442 L830 470 L-30 470 Z" fill="#1b2140" opacity="0.85" />
        </g>

        {/* Middle plane: the building itself. */}
        <g className="vs-townhall-layer-mid">
          {/* Clock tower, whole — cupola, clock face, belfry. */}
          <rect x="368" y="150" width="64" height="120" fill="url(#th-brick)" stroke="#54301f" strokeWidth="2" />
          <path d="M362 152 L400 104 L438 152 Z" fill="#3c4a63" stroke="#e8dcc3" strokeWidth="1.6" />
          <line x1="400" y1="104" x2="400" y2="84" stroke="#e8dcc3" strokeWidth="3" />
          <circle cx="400" cy="80" r="5" fill="#d4af37" />
          <circle cx="400" cy="190" r="21" fill="#f5efe0" stroke="#54301f" strokeWidth="3" />
          <line x1="400" y1="190" x2="400" y2="176" stroke="#3e2723" strokeWidth="3" strokeLinecap="round" />
          <line x1="400" y1="190" x2="410" y2="196" stroke="#3e2723" strokeWidth="3" strokeLinecap="round" />
          <path d="M388 252 L388 232 Q400 220 412 232 L412 252 Z" fill="#ffd98a" stroke="#e8dcc3" strokeWidth="1.6" />

          {/* Wings + centre block, Georgian brick. */}
          <rect x="118" y="268" width="190" height="190" fill="url(#th-brick)" stroke="#54301f" strokeWidth="2" />
          <rect x="492" y="268" width="190" height="190" fill="url(#th-brick)" stroke="#54301f" strokeWidth="2" />
          <rect x="308" y="238" width="184" height="220" fill="url(#th-brick)" stroke="#54301f" strokeWidth="2" />
          <path d="M108 270 L213 226 L318 270 Z" fill="#3c4a63" stroke="#e8dcc3" strokeWidth="1.6" />
          <path d="M482 270 L587 226 L692 270 Z" fill="#3c4a63" stroke="#e8dcc3" strokeWidth="1.6" />
          <path d="M296 240 L400 196 L504 240 Z" fill="#46536e" stroke="#e8dcc3" strokeWidth="1.6" />
          <rect x="118" y="446" width="564" height="14" fill="#54301f" />

          {windows([150, 205, 260], [300, 370], LIT)}
          {windows([540, 595, 650], [300, 370], LIT)}
          {windows([335, 447], [285, 355], new Set(["335,285", "447,355"]))}

          {/* Portico: pediment, columns, the lit arched door. */}
          <path d="M330 330 L400 300 L470 330 Z" fill="#e8dcc3" stroke="#54301f" strokeWidth="2" />
          {[338, 368, 422, 452].map((x) => (
            <rect key={x} x={x} y="330" width="10" height="118" fill="#e8dcc3" stroke="#b8a888" strokeWidth="1" />
          ))}
          <ellipse cx="400" cy="408" rx="86" ry="76" fill="url(#th-door-glow)" />
          <path d="M372 458 L372 386 Q400 356 428 386 L428 458 Z" fill="#ffdf9e" stroke="#54301f" strokeWidth="3" />
          <line x1="400" y1="368" x2="400" y2="458" stroke="#8a5a44" strokeWidth="2.4" />
          <circle cx="392" cy="420" r="3.4" fill="#54301f" />
          <circle cx="408" cy="420" r="3.4" fill="#54301f" />
          {/* Steps down to the pavement. */}
          <rect x="348" y="458" width="104" height="9" fill="#8a7a68" />
          <rect x="336" y="467" width="128" height="9" fill="#776856" />
          <rect x="324" y="476" width="152" height="9" fill="#665845" />
        </g>

        {/* Front plane: pavement, lawns, trees, lamps. */}
        <g className="vs-townhall-layer-front">
          <rect x="-30" y="458" width="860" height="122" fill="#2e4634" />
          <path d="M356 485 L444 485 L486 580 L314 580 Z" fill="#9a8a76" />
          <path d="M400 485 L400 580" stroke="#7d6f5c" strokeWidth="3" strokeDasharray="10 8" />
          {[
            [86, 452, 52], [150, 470, 38], [714, 452, 52], [652, 470, 38],
          ].map(([x, y, r]) => (
            <g key={`${x}-${y}`}>
              <rect x={x - 5} y={y} width="10" height="46" fill="#4a3325" />
              <circle cx={x} cy={y - r / 2} r={r / 1.6} fill="#24402e" />
              <circle cx={x - r / 3} cy={y - r / 4} r={r / 2.2} fill="#2e5238" />
              <circle cx={x + r / 3} cy={y - r / 4} r={r / 2.2} fill="#2e5238" />
            </g>
          ))}
          {[282, 518].map((x) => (
            <g key={x}>
              <line x1={x} y1="512" x2={x} y2="452" stroke="#2c2c34" strokeWidth="5" />
              <circle cx={x} cy="446" r="10" fill="#ffe9b0" />
              <ellipse cx={x} cy="446" rx="34" ry="30" fill="#ffca6a" opacity="0.18" />
            </g>
          ))}
        </g>
      </svg>

      {/* Sign + credit + the way in, over the lower gradient. Real
          text, legible at 375px, correct Voic/escape split. */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          display: "flex",
          alignItems: "flex-end",
          gap: 12,
          flexWrap: "wrap",
          padding: "34px 16px 14px",
          background: "linear-gradient(180deg, rgba(16,12,28,0) 0%, rgba(16,12,28,0.88) 62%)",
          color: "#f5efe0",
        }}
      >
        <span style={{ lineHeight: 1.35, minWidth: 0 }}>
          <Wordmark style={{ display: "block", fontSize: 22 }} />
          <span
            className="vs-mono"
            style={{ display: "block", fontSize: 11, color: "#e8dcc3", letterSpacing: "0.08em", marginTop: 2 }}
          >
            IN PARTNERSHIP WITH INFORMATION IN MOTION
          </span>
          <span style={{ display: "block", fontSize: 12.5, color: "#e8dcc3", marginTop: 3 }}>
            The Town Hall was built by Information in Motion — Town Hall Ep 1. An illustration, not a live camera.
          </span>
        </span>
        <button
          type="button"
          tabIndex={entered ? -1 : 0}
          onClick={(e) => {
            e.stopPropagation();
            onEnter();
          }}
          style={{
            marginLeft: "auto",
            minHeight: 48,
            padding: "12px 22px",
            borderRadius: 999,
            border: "1px solid #f5efe0",
            background: "#f5efe0",
            color: "#4e342e",
            fontSize: 15,
            fontWeight: 800,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          Go inside →
        </button>
      </div>
    </div>
  );
}
