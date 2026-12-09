import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  OFFICE_AGENTS,
  OFFICE_BOOKS,
  OFFICE_BOOKS_TOTAL,
  OFFICE_ROOMS,
  OFFICE_TASKS,
  OFFICE_WAITING_COUNT,
  OFFICE_WORKING_COUNT,
} from "./office/office-data";
import { normalizeTxId, parseAccount, parseLatestTip, parseTopicMessages, tinybarToHbar } from "@/lib/server/office-live";

const here = dirname(fileURLToPath(import.meta.url));
const embed = readFileSync(join(here, "OfficeEmbed.tsx"), "utf8");

describe("homepage office embed — Dec 7 record", () => {
  it("has 13 figures, 9 departments, 38 books — not 38 agents", () => {
    expect(OFFICE_AGENTS).toHaveLength(13);
    expect(new Set(OFFICE_AGENTS.map((a) => a.department)).size).toBe(9);
    expect(OFFICE_BOOKS_TOTAL).toBe(38);
    expect(OFFICE_BOOKS).toHaveLength(38);
    expect(OFFICE_WORKING_COUNT).toBe(11);
    expect(OFFICE_WAITING_COUNT).toBe(2);
  });

  it("has 9 rooms, one desk per agent, no duplicate agent ids", () => {
    expect(OFFICE_ROOMS).toHaveLength(9);
    expect(new Set(OFFICE_AGENTS.map((a) => a.id)).size).toBe(OFFICE_AGENTS.length);
    for (const a of OFFICE_AGENTS) {
      expect(OFFICE_ROOMS.some((r) => r.id === a.roomId)).toBe(true);
      expect(a.books).toBeGreaterThan(0);
    }
  });

  it("every task has an owner, a manager and a real stage", () => {
    expect(OFFICE_TASKS.length).toBeGreaterThan(0);
    for (const t of OFFICE_TASKS) {
      expect(["Analyze", "Delegate", "Review", "Approve", "Done"]).toContain(t.stage);
      expect(t.owner.length).toBeGreaterThan(0);
      expect(t.manager.length).toBeGreaterThan(0);
    }
  });

  it("no hardcoded contract expiry date survives — the UI reads the live renewal feed", () => {
    // Dec 9 audit, branch danny/contract-watch-dec09: the old
    // CONTRACT_EXPIRY ("Wed Dec 9, 2026 19:09 UTC") went stale the day
    // it named. The embed polls /api/office/contracts instead.
    const data = readFileSync(join(here, "office", "office-data.ts"), "utf8");
    const scene = readFileSync(join(here, "office", "OfficeScene.ts"), "utf8");
    expect(data).not.toContain("CONTRACT_EXPIRY");
    expect(data).not.toContain("Dec 9, 2026 19:09");
    expect(data).not.toContain("Dec 9 watch");
    expect(data).not.toContain("Dec 9 deadline");
    expect(scene).not.toContain("Dec 9 watch");
    expect(embed).not.toContain("CONTRACT_EXPIRY");
    expect(embed).toContain("/api/office/contracts");
    expect(embed).toContain("contracts.summary");
  });
});

