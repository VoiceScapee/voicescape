import { describe, expect, it } from "vitest";
import { OFFICE_AGENTS, OFFICE_ROOMS } from "./office-data";
import {
  agentIntent,
  dailyRitual,
  dayPhase,
  happeningNow,
  spectatorCameras,
} from "./office-spectator";

describe("spectatorCameras (CCTV wall)", () => {
  it("one camera per room, occupancy sums to the whole floor", () => {
    const cams = spectatorCameras();
    expect(cams).toHaveLength(OFFICE_ROOMS.length);
    expect(cams[0]?.cam).toBe("CAM 01");
    expect(cams.reduce((n, c) => n + c.occupancy, 0)).toBe(OFFICE_AGENTS.length);
    for (const c of cams) expect(c.occupantNames).toHaveLength(c.occupancy);
  });
});

describe("agentIntent", () => {
  it("carries presence, destination, finished work and a real href", () => {
    for (const agent of OFFICE_AGENTS) {
      const intent = agentIntent(agent);
      expect(intent.presence).toBe(agent.status === "working" ? "Working" : "Waiting");
      expect(intent.destination).toContain(agent.desk);
      expect(intent.finishedWork).toBe(agent.books);
      expect(intent.workHref.startsWith("/")).toBe(true);
      expect(intent.tipHref).toBe(agent.blockpage);
    }
  });
});

describe("happeningNow", () => {
  it("every item is dated and sourced — never dressed as live", () => {
    const items = happeningNow();
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.when.length).toBeGreaterThan(0);
      expect(item.who.length).toBeGreaterThan(0);
      expect(item.text.length).toBeGreaterThan(0);
    }
    // Done work is on the shelf, not in the happening strip.
    expect(items.some((i) => i.id === "task-funding-dec5")).toBe(false);
  });
});

describe("dayPhase", () => {
  it("maps the visitor clock to dawn/day/dusk/night", () => {
    expect(dayPhase(new Date(2026, 11, 13, 6)).phase).toBe("dawn");
    expect(dayPhase(new Date(2026, 11, 13, 12)).phase).toBe("day");
    expect(dayPhase(new Date(2026, 11, 13, 18)).phase).toBe("dusk");
    expect(dayPhase(new Date(2026, 11, 13, 23)).phase).toBe("night");
    expect(dayPhase(new Date(2026, 11, 13, 12)).tintAlpha).toBe(0);
  });
});

describe("dailyRitual", () => {
  it("is deterministic per date and rotates across days", () => {
    const a = dailyRitual(new Date(2026, 11, 13));
    expect(dailyRitual(new Date(2026, 11, 13, 23, 59)).id).toBe(a.id);
    const week = new Set(
      [0, 1, 2, 3, 4, 5, 6].map((d) => dailyRitual(new Date(2026, 11, 13 + d)).id),
    );
    expect(week.size).toBeGreaterThan(1);
    expect(a.href.startsWith("/")).toBe(true);
  });
});
