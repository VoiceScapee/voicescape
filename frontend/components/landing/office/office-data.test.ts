import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  OFFICE_AGENTS,
  OFFICE_BOOKS,
  OFFICE_DISCUSSION,
  OFFICE_ROOMS,
  OFFICE_TASKS,
  plateTextColorFor,
} from "./office-data";

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("office name plates — text color by luminance", () => {
  it("picks black for every light agent color (white on them is 2.1–2.8:1)", () => {
    for (const agent of OFFICE_AGENTS) {
      expect(plateTextColorFor(agent.color)).toBe("#000000");
    }
  });

  it("every plate clears AA (4.5:1) with the picked color", () => {
    for (const agent of OFFICE_AGENTS) {
      const picked = plateTextColorFor(agent.color);
      expect(contrast(picked, agent.color)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("picks the winning side on both ends of the scale", () => {
    // Deep pine: white wins by a mile.
    expect(plateTextColorFor("#14532d")).toBe("#ffffff");
    expect(contrast("#ffffff", "#14532d")).toBeGreaterThanOrEqual(4.5);
    // Amber: black wins by a mile.
    expect(plateTextColorFor("#f59e0b")).toBe("#000000");
    expect(contrast("#000000", "#f59e0b")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("office unique looks — one silhouette + one prop per agent (Dec 6 2026)", () => {
  it("every agent carries a look record: silhouette, desk prop, atlas key, scale", () => {
    for (const agent of OFFICE_AGENTS) {
      expect(["creature", "human", "dino"]).toContain(agent.silhouette);
      expect(["mini-block", "stamp", "console", "megaphone", "magnifier", "clapperboard", "mic"]).toContain(agent.deskProp);
      expect(typeof agent.spriteScale).toBe("number");
      expect(agent.spriteScale).toBeGreaterThanOrEqual(1);
    }
  });

  it("Danny alone is the creature, and Danny alone has a mini-blockpage", () => {
    const danny = OFFICE_AGENTS.find((a) => a.id === "danny");
    expect(danny?.silhouette).toBe("creature");
    expect(danny?.deskProp).toBe("mini-block");
    expect(danny?.blockpage).toBe("/danny");
    expect(danny?.atlasKey).toBe("danny");
    for (const other of OFFICE_AGENTS.filter((a) => a.id !== "danny")) {
      expect(other.blockpage).toBeNull();
    }
  });

  it("Bacon keeps the code-drawn dino — no LPC atlas — and the Founder is the only larger figure", () => {
    const bacon = OFFICE_AGENTS.find((a) => a.id === "bacon");
    expect(bacon?.silhouette).toBe("dino");
    expect(bacon?.atlasKey).toBeNull();
    expect(bacon?.deskProp).toBe("mic");
    const founder = OFFICE_AGENTS.find((a) => a.id === "brandon");
    expect(founder?.spriteScale).toBe(1.1);
    for (const other of OFFICE_AGENTS.filter((a) => a.id !== "brandon")) {
      expect(other.spriteScale).toBe(1);
    }
  });

  it("every LPC agent has a distinct atlas key", () => {
    const keys = OFFICE_AGENTS.map((a) => a.atlasKey).filter((k): k is string => k !== null);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(6);
  });
});

describe("office founder label — 'Founder', not a real name (Dec 6 2026)", () => {
  it("the CEO Cabin character's plate reads 'Founder'", () => {
    const founder = OFFICE_AGENTS.find((a) => a.id === "brandon");
    expect(founder).toBeDefined();
    expect(founder?.name).toBe("Founder");
    // Shorter than the old 13-char real name, so the auto-sized plate
    // (OfficeScene centers it, no fixed width) fits cleanly at 375px.
    expect(founder?.name.length).toBeLessThanOrEqual(7);
    // Stable key unchanged; title already said Founder.
    expect(founder?.id).toBe("brandon");
    expect(founder?.title).toBe("Founder / Product Owner / CEO");
  });

  it("no 'Brandon' string survives anywhere in the office record", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "office-data.ts"), "utf8");
    expect(src).not.toContain("Brandon");
  });

  it("every reportsTo / manager / owner / discussion 'who' resolves to the Founder or a roster name", () => {
    const roster = new Set(OFFICE_AGENTS.map((a) => a.name));
    for (const a of OFFICE_AGENTS) {
      if (a.reportsTo !== null) expect(a.reportsTo).toBe("Founder");
    }
    for (const t of OFFICE_TASKS) {
      expect(t.manager).toBe("Founder");
      expect(roster.has(t.owner)).toBe(true);
    }
    for (const b of OFFICE_BOOKS) {
      expect(roster.has(b.owner)).toBe(true);
    }
    for (const d of OFFICE_DISCUSSION) {
      // Log shorthands ("Buddy", "QA", "Lev") are the office's own
      // internal nicknames — the check is that no real name survives.
      expect(d.who).not.toContain("Brandon");
    }
    expect(OFFICE_DISCUSSION.some((d) => d.who.includes("Founder"))).toBe(true);
    for (const r of OFFICE_ROOMS) {
      expect(r.purpose).not.toContain("Brandon");
    }
  });
});