describe("office live parsing — never invents a number", () => {
  it("converts tinybar to HBAR and nulls on bad input", () => {
    expect(tinybarToHbar(100_000_000)).toBe(1);
    expect(tinybarToHbar(0)).toBe(0);
    expect(tinybarToHbar(null)).toBeNull();
    expect(tinybarToHbar(undefined)).toBeNull();
  });

  it("parses an account balance and expiry, nulls when absent", () => {
    expect(parseAccount("0.0.10854058", { balance: { balance: 100_000_000 }, expiry_timestamp: "1796500000.000000000" })).toEqual({
      id: "0.0.10854058",
      balanceHbar: 1,
      expiry: "1796500000.000000000",
    });
    expect(parseAccount("0.0.10854058", {})).toEqual({ id: "0.0.10854058", balanceHbar: null, expiry: null });
  });

  it("parses the latest Tips transaction, nulls when there is none", () => {
    expect(
      parseLatestTip({
        transactions: [
          {
            transaction_id: "0.0.10854060@1796500000.000000000",
            consensus_timestamp: "1796500000.000000000",
            transfers: [{ account: "0.0.10854060", amount: 1_000_000 }],
          },
        ],
      }),
    ).toEqual({
      txId: "0.0.10854060@1796500000.000000000",
      timestamp: "1796500000.000000000",
      amountHbar: 0.01,
    });
    expect(parseLatestTip({ transactions: [] })).toBeNull();
    expect(parseLatestTip({})).toBeNull();
  });

  it("normalizes dash-form tx ids to the HashScan @ form", () => {
    expect(normalizeTxId("0.0.10857765-1796446378-244001771")).toBe("0.0.10857765@1796446378.244001771");
    expect(normalizeTxId("0.0.10857765@1796446378.244001771")).toBe("0.0.10857765@1796446378.244001771");
  });

  it("reports no attestations honestly when the topic is empty", () => {
    expect(parseTopicMessages({ messages: [] })).toEqual({ count: null, latest: null });
    expect(parseTopicMessages({ messages: [{ consensus_timestamp: "1796500000.000000000" }] })).toEqual({
      count: 1,
      latest: "1796500000.000000000",
    });
  });
});

describe("office stage first frame — a still floor, live layer over it (Dec 8 2026, Step 2)", () => {
  it("shows a still of the floor while the game loads, never a dead box", () => {
    // <picture> picks the opening framing per viewport: the
    // CEO-cabin close-up on phones, the whole building on desktop.
    expect(embed).toContain('srcSet="/office/stage-first-frame-desktop.jpg"');
    expect(embed).toContain('src="/office/stage-first-frame-375.jpg"');
    // The still is a poster, not the live layer: it renders only
    // while !loaded, and the canvas replaces it on mount.
    expect(embed).toContain("{!loaded && (");
    // No dead-box copy survives: no centered loading text, no
    // implementation-speak about lazy loading.
    expect(embed).not.toContain("Scroll to open the office");
    expect(embed).not.toContain("it loads only when you reach it");
    // The loading copy stays only as the still's caption, in plain words.
    expect(embed).toContain("Opening the office — getting the latest numbers…");
  });

  it("the still files exist on disk", () => {
    expect(() => readFileSync(join(here, "..", "..", "public", "office", "stage-first-frame-375.jpg"))).not.toThrow();
    expect(() => readFileSync(join(here, "..", "..", "public", "office", "stage-first-frame-desktop.jpg"))).not.toThrow();
  });
});

describe("office tap → card wiring (Dec 7 2026 — pre-boot fix)", () => {
  it("wires onSelect on the scene instance BEFORE new Phaser.Game", () => {
    // The SceneManager only registers the configured scenes on the
    // game's first tick, so game.scene.getScene("OfficeScene") right
    // after `new Phaser.Game(...)` is not ready yet — the old
    // post-boot assignment silently no-opped inside try/catch and
    // taps never reported (verified live: scene.onSelect was null).
    expect(embed).toContain("const officeScene = new OfficeScene();");
    // The handler is a block now (Dec 8 2026: a bookshelf tap also
    // captures the latest finished book for the card) — the shape
    // changed, the guarantee did not: wired on the pre-boot instance,
    // before `new Phaser.Game`, so taps report from the first tick.
    expect(embed).toContain("officeScene.onSelect = (sel) => {");
    expect(embed).toContain("setSelection(sel);");
    expect(embed.indexOf("officeScene.onSelect")).toBeLessThan(embed.indexOf("new Phaser.Game"));
    expect(embed).toContain("scene: [officeScene],");
    expect(embed).not.toContain("getScene(\"OfficeScene\") as unknown as OfficeScene).onSelect");
  });

  it("carries Danny's trust score on the same pre-boot instance", () => {
    expect(embed).toContain("officeScene.setDannyTrust(dannyTrustRef.current);");
  });
});

