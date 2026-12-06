import type { CSSProperties } from "react";

/**
 * Christmas snowfall — gentle, deterministic, zero-dependency.
 *
 * Research (Dec 6 2026): gentle slow snowfall is the signature 2026
 * Christmas-web effect (Graticle, "5 Holiday Design Trends"; largo.dev,
 * "Over-Engineering CSS Snow & Holiday Lights"). This follows largo.dev's
 * 20-line baseline exactly: GPU-composited translate3d only (never top /
 * left — that triggers layout every frame), pointer-events: none so it
 * never blocks taps, and off entirely under prefers-reduced-motion.
 * festive-fx (npm, 34 effects, ~54 KB gzipped) was evaluated and NOT
 * used — one effect does not justify a dependency.
 *
 * Deterministic by design: flake positions, sizes, durations and delays
 * derive from the index (no random values → no hydration mismatch, the
 * same sky on every load). 30 flakes in 3 depth tiers (round 3: 22 →
 * 30, denser for the grand splash); slow enough to read as snowfall,
 * sparse enough to stay out of the way on a 375px phone. Pure
 * decoration: aria-hidden, and the layer is display: none unless
 * html[data-season="christmas"] (christmas.css) — sovereign
 * blockpages never see it.
 */

const FLAKE_COUNT = 30;

function flakeStyle(i: number): CSSProperties {
  const tier = i % 3; // 0 far (small/slow), 1 mid, 2 near (large/faster)
  const size = [3, 4, 6][tier] ?? 4;
  const duration = [17, 14, 11][tier] ?? 14;
  const left = (i * 37.7 + tier * 13.1) % 100;
  const delay = -((i * 1.7 + tier * 2.3) % duration);
  const opacity = [0.55, 0.75, 0.95][tier] ?? 0.75;
  return {
    left: `${left.toFixed(1)}%`,
    width: size,
    height: size,
    opacity,
    animationDuration: `${duration}s`,
    animationDelay: `${delay.toFixed(1)}s`,
  };
}

export default function Snowfall() {
  return (
    <div className="xmas-snow" aria-hidden="true">
      {Array.from({ length: FLAKE_COUNT }, (_, i) => (
        <span key={i} className="xmas-flake" style={flakeStyle(i)} />
      ))}
    </div>
  );
}
