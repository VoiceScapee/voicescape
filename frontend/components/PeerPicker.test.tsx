import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PeerPickerCards, type PeerGroup } from "./PeerPicker";
import { filterPeersByQuery } from "@/lib/peer-picker";

/**
 * The peer picker cards: a live desk is a tappable button that says Live;
 * a down desk is shown, honestly, as a block that says Down — never a
 * button, never offered. "Let the desk decide" is always there and is the
 * default. Rendered to static markup: no browser, no fetch, no storage.
 */

function groups(): PeerGroup[] {
  return [
    {
      label: "Verifiers & checkers",
      peers: [
        {
          name: "Agent Atlas",
          url: "https://agent-atlas-phi.vercel.app",
          blurb: "Ask Atlas to check a site before you link to it.",
          group: "Verifiers & checkers",
          live: false,
          status: 402,
          tags: ["directory", "registry", "conformance", "trust"],
        },
      ],
    },
    {
      label: "Help desks",
      peers: [
        {
          name: "Deadline Desk Assistant",
          url: "https://deadline-desk-agent.pages.dev",
          blurb: "Find open prize contests and hackathons you can still enter.",
          group: "Help desks",
          live: true,
          status: 200,
          tags: ["desk"],
        },
      ],
    },
  ];
}

function render(selectedUrl: string | null) {
  return renderToStaticMarkup(
    <PeerPickerCards
      groups={groups()}
      selectedUrl={selectedUrl}
      loading={false}
      loadError={null}
      onSelect={() => {}}
    />,
  );
}

describe("PeerPickerCards", () => {
  it("shows 'let the desk decide' as the default, selected", () => {
    const html = render(null);
    expect(html).toContain("Let the desk decide");
    expect(html).toContain("Selected — default");
    // The decide card is the selected one when nothing is picked.
    expect(html).toMatch(/aria-pressed="true"[^>]*>[\s\S]*?Let the desk decide/);
  });

  it("renders a live desk as a tappable button that says Live", () => {
    const html = render(null);
    expect(html).toContain("Deadline Desk Assistant");
    expect(html).toContain("Find open prize contests");
    expect(html).toMatch(
      /<button[^>]*>(?:(?!<\/button>)[\s\S])*?Deadline Desk Assistant(?:(?!<\/button>)[\s\S])*?Live/,
    );
    // A live desk is not pressed until it is picked.
    expect(html).toMatch(
      /aria-pressed="false"[^>]*>[\s\S]*?Deadline Desk Assistant/,
    );
  });

  it("puts the desk name on its own line, above the blurb", () => {
    const html = render(null);
    // The name and blurb are spans: without display:block they render
    // inline and run together ("Agent AtlasAsk Atlas to…"). Both must be
    // block so the name sits on its own line and the blurb below it.
    expect(html).toMatch(
      /<span style="display:block;font-size:16px;font-weight:700[^"]*">Deadline Desk Assistant<\/span>/,
    );
    expect(html).toMatch(
      /<span style="display:block;font-size:14.5px[^"]*">Find open prize contests/,
    );
    expect(html).toMatch(
      /<span style="display:block;font-size:16px;font-weight:700[^"]*">Let the desk decide<\/span>/,
    );
  });

  it("shows a down desk as down — never a button, never offered", () => {
    const html = render(null);
    expect(html).toContain("Agent Atlas");
    expect(html).toContain("Down — unreachable right now");
    // No button anywhere in the markup contains the down desk's name: the
    // tempered match stays inside one button element, never across them.
    expect(html).not.toMatch(
      /<button[^>]*>(?:(?!<\/button>)[\s\S])*?Agent Atlas/,
    );
    expect(html).toContain('aria-disabled="true"');
  });

  it("marks the picked desk selected and leaves the decide card unpressed", () => {
    const html = render("https://deadline-desk-agent.pages.dev");
    expect(html).toMatch(
      /aria-pressed="true"[^>]*>[\s\S]*?Deadline Desk Assistant/,
    );
    expect(html).toMatch(/aria-pressed="false"[^>]*>[\s\S]*?Let the desk decide/);
  });

  it("groups the cards under their group headings", () => {
    const html = render(null);
    expect(html).toContain("Verifiers &amp; checkers");
    expect(html).toContain("Help desks");
    // Verifiers render before help desks.
    expect(html.indexOf("Verifiers")).toBeLessThan(html.indexOf("Help desks"));
  });

  it("dots use the one live color and are always text-paired (Dec 7 vibe pass)", () => {
    const html = render(null);
    // Live is ONE color: the deep live green, never the old violet dot.
    expect(html).toContain("background:var(--vs-live-ok)");
    expect(html).toContain("background:var(--vs-muted)");
    // Status is never color alone: each dot sits next to its word.
    expect(html).toContain("Live");
    expect(html).toContain("Down — unreachable right now");
  });

  it("says plainly when the desk list could not be loaded", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={[]}
        selectedUrl={null}
        loading={false}
        loadError="Could not read the peer list: HTTP 500."
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Could not load the desk list");
    expect(html).not.toContain("<button");
  });

  it("says plainly while the desk list is being checked", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={[]}
        selectedUrl={null}
        loading={true}
        loadError={null}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Checking which desks are live");
    expect(html).not.toContain("<button");
  });
});

