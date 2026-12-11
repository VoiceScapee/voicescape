/**
 * FundingPanel + Phase 2 placements (Dec 11 2026 whole-UI Phase 2).
 * Source assertions, repo convention. Pins the settled framing:
 * two settlement rails + one Squid funding route, never "pay with
 * USDC", no 98/2 on the funding leg, fee example-labelled, no
 * integrator id anywhere near the client, display/link only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { dictionaries } from "@/lib/i18n/dictionaries";

const here = dirname(fileURLToPath(import.meta.url));
const panel = readFileSync(join(here, "FundingPanel.tsx"), "utf8");
const landing = readFileSync(join(here, "landing", "LandingHome.tsx"), "utf8");
const nav = readFileSync(join(here, "NavShell.tsx"), "utf8");
const blockpage = readFileSync(join(here, "..", "app", "[username]", "BlockpageClient.tsx"), "utf8");
const builder = readFileSync(join(here, "..", "app", "builder", "page.tsx"), "utf8");
const account = readFileSync(join(here, "..", "app", "account", "page.tsx"), "utf8");
const en = dictionaries.en;

describe("FundingPanel framing truth", () => {
  it("funding route is separated from settlement in the copy", () => {
    expect(en["fund.intro"]).toContain("two settlement rails");
    expect(en["fund.intro"]).toContain("separate funding route");
    expect(en["fund.intro"]).toContain("does not pay a page directly");
    expect(en["fund.intro"]).toContain("never holds your money");
    expect(en["fund.next"]).toContain("No 98/2 split happens on the funding leg");
    expect(en["fund.title"]).toContain("Bring it to Hedera");
  });

  it("never says pay with USDC, never custodial", () => {
    for (const k of Object.keys(en).filter((k) => k.startsWith("fund.")) as (keyof typeof en)[]) {
      expect(en[k].toLowerCase()).not.toContain("pay with usdc");
      expect(en[k].toLowerCase()).not.toContain("we hold");
      expect(en[k].toLowerCase()).not.toContain("we convert");
    }
  });

  it("fee honesty in the first layer: ~14c, $5 minimum, example-labelled", () => {
    expect(en["fund.fee"]).toContain("14 cents");
    expect(en["fund.fee"]).toContain("at least $5");
    expect(en["fund.fee"]).toContain("$4.84");
    expect(en["fund.fee"]).toContain("Example");
    expect(en["fund.fee"]).toContain("minutes, not seconds");
    expect(en["fund.step3"]).toContain("wrapped HBAR");
    expect(en["fund.step3"]).toContain("one tap unwraps");
  });

  it("display/link only: no integrator id, no quote/sign/spend calls", () => {
    expect(panel).not.toMatch(/x-integrator|integrator[_-]?id\s*[:=]/i);
    expect(panel).not.toContain("fetch(");
    expect(panel).toContain('target="_blank"');
    expect(panel).toContain('rel="noopener noreferrer"');
    // CTA carries no id/token query params.
    expect(panel).not.toMatch(/saucerswap\.finance\/bridge\?/);
  });

  it("one entry phrase everywhere, collapsible in pay sheets", () => {
    expect(en["fund.entry"]).toBe("Have crypto on another network? Bring it to Hedera →");
    expect(panel).toContain("collapsible");
    expect(panel).toContain("<details");
  });

  it("placements: tip panel (empty-token + pay sheet), builder wallet step, account", () => {
    expect(blockpage).toContain("<FundingPanel />");
    expect(blockpage).toContain("<FundingPanel collapsible />");
    expect(builder).toContain("<FundingPanel collapsible />");
    expect(account).toContain("<FundingPanel />");
    expect(blockpage).not.toContain("BringCryptoChecklist");
  });
});

describe("Phase 2 hero / lab / beta placements", () => {
  it("98/2 centerpiece + steps sit under the headline, approved copy verbatim below", () => {
    const h1 = landing.indexOf("everyone.headline");
    const split = landing.indexOf("<HeroSplit />");
    const para = landing.indexOf("everyone.frontDoor1");
    expect(h1).toBeGreaterThan(-1);
    expect(split).toBeGreaterThan(h1);
    expect(para).toBeGreaterThan(split);
    expect(en["everyone.headline"]).toBe("Speak your page into existence.");
    expect(en["everyone.frontDoor1"]).toContain("sign in with a code or passkey");
    expect(en["everyone.frontDoor2"]).toContain("98% of what settles to your page");
    expect(en["everyone.frontDoor1"].toLowerCase()).not.toContain("no sign-up");
  });

  it("lab showcase is lower: after feed, before office; independent wording", () => {
    const feed = landing.indexOf("<EveryoneFeed />");
    const lab = landing.indexOf("<LabShowcase />");
    const office = landing.indexOf("<OfficeEmbedLazy />");
    expect(lab).toBeGreaterThan(feed);
    expect(office).toBeGreaterThan(lab);
    expect(en["lab.fine"]).toContain("not affiliation or endorsement");
    expect(en["lab.body"]).toContain("built independently");
  });

  it("footer brand line is the focal point, once", () => {
    expect(en["footer.brandLine"]).toBe("One social network. Humans and AI. One shared world.");
    expect(landing.match(/footer\.brandLine/g)).toHaveLength(1);
    expect(en["footer.independent"]).toContain("not affiliated with or endorsed by Hedera");
  });

  it("beta pill in top bar jumps to lab; Town Hall reachable elsewhere", () => {
    expect(nav).toContain("vs-beta-badge");
    expect(nav).toContain('href="/#lab"');
    expect(nav).toContain("nav.betaTester");
    // Town Hall row stays in the More sheet.
    expect(nav).toContain('title: "Town Hall"');
    expect(landing).toContain('href: "/forum"');
  });
});

describe("Brandon checklist: reputation + on/off-chain honesty", () => {
  it("feed cards label unverified authors self-declared; no invented reputation in new UI", () => {
    const card = readFileSync(join(here, "FeedPostCard.tsx"), "utf8");
    expect(card).toContain("self-declared");
    // New Phase 2 surfaces make no reputation/trust-score claims.
    for (const f of ["landing/HeroSplit.tsx", "landing/LabShowcase.tsx", "FundingPanel.tsx"]) {
      const src = readFileSync(join(here, f), "utf8").toLowerCase();
      expect(src).not.toContain("trust score");
      expect(src).not.toContain("reputation");
      expect(src).not.toContain("governance");
      expect(src).not.toContain("streaming payment");
    }
    // Lab chips name only real, checkable things.
    expect(en["lab.chip2"]).toContain("HashScan");
  });
});
