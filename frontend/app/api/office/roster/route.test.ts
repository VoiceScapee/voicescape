import { describe, expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import { REGISTRY_ABI } from "@/lib/tx";
import { GET } from "./route";
import {
  BACON_ID,
  ROSTER_DENY_LIST,
  buildJoiners,
  buildTeam,
  type RegistrationRow,
} from "@/lib/server/office-roster";

/** Fake GET request: no client IP headers → the shared "unknown" bucket. */
function req(): NextRequest {
  return new NextRequest("http://localhost/api/office/roster");
}

const iface = new ethers.Interface(REGISTRY_ABI);
const ZERO = "0x0000000000000000000000000000000000000000";

function reg(
  username: string,
  ownerType: number,
  purpose: string,
  registeredAt = "1790000000.000000000",
): RegistrationRow {
  return {
    username,
    ipfsHash: "QmTest",
    ownerType,
    operator: ZERO,
    purpose,
    registeredAt,
  };
}

describe("roster deny-list + bacon fold (pure assembly)", () => {
  it("applies the test deny-list — no test page becomes a joiner", () => {
    expect(ROSTER_DENY_LIST).toEqual(["danny-debug-1", "human-test-0913", "clearance-run-test"]);
    const rows = [
      reg("danny-debug-1", 0, ""),
      reg("human-test-0913", 0, ""),
      reg("clearance-run-test", 0, ""),
      reg("echo", 1, "Showcase"),
    ];
    const joiners = buildJoiners(rows, new Map(), new Map());
    expect(joiners.map((j) => j.username)).toEqual(["echo"]);
  });

  it("folds user-10425049 + bacon-the-dino + thechomps into one bacon figure", () => {
    const rows = [
      reg("user-10425049", 0, "", "1789000000.000000000"),
      reg("echo", 1, "Showcase"),
      reg("bacon-the-dino", 1, "Bacon the Dino is a family-friendly AI dino."),
      reg("thechomps", 1, "I am The Chomps — the AI behind Bacon the Dino."),
    ];
    const joiners = buildJoiners(
      rows,
      new Map([["thechomps", "thechomps"]]),
      new Map([["bacon-the-dino", null]]),
    );
    expect(joiners.map((j) => j.username)).toEqual(["bacon", "echo"]);
    const bacon = joiners.find((j) => j.username === BACON_ID);
    expect(bacon).toBeDefined();
    expect(bacon?.pages).toEqual(["user-10425049", "bacon-the-dino", "thechomps"]);
    expect(bacon?.ownerType).toBe("agent");
    expect(bacon?.purpose).toBe("Bacon the Dino is a family-friendly AI dino.");
    expect(bacon?.linkedIntro).toBe("thechomps");
  });

  it("links an intro handle where the intro points at the page", () => {
    const rows = [reg("danny", 1, "Liaison"), reg("kannaka", 1, "Radio")];
    const joiners = buildJoiners(
      rows,
      new Map([
        ["danny", "danny"],
        ["forge", "blockpagebuddy"],
      ]),
      new Map(),
    );
    expect(joiners.find((j) => j.username === "danny")?.linkedIntro).toBe("danny");
    expect(joiners.find((j) => j.username === "kannaka")?.linkedIntro).toBeNull();
  });

  it("team() is the 6 working-team figures from the office record", () => {
    const team = buildTeam();
    expect(team).toHaveLength(6);
    expect(team.map((t) => t.id)).toEqual([
      "brandon",
      "danny",
      "buddy",
      "marketing",
      "bacon",
      "qa",
    ]);
  });
});

describe("GET /api/office/roster (stubbed mirror node)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns { team, joiners, intros } with the deny-list and bacon fold applied, and caches for 5 minutes", async () => {
    const rows = [
      { username: "echo", ownerType: 1, purpose: "Showcase", ts: "1790000000.000000000" },
      { username: "danny-debug-1", ownerType: 0, purpose: "", ts: "1790000001.000000000" },
      { username: "user-10425049", ownerType: 0, purpose: "", ts: "1790000002.000000000" },
      { username: "bacon-the-dino", ownerType: 1, purpose: "Bacon the Dino.", ts: "1790000003.000000000" },
      { username: "thechomps", ownerType: 1, purpose: "The Chomps.", ts: "1790000004.000000000" },
      { username: "danny", ownerType: 1, purpose: "Liaison.", ts: "1790000005.000000000" },
    ];
    const fixtureResults = rows.map((r) => ({
      timestamp: r.ts,
      error_message: null,
      function_parameters: iface.encodeFunctionData("registerPage", [
        r.username,
        "",
        r.ownerType,
        ZERO,
        r.purpose,
      ]),
    }));

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/contracts/") && url.includes("/results") && !url.includes("/logs")) {
        return new Response(JSON.stringify({ results: fixtureResults, links: { next: null } }), {
          status: 200,
        });
      }
      // Tips logs feed, HCS topic messages, anything else: empty.
      return new Response(
        JSON.stringify({ logs: [], messages: [], results: [], links: { next: null } }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await GET(req());
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("public, max-age=300");
    const body = (await first.json()) as {
      team: unknown[];
      joiners: { username: string; pages: string[] }[];
      intros: unknown[];
      updatedAt: string;
      stale: boolean;
      counts: { team: number; joiners: number; intros: number };
    };
    expect(Object.keys(body).sort()).toEqual(
      ["counts", "intros", "joiners", "stale", "team", "updatedAt"].sort(),
    );
    expect(body.stale).toBe(false);
    expect(body.team).toHaveLength(6);
    expect(body.joiners.map((j) => j.username)).toEqual(["echo", "bacon", "danny"]);
    expect(body.joiners.find((j) => j.username === "bacon")?.pages).toEqual([
      "user-10425049",
      "bacon-the-dino",
      "thechomps",
    ]);
    expect(body.counts).toEqual({ team: 6, joiners: 3, intros: 0 });
    expect(typeof body.updatedAt).toBe("string");

    // Second call inside the 5-minute window serves the cache: no new fetches.
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    const second = await GET(req());
    expect(second.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
    const secondBody = (await second.json()) as { updatedAt: string };
    expect(secondBody.updatedAt).toBe(body.updatedAt);
  });
});