describe("office facade-first — the Town Hall exterior leads (Dec 7 2026, Brandon's call)", () => {
  it("shows the Ep 1 still above the floor-plan stage, with both logos together", () => {
    expect(embed).toContain('src="/office/town-hall-facade.jpg"');
    expect(embed).toContain("Voicescape Town Hall at dusk");
    expect(embed).toContain("in partnership with Information in Motion");
    // The facade figure sits before the stage in the same Town Hall
    // frame, so "Whole building" leads with the building, not the plan.
    // (Dec 8 2026: the stage is role=group now, so the anchor is the
    // data-office-stage hook, not role=img.)
    expect(embed.indexOf("town-hall-facade.jpg")).toBeLessThan(embed.indexOf("data-office-stage"));
  });

  it("credits Information in Motion visibly, in real text legible at 375px", () => {
    expect(embed).toContain("IN PARTNERSHIP WITH INFORMATION IN MOTION");
    expect(embed).toContain("The Town Hall was built by Information in Motion — Town Hall Ep 1");
    expect(embed).toContain("Enter the Town Hall");
  });
});

describe("office station feeds — wired to F1/F2/F3/F5, quiet when a feed is absent (Dec 8 2026)", () => {
  it("polls all four feeds on the same 60s cadence as the live Hedera poll", () => {
    expect(embed).toContain('fetchFeed("/api/office/community")');
    expect(embed).toContain('fetchFeed("/api/office/build")');
    expect(embed).toContain('fetchFeed("/api/office/gates")');
    expect(embed).toContain('fetchFeed("/api/office/deploy")');
    expect(embed).toContain("window.setInterval(() => void load(), 60_000)");
  });

  it("parses each feed defensively — a bad payload is a quiet state, never a crash", () => {
    expect(embed).toContain("parseCommunityFeed(community)");
    expect(embed).toContain("parseBuildFeed(build)");
    expect(embed).toContain("parseGatesFeed(gates)");
    expect(embed).toContain("parseDeployFeed(deploy)");
  });

  it("renders one live line per station, with the quiet state when its feed is absent", () => {
    expect(embed).toContain("formatCommunityLine(communityFeed)");
    expect(embed).toContain("formatBuildLine(buildFeed)");
    expect(embed).toContain("formatGatesLine(gatesFeed)");
    expect(embed).toContain("formatDeployLine(deployFeed)");
    expect(embed).toContain('aria-label="Station status — live from the office feeds"');
  });

  it("lands a deploy book only from a live deploy feed with a new id + sha", () => {
    expect(embed).toContain("dep.live && dep.deploymentId && dep.commitSha");
    expect(embed).toContain("scene()?.noteDeploy(dep.deploymentId, dep.commitSha)");
    // No deploy book on load, no timer landing one: the only
    // noteDeploy call lives in the 60s feed poll.
    expect(embed.match(/noteDeploy\(/g)).toHaveLength(1);
    expect(embed).not.toMatch(/setInterval\([\s\S]{0,300}?noteDeploy/);
  });

  it("renders a stale live feed honestly — labeled stale, never as live (Dec 9 2026 honest-live fix)", () => {
    // The pill says Stale with the last-checked time, not Live.
    expect(embed).toContain("Stale — last checked");
    // The status bar shows the last good balances only when live or
    // stale, and the stale span carries the label.
    expect(embed).toContain("liveOk || liveStale");
    expect(embed).toContain("stale — last checked");
    // The latest-tip line says "Last known tip" when stale, never
    // presents the old tip as fresh.
    expect(embed).toContain("Last known tip:");
    // New-tip announcements and blocker clears stay gated on a live
    // poll — a stale payload must never land a book or clear a "?".
    expect(embed).toContain("if (json.live && tipId");
    expect(embed).toContain("if (json.live && seriesBalance");
    expect(embed).not.toContain("if (json.stale && tipId");
  });
});