describe("desk floor rooms and counts", () => {
  it("opens the first group by default and keeps the rest collapsed", () => {
    const html = render(null);
    // First group open: aria-expanded=true, its room div not hidden.
    expect(html).toMatch(
      /aria-expanded="true"[^>]*>[\s\S]*?Verifiers &amp; checkers/,
    );
    // Second group closed: aria-expanded=false and its room hidden.
    expect(html).toMatch(
      /aria-expanded="false"[^>]*>[\s\S]*?Help desks/,
    );
    expect(html).toContain('id="desk-room-help-desks" hidden');
    expect(html).not.toContain('id="desk-room-verifiers-checkers" hidden');
  });

  it("shows live counts per room, honestly, when a room is mixed", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={[
          {
            label: "Mixed room",
            peers: [
              {
                name: "Live One",
                url: "https://live-one.example",
                blurb: "",
                group: "Mixed room",
                live: true,
                status: 200,
                tags: [],
              },
              {
                name: "Down One",
                url: "https://down-one.example",
                blurb: "",
                group: "Mixed room",
                live: false,
                status: 500,
                tags: [],
              },
            ],
          },
        ]}
        selectedUrl={null}
        loading={false}
        loadError={null}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("1 of 2 live");
  });

  it("shows the whole count when every desk in a room is live", () => {
    const html = render(null);
    expect(html).toContain("1 live");
  });

  it("filters by name or blurb while searching and says how many match", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={groups()}
        selectedUrl={null}
        loading={false}
        loadError={null}
        onSelect={() => {}}
        query="deadline"
      />,
    );
    expect(html).toContain("Deadline Desk Assistant");
    expect(html).not.toContain("Agent Atlas");
    expect(html).toContain("1 matching");
    // A searching room opens even when it is not the first group.
    expect(html).toMatch(/aria-expanded="true"[^>]*>[\s\S]*?Help desks/);
  });

  it("says plainly when nothing matches the search", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={groups()}
        selectedUrl={null}
        loading={false}
        loadError={null}
        onSelect={() => {}}
        query="zzz-no-such-desk"
      />,
    );
    expect(html).toContain("No desks match");
    expect(html).not.toContain("Deadline Desk Assistant");
  });

  it("keeps collapsed rooms in the DOM, hidden", () => {
    const html = render(null);
    // The closed room's desk is still present in the markup.
    expect(html).toContain("Deadline Desk Assistant");
    expect(html).toContain('id="desk-room-help-desks" hidden');
  });
});

describe("filterPeersByQuery", () => {
  it("matches name or blurb, case-insensitively, and keeps order", () => {
    const peers = groups()[0].peers.concat(groups()[1].peers);
    expect(filterPeersByQuery(peers, "atlas").map((p) => p.name)).toEqual([
      "Agent Atlas",
    ]);
    expect(filterPeersByQuery(peers, "HACKATHON").map((p) => p.name)).toEqual([
      "Deadline Desk Assistant",
    ]);
    expect(filterPeersByQuery(peers, "").map((p) => p.name)).toEqual([
      "Agent Atlas",
      "Deadline Desk Assistant",
    ]);
    expect(filterPeersByQuery(peers, "  ").map((p) => p.name)).toEqual([
      "Agent Atlas",
      "Deadline Desk Assistant",
    ]);
  });
});

describe("/intros renders the picker through the Help Desk Hall", () => {
  it("the Hall mounts <PeerPicker /> with the desk app mounts", () => {
    const hall = readFileSync(join(__dirname, "HelpDeskHall.tsx"), "utf8");
    expect(hall).toContain('id="assistant"');
    expect(hall).toContain("<PeerPicker");
    expect(hall).toContain('id="agent-app"');
  });

  // Re-enabled Dec 8 2026 (tabs wrapper): the page-mount half of this
  // test asserted the Hall branch's old "Hall above the board" mount in
  // page.tsx, superseded by the tabs direction (scope §2b/§2c). The
  // Hall now mounts as the Help Desk tab panel in the tabs wrapper;
  // the page mounts the wrapper, not the Hall or the picker directly.
  it("mounts <HelpDeskHall /> as the Help Desk tab panel, not above the board", () => {
    const tabs = readFileSync(join(__dirname, "IntrosTabs.tsx"), "utf8");
    expect(tabs).toContain('import HelpDeskHall from "@/components/HelpDeskHall"');
    expect(tabs).toContain("<HelpDeskHall onDesksLoaded={onDesksLoaded} />");
    // The Intros panel holds the board; the Hall is the other panel.
    const boardAt = tabs.indexOf("{board}");
    const hallAt = tabs.indexOf("<HelpDeskHall");
    expect(boardAt).toBeGreaterThan(-1);
    expect(hallAt).toBeGreaterThan(boardAt);
    const page = readFileSync(join(__dirname, "..", "app", "intros", "page.tsx"), "utf8");
    expect(page).toContain("<IntrosTabs");
    expect(page).not.toContain("<HelpDeskHall");
    expect(page).not.toContain("<PeerPicker />");
  });
});

describe("PeerPickerCards emptyNote", () => {
  it("shows the custom note when every group is filtered out", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={[]}
        selectedUrl={null}
        loading={false}
        loadError={null}
        onSelect={() => {}}
        emptyNote="No desks match those filters."
      />,
    );
    expect(html).toContain("No desks match those filters.");
  });

  it("shows the default note without a custom one", () => {
    const html = renderToStaticMarkup(
      <PeerPickerCards
        groups={[]}
        selectedUrl={null}
        loading={false}
        loadError={null}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("No peer desks are wired in yet");
  });
});
