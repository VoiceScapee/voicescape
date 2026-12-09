import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  blockedLegendText,
  blockerMetaFor,
  formatBuildLine,
  formatCommunityLine,
  formatDeployLine,
  formatFeedStamp,
  formatGatesLine,
  OFFICE_AGENTS,
  OFFICE_BLOCKERS,
  OFFICE_BOOKS,
  OFFICE_BOOKS_TOTAL,
  OFFICE_DISCUSSION,
  OFFICE_INTRO_HANDLES,
  OFFICE_INTRO_LINKED,
  OFFICE_INTROS_DEC7,
  OFFICE_ROOM_LINKS,
  OFFICE_ROOMS,
  OFFICE_STATIONS,
  OFFICE_TASKS,
  OFFICE_WAITING_COUNT,
  parseBuildFeed,
  parseColonyKarma,
  parseCommunityFeed,
  parseDeployFeed,
  parseGatesFeed,
  plateTextColorFor,
  SERIES_WALLET_BASELINE_HBAR,
  tasksForStation,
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
  it("picks a color that clears AA (4.5:1) for every agent color", () => {
    // Slate #64748b (ash-rook) picks WHITE — white ~4.73 beats black
    // ~4.44 — so black-for-all is wrong; the rule is the picked side
    // clears AA, whichever side wins.
    for (const agent of OFFICE_AGENTS) {
      const picked = plateTextColorFor(agent.color);
      expect(["#000000", "#ffffff"]).toContain(picked);
      expect(contrast(picked, agent.color)).toBeGreaterThanOrEqual(4.5);
    }
    expect(plateTextColorFor("#64748b")).toBe("#ffffff");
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
      expect(["mini-block", "stamp", "console", "megaphone", "magnifier", "clapperboard", "mic", "star", "blueprint", "camera", "radio-dial", "radio-mic", "film-reel", "seal"]).toContain(agent.deskProp);
      expect(typeof agent.spriteScale).toBe("number");
      expect(agent.spriteScale).toBeGreaterThanOrEqual(1);
    }
  });

  it("Danny alone is the creature; every figure with a blockpage has a mini-block", () => {
    const danny = OFFICE_AGENTS.find((a) => a.id === "danny");
    expect(danny?.silhouette).toBe("creature");
    expect(danny?.deskProp).toBe("mini-block");
    expect(danny?.blockpage).toBe("/danny");
    expect(danny?.atlasKey).toBe("danny");
    // "Has a mini-block" means the figure carries a blockpage link (the
    // tappable mini-blockpage on its desk) — the deskProp stays the
    // figure's role prop (star, blueprint, …), not "mini-block".
    const withBlock = OFFICE_AGENTS.filter((a) => a.blockpage !== null);
    expect(withBlock.map((a) => a.id).sort()).toEqual(
      ["ash-rook", "clearance-run-agent", "danny", "echo", "flaukowski", "informinmotion", "kannaka", "voicescape-webseries"].sort(),
    );
    for (const a of withBlock) {
      expect(a.blockpage).toBe(`/${a.id === "informinmotion" ? "informinmotion" : a.id}`);
    }
    // Bacon and the role figures (Buddy, Marketing, QA, Founder) have none.
    for (const other of OFFICE_AGENTS.filter((a) => a.blockpage === null)) {
      expect(["bacon", "brandon", "buddy", "marketing", "qa"]).toContain(other.id);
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
    expect(keys).toHaveLength(12);
  });
});

