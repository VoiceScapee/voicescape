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

  it("no contract-watch feed survives — balances, expiry and renewal math are hidden completely (Dec 9 2026, Brandon)", () => {
    // Dec 9 19:43 EST, Brandon: "No hide it completely." The contract
    // watch is gone from the office view AND from the public API — no
    // expiry date, no balance, no renewal math, no "expired" summary
    // anywhere a visitor can read it.
    const data = readFileSync(join(here, "office", "office-data.ts"), "utf8");
    const scene = readFileSync(join(here, "office", "OfficeScene.ts"), "utf8");
    expect(data).not.toContain("CONTRACT_EXPIRY");
    expect(data).not.toContain("Dec 9, 2026 19:09");
    expect(data).not.toContain("Dec 9 watch");
    expect(data).not.toContain("Dec 9 deadline");
    expect(scene).not.toContain("Dec 9 watch");
    expect(embed).not.toContain("CONTRACT_EXPIRY");
    expect(embed).not.toContain("/api/office/contracts");
    expect(embed).not.toContain("contracts.summary");
    expect(embed).not.toContain("shortRenewalLine");
    expect(embed).not.toContain("Contracts:");
    // The tower clock still links to HashScan — it just says nothing
    // about renewals anymore.
    expect(embed).toContain("Registry and Tips renew automatically every 90 days");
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

describe("office building-first — clean 2.5D exterior, go inside (Dec 15 2026, Brandon)", () => {
  const exterior = readFileSync(join(here, "office", "TownHallExterior.tsx"), "utf8");
  const globals = readFileSync(join(here, "..", "..", "app", "globals.css"), "utf8");

  it("opens on the building in the same stage — no separate stacked image", () => {
    expect(embed).toContain("<TownHallExterior entered={entered}");
    expect(embed).not.toContain("town-hall-facade.jpg");
    expect(embed).not.toContain("player labels are part of the capture");
    // Exterior renders inside the stage, after the canvas still.
    expect(embed.indexOf("data-office-stage")).toBeLessThan(embed.indexOf("<TownHallExterior"));
    expect(exterior).toContain("data-townhall-exterior");
    expect(exterior).toContain("Go inside");
    expect(embed).toContain("Step back outside");
  });

  it("is clean — no broadcast tickers or player labels, IIM plaque kept", () => {
    for (const junk of ["COMP", "EURC", "ON AIR", "CH 1", "S2 E14", "vercel.app"]) {
      expect(exterior).not.toContain(junk);
    }
    expect(exterior).toContain("IN PARTNERSHIP WITH INFORMATION IN MOTION");
    expect(exterior).toContain("The Town Hall was built by Information in Motion");
    expect(exterior).toContain("not a live camera");
    expect(exterior).toContain("<Wordmark");
  });

  it("dollies through the door, reverses, reduced-motion swaps instantly", () => {
    expect(exterior).toContain('transformOrigin: "50% 82%"');
    expect(exterior).toContain("scale(2.7)");
    expect(globals).toContain(".vs-townhall-exterior");
    expect(globals).toMatch(/prefers-reduced-motion: reduce\) \{[^}]*\.vs-townhall-exterior \{\s*transition: none;/);
    // Chips/cameras enter first, then focus — never dead outside.
    expect(embed).toContain("enterThen(() => scene()?.focusStation(station.id))");
    expect(embed).toContain("enterThen(() => scene()?.focusRoom(cam.roomId))");
  });
});

describe("office stage touch scroll hint (Dec 9 2026 human polish)", () => {
  it("shows a visible hint on touch that the page scrolls from outside the frame", () => {
    expect(embed).toContain("vs-office-scroll-hint");
    expect(embed).toContain("Drag to explore · scroll outside the frame to move past");
    // Never blocks the drag itself.
    expect(embed).toContain('pointerEvents: "none"');
  });

  it("shows on coarse pointers only — mouse/keyboard users never see it", () => {
    const globals = readFileSync(join(here, "..", "..", "app", "globals.css"), "utf8");
    expect(globals).toContain(".vs-office-scroll-hint");
    expect(globals).toMatch(
      /@media \(pointer: coarse\) \{[^}]*\.vs-office-scroll-hint \{\s*display: block;/,
    );
  });
});

describe("office station feeds — F1/F2/F3 hidden completely, F5 community stays (Dec 9 2026, Brandon)", () => {
  it("polls only the community feed on the 60s cadence — no build/gates/deploy poll", () => {
    expect(embed).toContain('fetchFeed("/api/office/community")');
    expect(embed).not.toContain('fetchFeed("/api/office/build")');
    expect(embed).not.toContain('fetchFeed("/api/office/gates")');
    expect(embed).not.toContain('fetchFeed("/api/office/deploy")');
    // 60s cadence kept, now via the visible-only poll helper (Dec 11
    // 2026 cost diet): paused while the tab is hidden.
    expect(embed).toContain("startVisiblePoll(load, 60_000, { immediate: true })");
  });

  it("renders only the community line — no build/gates/deploy formatter survives", () => {
    expect(embed).toContain("formatCommunityLine(communityFeed)");
    expect(embed).not.toContain("formatBuildLine");
    expect(embed).not.toContain("formatGatesLine");
    expect(embed).not.toContain("formatDeployLine");
    expect(embed).not.toContain("parseBuildFeed");
    expect(embed).not.toContain("parseGatesFeed");
    expect(embed).not.toContain("parseDeployFeed");
    expect(embed).toContain('aria-label="Community status — live from the office feed"');
  });

  it("no deploy book lands — noteDeploy and the Deploy live line are gone", () => {
    expect(embed).not.toContain("noteDeploy");
    expect(embed).not.toContain("Deploy live");
  });

  it("no balance renders in the office view — Registry/Tips/Treasury are links only", () => {
    expect(embed).not.toContain("live.registry.balanceHbar");
    expect(embed).not.toContain("live.tips.balanceHbar");
    expect(embed).not.toContain("live.treasury.balanceHbar");
    // The HashScan links stay public — verification, not numbers.
    expect(embed).toContain("hashscanAccount(REGISTRY_ID)");
    expect(embed).toContain("hashscanAccount(TIPS_ID)");
    expect(embed).toContain("hashscanAccount(TREASURY_ID)");
    // The latest-tip receipt link stays — a settled public payment.
    expect(embed).toContain("hashscanTx(live.latestTip.txId)");
  });

  it("no top-up mechanics wording survives in the figure cards", () => {
    expect(embed).not.toContain("top-up");
    expect(embed).not.toContain("topped up");
    expect(embed).not.toContain("blockerMetaFor");
    expect(embed).not.toContain("Needs:");
    // The wait-cleared state stays, in plain words only.
    expect(embed).toContain("the wait cleared");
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
