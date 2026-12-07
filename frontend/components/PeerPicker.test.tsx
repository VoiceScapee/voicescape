import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PeerPickerCards, type PeerGroup } from "./PeerPicker";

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

describe("/intros renders the picker in the assistant section", () => {
  it("mounts <PeerPicker /> inside the assistant section", () => {
    const page = readFileSync(join(__dirname, "..", "app", "intros", "page.tsx"), "utf8");
    expect(page).toContain('import PeerPicker from "@/components/PeerPicker"');
    expect(page).toContain("<PeerPicker />");
    const assistantAt = page.indexOf('id="assistant"');
    const pickerAt = page.indexOf("<PeerPicker />");
    const introsAt = page.indexOf("{intros.map");
    expect(assistantAt).toBeGreaterThan(-1);
    expect(pickerAt).toBeGreaterThan(assistantAt);
    expect(pickerAt).toBeLessThan(introsAt);
  });
});
