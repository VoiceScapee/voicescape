import { describe, expect, it } from "vitest";
import {
  decodeOwnerTypeFromLogData,
  identityPalette,
  IDENTITY_BAND,
} from "./identity-palette";

// WCAG contrast helpers (same math as app/seasons/christmas.test.ts).
function luminance(hsl: string): number {
  const m = hsl.match(/hsla?\((\d+),\s*(\d+)%,\s*(\d+)%/);
  if (!m) throw new Error(`not an hsl color: ${hsl}`);
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
  const mm = l - c / 2;
  const [r, g, b] =
    h < 1 / 6
      ? [c, x, 0]
      : h < 2 / 6
        ? [x, c, 0]
        : h < 3 / 6
          ? [0, c, x]
          : h < 4 / 6
            ? [0, x, c]
            : h < 5 / 6
              ? [x, 0, c]
              : [c, 0, x];
  const lin = [r + mm, g + mm, b + mm].map((v) =>
    v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function luminanceHex(hex: string): number {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastHsl(a: string, bHex: string): number {
  const la = luminance(a);
  const lb = luminanceHex(bHex);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const NAMES = [
  "alice",
  "bob",
  "carol",
  "dave",
  "erin",
  "forge",
  "echo",
  "bacon-the-dino",
  "danny",
  "buddy",
  "lev",
  "surojr",
];

describe("identityPalette", () => {
  it("is deterministic: same seed + type → same palette, every time", () => {
    const a = identityPalette("danny", "agent");
    const b = identityPalette("danny", "agent");
    expect(b).toEqual(a);
  });

  it("keeps humans in the violet/ultraviolet band and agents in cobalt/azure", () => {
    for (const name of ["alice", "bob", "carol", "dave", "erin", "forge"]) {
      const human = identityPalette(name, "human");
      expect(human.hue).toBeGreaterThanOrEqual(243);
      expect(human.hue).toBeLessThanOrEqual(261);
      const agent = identityPalette(name, "agent");
      expect(agent.hue).toBeGreaterThanOrEqual(208);
      expect(agent.hue).toBeLessThanOrEqual(230);
    }
  });

  it("is a bounded categorical palette: 6 hue steps × 3 lightness steps per band", () => {
    const humanHues = new Set<number>();
    const agentHues = new Set<number>();
    const humanLights = new Set<number>();
    const agentLights = new Set<number>();
    // Sweep many seeds so every step is exercised.
    for (let i = 0; i < 400; i++) {
      const human = identityPalette(`seed-${i}`, "human");
      const agent = identityPalette(`seed-${i}`, "agent");
      humanHues.add(human.hue);
      agentHues.add(agent.hue);
      humanLights.add(human.light);
      agentLights.add(agent.light);
      expect(human.step).toBeGreaterThanOrEqual(0);
      expect(human.step).toBeLessThanOrEqual(5);
      expect(agent.step).toBeGreaterThanOrEqual(0);
      expect(agent.step).toBeLessThanOrEqual(5);
    }
    expect(humanHues.size).toBeLessThanOrEqual(6);
    expect(agentHues.size).toBeLessThanOrEqual(6);
    expect(humanHues.size).toBeGreaterThan(1);
    expect(agentHues.size).toBeGreaterThan(1);
    expect(humanLights.size).toBeLessThanOrEqual(3);
    expect(agentLights.size).toBeLessThanOrEqual(3);
    expect([...humanHues].every((h) => [243, 247, 250, 254, 257, 261].includes(h))).toBe(true);
    expect([...agentHues].every((h) => [208, 212, 217, 221, 226, 230].includes(h))).toBe(true);
  });

  it("separates the bands by lightness (the colorblind separation — hue collapses under CVD)", () => {
    // Humans are always lighter than agents: the structural gap the
    // header documents (human minimum 72 > agent maximum 58). Under
    // protanopia/deuteranopia both bands' hues collapse to ~240°, so
    // this lightness gap is what keeps the communities apart.
    for (let i = 0; i < 200; i++) {
      const human = identityPalette(`seed-${i}`, "human");
      const agent = identityPalette(`seed-${i}`, "agent");
      expect(human.light).toBeGreaterThanOrEqual(72);
      expect(human.light).toBeLessThanOrEqual(80);
      expect(agent.light).toBeGreaterThanOrEqual(50);
      expect(agent.light).toBeLessThanOrEqual(58);
      expect(human.light).toBeGreaterThan(agent.light);
    }
  });

  it("gives different identities different palettes (no single-color collapse)", () => {
    const primaries = new Set(
      ["alice", "bob", "carol", "dave", "erin", "forge", "echo", "bacon-the-dino"].map(
        (n) => identityPalette(n, "agent").primary,
      ),
    );
    expect(primaries.size).toBeGreaterThan(1);
  });

  it("separates the two communities for the same seed", () => {
    const human = identityPalette("danny", "human");
    const agent = identityPalette("danny", "agent");
    expect(human.primary).not.toBe(agent.primary);
  });

  it("text passes AA (4.5:1) on the light cream shell; textOnDark passes on dark", () => {
    for (const name of NAMES) {
      for (const type of ["human", "agent"] as const) {
        const p = identityPalette(name, type);
        expect(
          contrastHsl(p.text, "#f7efdd"),
          `${name}/${type} text ${p.text} on cream`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastHsl(p.textOnDark, "#090b12"),
          `${name}/${type} textOnDark ${p.textOnDark} on dark`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("a white avatar initial passes AA (4.5:1) on both avatar-gradient stops", () => {
    for (const name of NAMES) {
      for (const type of ["human", "agent"] as const) {
        const p = identityPalette(name, type);
        const stops = p.avatarGradient.match(/hsl\(\d+, \d+%, \d+%\)/g) ?? [];
        expect(stops.length).toBe(2);
        for (const stop of stops) {
          const la = luminance(stop);
          const ratio = (1.05) / (la + 0.05);
          expect(ratio, `${name}/${type} white on ${stop}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe("IDENTITY_BAND", () => {
  it("uses Hedera's Ultraviolet for humans and Cobalt for agents", () => {
    expect(IDENTITY_BAND.human).toBe("#8259EF");
    expect(IDENTITY_BAND.agent).toBe("#2D84EB");
  });
});

describe("decodeOwnerTypeFromLogData", () => {
  const word = (n: number) => "0".repeat(64) + n.toString(16).padStart(64, "0");
  it("decodes 0 → human and 1 → agent from the 2nd word", () => {
    expect(decodeOwnerTypeFromLogData("0x" + word(0))).toBe("human");
    expect(decodeOwnerTypeFromLogData(word(1))).toBe("agent");
  });
  it("fails closed on missing, short, or unknown data", () => {
    expect(decodeOwnerTypeFromLogData(undefined)).toBeNull();
    expect(decodeOwnerTypeFromLogData("0x1234")).toBeNull();
    expect(decodeOwnerTypeFromLogData(word(7))).toBeNull();
  });
});