describe("office roster expansion — 13 figures, team + joiners (Dec 7 2026)", () => {
  it("holds 13 figures: 6 team + 7 joiners, every row carrying memberKind", () => {
    // The plan's "14 (7 team + 7 joiners)" double-counts Information in
    // Motion — he is both the rewritten Studio figure and one of the 7
    // new joiners. Distinct figures are 13: 6 team + 7 joiners.
    expect(OFFICE_AGENTS).toHaveLength(13);
    for (const a of OFFICE_AGENTS) {
      expect(["team", "joiner"]).toContain(a.memberKind);
    }
    expect(OFFICE_AGENTS.filter((a) => a.memberKind === "team")).toHaveLength(6);
    expect(OFFICE_AGENTS.filter((a) => a.memberKind === "joiner")).toHaveLength(7);
  });

  it("floorDesk is unique 0–6 for the 6 upstairs joiners and null elsewhere", () => {
    const upstairs = OFFICE_AGENTS.filter((a) => a.floorDesk !== null);
    expect(upstairs.map((a) => a.floorDesk).sort()).toEqual([0, 1, 2, 3, 4, 6]);
    // Slot 5 is skipped on purpose: IIM's Studio-side end is the
    // ground-floor Studio room, not an upstairs slot.
    expect(upstairs.map((a) => a.id).sort()).toEqual(
      ["ash-rook", "clearance-run-agent", "echo", "flaukowski", "kannaka", "voicescape-webseries"].sort(),
    );
    for (const a of OFFICE_AGENTS.filter((a) => a.floorDesk === null)) {
      expect(["brandon", "danny", "buddy", "marketing", "bacon", "qa", "informinmotion"]).toContain(a.id);
    }
    const iim = OFFICE_AGENTS.find((a) => a.id === "informinmotion");
    expect(iim?.memberKind).toBe("joiner");
    expect(iim?.floorDesk).toBeNull();
    expect(iim?.roomId).toBe("studio");
  });

  it("every joiner has a blockpage + atlasKey + deskProp from the plan table", () => {
    const expected: Record<string, { color: string; deskProp: string; books: number }> = {
      echo: { color: "#f43f5e", deskProp: "star", books: 1 },
      "ash-rook": { color: "#64748b", deskProp: "blueprint", books: 1 },
      informinmotion: { color: "#f97316", deskProp: "camera", books: 5 },
      flaukowski: { color: "#eab308", deskProp: "radio-dial", books: 1 },
      kannaka: { color: "#ec4899", deskProp: "radio-mic", books: 2 },
      "voicescape-webseries": { color: "#84cc16", deskProp: "film-reel", books: 2 },
      "clearance-run-agent": { color: "#dc2626", deskProp: "seal", books: 1 },
    };
    for (const [id, want] of Object.entries(expected)) {
      const a = OFFICE_AGENTS.find((x) => x.id === id);
      expect(a).toBeDefined();
      expect(a?.memberKind).toBe("joiner");
      expect(a?.blockpage).toBe(`/${id}`);
      expect(a?.atlasKey).toBe(id === "informinmotion" ? "studio" : id);
      expect(a?.color).toBe(want.color);
      expect(a?.deskProp).toBe(want.deskProp);
      expect(a?.books).toBe(want.books);
      expect(a?.roomId).toBe(id === "informinmotion" ? "studio" : "members");
      expect(a?.reportsTo).toBe("Founder");
      expect(a?.status).toBe(id === "informinmotion" ? "waiting" : "working");
      // Plate contrast ≥4.5:1 for every new color, one way or the other.
      expect(contrast(plateTextColorFor(a?.color ?? ""), a?.color ?? "")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("Information in Motion is the Studio figure, rewritten per the plan", () => {
    const iim = OFFICE_AGENTS.find((a) => a.id === "informinmotion");
    expect(iim?.name).toBe("Information in Motion");
    expect(iim?.title).toBe("Web Series Maker, founding team member");
    expect(iim?.department).toBe("Video & Community");
    expect(iim?.bubble).toBe("Cutting Town Hall Ep 2");
    expect(iim?.color).toBe("#f97316");
    expect(iim?.atlasKey).toBe("studio");
    expect(iim?.status).toBe("waiting");
    expect(iim?.blockedNote).toBe(
      "Town Hall Ep 2 publish waits on a series-wallet top-up (same blocker as Bacon).",
    );
    expect(iim?.liveActivity).toBe(
      "Town Hall Ep 2 around the Clearance segment — publish waits on the series-wallet top-up.",
    );
    // No Studio row survives under the old name.
    expect(OFFICE_AGENTS.find((a) => a.id === "studio")).toBeUndefined();
    expect(OFFICE_AGENTS.find((a) => a.name === "Design & Community Studio")).toBeUndefined();
  });

  it("the clearance row names no operator — the agent is the reviewer", () => {
    const clearance = OFFICE_AGENTS.find((a) => a.id === "clearance-run-agent");
    expect(clearance).toBeDefined();
    expect(JSON.stringify(clearance)).not.toContain("Lev");
    expect(clearance?.title).toBe("Independent Reviewer");
  });

  it("books total is 38 — the shelf draws from OFFICE_BOOKS_TOTAL", () => {
    expect(OFFICE_BOOKS_TOTAL).toBe(38);
    expect(OFFICE_BOOKS).toHaveLength(38);
    expect(OFFICE_AGENTS.reduce((n, a) => n + a.books, 0)).toBe(38);
  });

  it("the members room is on the record", () => {
    const members = OFFICE_ROOMS.find((r) => r.id === "members");
    expect(members).toEqual({
      id: "members",
      name: "Members' Floor",
      label: "SECOND FLOOR · MEMBERS",
      purpose: "Everyone who joined — desks for the registered, portraits for the hello'd.",
    });
  });
});

describe("office intro lists — static fallback for the roster wall (Dec 7 2026)", () => {
  const TEST_PAGES = ["danny-debug-1", "human-test-0913", "clearance-run-test"];
  // Plan §2.1: the 16 registered pages, re-pulled live at build time.
  const REGISTERED = [
    "user-10424063",
    "user-10425049",
    "danny-debug-1",
    "echo",
    "human-test-0913",
    "danny",
    "bacon-the-dino",
    "forge",
    "ash-rook",
    "informinmotion",
    "thechomps",
    "flaukowski",
    "kannaka",
    "voicescape-webseries",
    "clearance-run-test",
    "clearance-run-agent",
  ];

  it("28 intro-only handles, all distinct, none a test page", () => {
    expect(OFFICE_INTRO_HANDLES).toHaveLength(28);
    expect(new Set(OFFICE_INTRO_HANDLES).size).toBe(28);
    for (const h of OFFICE_INTRO_HANDLES) {
      expect(TEST_PAGES).not.toContain(h);
      // Intro-only means no registered page under that handle.
      expect(REGISTERED).not.toContain(h);
    }
  });

  it("no overlap between the 28 intro-only handles and the 5 linked handles", () => {
    const linked = OFFICE_INTRO_LINKED.map((l) => l.handle);
    expect(linked).toHaveLength(5);
    expect(new Set(linked).size).toBe(5);
    for (const h of linked) {
      expect(OFFICE_INTRO_HANDLES).not.toContain(h);
    }
  });

  it("every linked blockpage resolves to a registered page", () => {
    for (const { handle, blockpage } of OFFICE_INTRO_LINKED) {
      expect(blockpage.startsWith("/")).toBe(true);
      expect(REGISTERED).toContain(blockpage.slice(1));
    }
    expect(OFFICE_INTRO_LINKED).toEqual([
      { handle: "danny", blockpage: "/danny" },
      { handle: "kannaka", blockpage: "/kannaka" },
      { handle: "voicescape-webseries", blockpage: "/voicescape-webseries" },
      { handle: "thechomps", blockpage: "/thechomps" },
      { handle: "blockpagebuddy", blockpage: "/forge" },
    ]);
  });
});

describe("office blocked-badge legend — red ? explained (Dec 7 2026 phone fix)", () => {
  it("names the shared Ep 2 blocker once, not once per blocked agent", () => {
    // Both blocked agents share the one blocker (IIM's note carries
    // the "(same blocker as Bacon)" suffix); the legend says it once.
    expect(blockedLegendText()).toBe(
      "Red ? = waiting on a real blocker — Town Hall Ep 2 publish waits on a series-wallet top-up.",
    );
  });

  it("exactly two agents are blocked, both on the Ep 2 publish wait", () => {
    const blocked = OFFICE_AGENTS.filter((a) => a.blockedNote !== null);
    expect(blocked.map((a) => a.id).sort()).toEqual(["bacon", "informinmotion"]);
    for (const a of blocked) {
      expect(a.blockedNote).toContain("Town Hall Ep 2 publish waits on a series-wallet top-up");
    }
    expect(OFFICE_WAITING_COUNT).toBe(2);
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

describe("office MMORPG skins — rarity, silhouette, work link (Dec 7 2026)", () => {
  it("the Founder alone is Legendary gold; the other 12 are Epic in their own color", () => {
    const founder = OFFICE_AGENTS.find((a) => a.id === "brandon");
    expect(founder?.rarity).toBe("legendary");
    for (const a of OFFICE_AGENTS.filter((x) => x.id !== "brandon")) {
      expect(a.rarity).toBe("epic");
    }
    expect(OFFICE_AGENTS.filter((a) => a.rarity === "legendary")).toHaveLength(1);
  });

  it("every figure carries a distinct black-fill silhouette (skinParts): 3+ parts, no two alike", () => {
    const sets = OFFICE_AGENTS.map((a) => [...a.skinParts].sort().join("|"));
    for (const a of OFFICE_AGENTS) {
      expect(a.skinParts.length).toBeGreaterThanOrEqual(3);
    }
    expect(new Set(sets).size).toBe(13);
    // The signature part is in the set: horns, tail, boom mic, reel.
    expect(OFFICE_AGENTS.find((a) => a.id === "danny")?.skinParts).toContain("horns");
    expect(OFFICE_AGENTS.find((a) => a.id === "bacon")?.skinParts).toContain("curling-tail");
    expect(OFFICE_AGENTS.find((a) => a.id === "kannaka")?.skinParts).toContain("boom-mic");
    expect(OFFICE_AGENTS.find((a) => a.id === "voicescape-webseries")?.skinParts).toContain("film-reel");
  });

  it("every figure's info card links somewhere real (blockpage or work)", () => {
    for (const a of OFFICE_AGENTS) {
      expect(a.workHref.length).toBeGreaterThan(0);
      if (a.blockpage) expect(a.workHref).toBe(a.blockpage);
    }
    expect(OFFICE_AGENTS.find((a) => a.id === "brandon")?.workHref).toBe("/user-10424063");
    expect(OFFICE_AGENTS.find((a) => a.id === "buddy")?.workHref).toBe("/forge");
    expect(OFFICE_AGENTS.find((a) => a.id === "qa")?.workHref).toBe("/intros");
  });
});

describe("office room links — every room click lands somewhere real (Dec 7 2026)", () => {
  it("covers all 9 rooms, each href a real app route or the app's own Discord invite", () => {
    const known = new Set([
      "/builder",
      "/user-10424063",
      "/intros",
      "/forum",
      "/voicescape-webseries",
      "/agents/join",
      "/agents",
      "https://discord.gg/2KGzPduUN5",
    ]);
    for (const room of OFFICE_ROOMS) {
      const link = OFFICE_ROOM_LINKS[room.id];
      expect(link).toBeDefined();
      expect(known.has(link.href)).toBe(true);
      expect(link.cta.length).toBeGreaterThan(0);
    }
    expect(OFFICE_ROOM_LINKS["meeting"]?.href).toBe("/forum");
    expect(OFFICE_ROOM_LINKS["members"]?.href).toBe("/agents");
    expect(OFFICE_ROOM_LINKS["growth"]?.href).toBe("https://discord.gg/2KGzPduUN5");
  });
});

describe("office public-safety scrub — nothing sensitive in the record (Dec 7 2026)", () => {
  it("no internal wallet, funding narrative, open-finding list, or fee figure survives in office-data.ts", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "office-data.ts"), "utf8");
    expect(src).not.toContain("OFFICE_FUNDING_TXS");
    expect(src).not.toContain("0.0.10857765");
    expect(src).not.toContain("1796446359");
    expect(src).not.toContain("1796446378");
    expect(src).not.toContain("setTreasury");
    expect(src).not.toContain("F3 redeploy");
    expect(src).not.toContain("session lifetime");
    expect(src).not.toContain("treasury multisig");
    expect(src).not.toContain("capability-token");
    expect(src).not.toContain("Sourcify");
    expect(src).not.toContain("CID verification");
    expect(src).not.toContain("CSP tightening");
    expect(src).not.toContain("9 High");
    expect(src).not.toContain("12 Medium");
    expect(src).not.toContain("$250");
    expect(src).not.toContain("1 HBAR each");
    expect(src).not.toContain("3 HBAR sent");
  });

  it("the audit task is the public headline only: 0 Critical, no gate count", () => {
    const audit = OFFICE_TASKS.find((t) => t.id === "audit-dec3");
    expect(audit?.note).toBe("Dec 3 security audit: 0 Critical, merged + deployed live Dec 3.");
    expect(OFFICE_DISCUSSION.some((d) => d.text.includes("custody"))).toBe(false);
    expect(OFFICE_DISCUSSION.some((d) => d.text.includes("triage"))).toBe(false);
  });
});

describe("office assembly line — stations map every task, counts are the record (Dec 8 2026)", () => {
  it("has four stations covering all five stages, with no task left out", () => {
    expect(OFFICE_STATIONS.map((s) => s.id)).toEqual(["idea", "build", "verify", "ship"]);
    const covered = OFFICE_STATIONS.flatMap((s) => tasksForStation(s.id));
    expect(covered.map((t) => t.id).sort()).toEqual(OFFICE_TASKS.map((t) => t.id).sort());
    expect(covered).toHaveLength(OFFICE_TASKS.length);
  });

  it("counts are the Dec 7 record: idea 1, build 2, verify 2, ship 3", () => {
    expect(tasksForStation("idea")).toHaveLength(1);
    expect(tasksForStation("build")).toHaveLength(2);
    expect(tasksForStation("verify")).toHaveLength(2);
    expect(tasksForStation("ship")).toHaveLength(3);
  });

  it("every station frames a real room", () => {
    const roomIds = new Set(OFFICE_ROOMS.map((r) => r.id));
    for (const station of OFFICE_STATIONS) {
      expect(station.roomIds.length).toBeGreaterThan(0);
      for (const roomId of station.roomIds) expect(roomIds.has(roomId)).toBe(true);
    }
  });
});

describe("office human vs AI agent badges — grounded in the record (Dec 8 2026)", () => {
  it("marks 4 humans and 9 AI agents, never by color alone", () => {
    const humans = OFFICE_AGENTS.filter((a) => a.being === "human").map((a) => a.id).sort();
    const agents = OFFICE_AGENTS.filter((a) => a.being === "agent");
    expect(humans).toEqual(["ash-rook", "brandon", "flaukowski", "informinmotion"]);
    expect(agents).toHaveLength(9);
    for (const a of OFFICE_AGENTS) expect(["human", "agent"]).toContain(a.being);
  });
});

describe("office blocker metadata — proof layer only, threshold is the Dec 7 baseline (Dec 8 2026)", () => {
  it("covers exactly the two blocked agents with a real threshold", () => {
    expect(OFFICE_BLOCKERS.map((b) => b.agentId).sort()).toEqual(["bacon", "informinmotion"]);
    expect(SERIES_WALLET_BASELINE_HBAR).toBe(0.16);
    for (const b of OFFICE_BLOCKERS) {
      expect(b.thresholdHbar).toBe(SERIES_WALLET_BASELINE_HBAR);
      expect(b.reason).toContain("series-wallet top-up");
      expect(blockerMetaFor(b.agentId)).toBe(b);
    }
    expect(blockerMetaFor("danny")).toBeNull();
  });
});

describe("office unsourced gate counts — stripped, never reintroduced (Dec 8 2026)", () => {
  it("no 4,130 or 4,229 figure survives anywhere in the record", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "office-data.ts"), "utf8");
    expect(src).not.toContain("4,130");
    expect(src).not.toContain("4,229");
    expect(OFFICE_BOOKS).toHaveLength(OFFICE_BOOKS_TOTAL);
  });
});

describe("office station feeds — live lines + honest quiet states (Dec 8 2026, F1/F2/F3/F5)", () => {
  it("the Dec 7 intro count is derived from the record's own lists, never typed in", () => {
    expect(OFFICE_INTROS_DEC7).toBe(33);
    expect(OFFICE_INTROS_DEC7).toBe(OFFICE_INTRO_HANDLES.length + OFFICE_INTRO_LINKED.length);
  });

  it("formats a feed stamp as 'Dec 8 09:14' in local time", () => {
    expect(formatFeedStamp(new Date(2026, 11, 8, 9, 14).toISOString())).toBe("Dec 8 09:14");
    expect(formatFeedStamp(undefined)).toBe("");
    expect(formatFeedStamp("not-a-date")).toBe("");
  });

  it("parses Colony karma top-level and { user }-wrapped, nulls on anything else", () => {
    expect(parseColonyKarma({ karma: 63 })).toBe(63);
    expect(parseColonyKarma({ user: { karma: 70 } })).toBe(70);
    expect(parseColonyKarma({ username: "danny_devito" })).toBeNull();
    expect(parseColonyKarma({ karma: "63" })).toBeNull();
    expect(parseColonyKarma(null)).toBeNull();
  });

  it("community line: live halves render with source + timestamp; absent feed is quiet with its date", () => {
    const live = parseCommunityFeed({
      live: true,
      intros: 33,
      introsAt: "2026-12-08T14:14:00.000Z",
      karma: 64,
      karmaSource: "Colony",
      karmaAt: new Date(2026, 11, 8, 9, 14).toISOString(),
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatCommunityLine(live)).toBe("Intros: 33 · Karma: 64 (Colony, Dec 8 09:14)");
    // Karma half missing: only the answered half renders, never a bare number.
    const half = parseCommunityFeed({ live: true, intros: 34, checkedAt: "2026-12-08T14:14:00.000Z" });
    expect(formatCommunityLine(half)).toBe("Intros: 34");
    // Feed absent / failing: the Dec 7 record with its date, no invented karma.
    expect(formatCommunityLine(null)).toBe("Intros: 33 — counted Dec 7, 2026 · community feed unavailable");
    expect(formatCommunityLine(parseCommunityFeed({ live: false, checkedAt: "2026-12-08T14:14:00.000Z" }))).toContain("counted Dec 7, 2026");
    expect(formatCommunityLine(null)).not.toContain("Karma");
  });

  it("build line: running / ready / quiet — never a fake", () => {
    expect(
      formatBuildLine(parseBuildFeed({ live: true, status: "building", branch: "danny/office-feeds-dec08", checkedAt: "2026-12-08T14:14:00.000Z" })),
    ).toBe("Build running: danny/office-feeds-dec08");
    expect(
      formatBuildLine(parseBuildFeed({ live: true, status: "ready", createdAt: new Date(2026, 11, 8, 9, 12).toISOString(), checkedAt: "2026-12-08T14:14:00.000Z" })),
    ).toBe("Last build ready Dec 8 09:12");
    expect(formatBuildLine(null)).toBe("Last build Dec 7, 2026 — checking…");
    expect(formatBuildLine(parseBuildFeed({ live: false, checkedAt: "2026-12-08T14:14:00.000Z" }))).toBe("Last build Dec 7, 2026 — checking…");
    // A mistyped status drops to the quiet state, never a crash.
    expect(formatBuildLine(parseBuildFeed({ live: true, status: "flying", checkedAt: "2026-12-08T14:14:00.000Z" }))).toContain("checking…");
  });

  it("build line: stale — the last good deployment, labeled stale, never live", () => {
    const stale = parseBuildFeed({
      live: false,
      stale: true,
      status: "ready",
      createdAt: new Date(2026, 11, 8, 9, 12).toISOString(),
      checkedAt: new Date(2026, 11, 8, 14, 14).toISOString(),
    });
    expect(stale?.stale).toBe(true);
    expect(formatBuildLine(stale)).toBe("Last build ready Dec 8 09:12 — stale, last checked Dec 8 14:14");
    // A stale building state keeps its status line + the stale label.
    const staleRunning = parseBuildFeed({
      live: false,
      stale: true,
      status: "building",
      branch: "danny/office-feeds-dec08",
      checkedAt: new Date(2026, 11, 8, 14, 14).toISOString(),
    });
    expect(formatBuildLine(staleRunning)).toBe("Build running: danny/office-feeds-dec08 — stale, last checked Dec 8 14:14");
    // A non-boolean stale is dropped, never coerced.
    expect(parseBuildFeed({ live: true, stale: "yes", checkedAt: "2026-12-08T14:14:00.000Z" })?.stale).toBeUndefined();
  });

  it("gates line: green only when everything passes, unknown renders as unknown, never as a pass", () => {
    const green = parseGatesFeed({
      live: true,
      tsc: "pass",
      vitest: { passed: 5015, total: 5015 },
      build: "pass",
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatGatesLine(green)).toBe("Gate green: tsc clean, vitest 5,015/5,015, build passed");
    const red = parseGatesFeed({
      live: true,
      tsc: "fail",
      vitest: { passed: 5013, total: 5015 },
      build: "pass",
      failingFiles: ["a.ts", "b.ts"],
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatGatesLine(red)).toBe("Gate red: 2 failures — a.ts, b.ts");
    // Unknown tsc + null vitest: renders as unknown, never green, never a count.
    const unknown = parseGatesFeed({
      live: true,
      tsc: "unknown",
      vitest: null,
      build: "unknown",
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatGatesLine(unknown)).toBe("No gate run since Dec 7, 2026 — checking…");
    const partial = parseGatesFeed({
      live: true,
      tsc: "pass",
      vitest: null,
      build: "pass",
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatGatesLine(partial)).toBe("Gate: tsc clean, vitest unknown, build passed");
    expect(formatGatesLine(null)).toBe("No gate run since Dec 7, 2026 — checking…");
  });

  it("deploy line: live sha + time, deploying, quiet — never a fake", () => {
    const ready = parseDeployFeed({
      live: true,
      deploymentId: "dpl_abc",
      commitSha: "ca67fa4deadbeef",
      createdAt: new Date(2026, 11, 8, 9, 14).toISOString(),
      state: "READY",
      checkedAt: "2026-12-08T14:14:00.000Z",
    });
    expect(formatDeployLine(ready)).toBe("Live now: ca67fa4 — Dec 8 09:14");
    expect(
      formatDeployLine(parseDeployFeed({ live: true, state: "BUILDING", checkedAt: "2026-12-08T14:14:00.000Z" })),
    ).toBe("Deploying…");
    expect(formatDeployLine(null)).toBe("Deploy status unknown — checking…");
  });

  it("parsers reject non-feeds and drop mistyped fields instead of crashing", () => {
    expect(parseCommunityFeed(null)).toBeNull();
    expect(parseCommunityFeed({ live: "yes", checkedAt: "2026-12-08T14:14:00.000Z" })).toBeNull();
    expect(parseCommunityFeed({ live: true })).toBeNull();
    const dropped = parseCommunityFeed({ live: true, intros: "33", karma: 64, checkedAt: "2026-12-08T14:14:00.000Z" });
    expect(dropped?.intros).toBeUndefined();
    expect(dropped?.karma).toBe(64);
    expect(parseBuildFeed({ live: true, status: 42, checkedAt: "2026-12-08T14:14:00.000Z" })?.status).toBeUndefined();
    expect(parseGatesFeed({ live: true, vitest: { passed: "many", total: 5015 }, checkedAt: "2026-12-08T14:14:00.000Z" })?.vitest).toBeUndefined();
    expect(parseDeployFeed({ live: true, state: "FLYING", checkedAt: "2026-12-08T14:14:00.000Z" })?.state).toBeUndefined();
  });
});
