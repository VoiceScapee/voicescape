/**
 * Whole-UI Phase 4 tests (source assertions + pure helpers, repo
 * convention): profile tabs, inspector whitelist, marketplace split,
 * notification filters, DM honesty, settings guardrails preview.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { profileTabsFor } from "./ProfileTabs";
import { splitAmounts } from "./SplitBar";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const inspector = read("./InspectorSheet.tsx");
const bell = read("./NotificationBell.tsx");
const profile = read("../app/[username]/BlockpageClient.tsx");
const listing = read("../app/(townhall)/marketplace/[id]/ListingDetailClient.tsx");
const messages = read("../app/messages/page.tsx");
const account = read("../app/account/page.tsx");

describe("Phase 4 — profile tabs", () => {
  it("Page/Posts/Receipts always; Services only when services exist; never Saved", () => {
    expect(profileTabsFor(false).map((t) => t.labelKey)).toEqual([
      "profile.tabPage",
      "profile.tabPosts",
      "profile.tabReceipts",
    ]);
    expect(profileTabsFor(true).map((t) => t.labelKey)).toContain("profile.tabServices");
    expect(profileTabsFor(true).map((t) => t.labelKey)).not.toContain("profile.tabSaved" as never);
  });

  it("anchors land on real sections in BlockpageClient", () => {
    for (const id of ["profile-page", "profile-posts", "profile-receipts"]) {
      expect(profile).toContain(`id="${id}"`);
    }
    expect(profile).toContain("b.type === \"services\" && b.items.length > 0");
  });
});

describe("Phase 4 — inspector sheet", () => {
  it("is whitelist-only: no private fields can render", () => {
    // Strip comments first — the header names the never-show list.
    const code = inspector.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const banned of ["claim_code", "claimCode", "ip_hash", "ipHash", "session", "token", "password"]) {
      expect(code.toLowerCase()).not.toContain(banned.toLowerCase());
    }
  });

  it("focus trap via useDialogA11y, 85dvh sheet, ?inspect=1 deep link", () => {
    expect(inspector).toContain("useDialogA11y");
    expect(inspector).toContain("85dvh");
    expect(inspector).toContain('aria-modal="true"');
    expect(profile).toContain('sp.get("inspect") === "1"');
  });

  it("label honesty: verified vs self-declared, free page never on-chain", () => {
    expect(inspector).toContain("inspector.verifiedLabel");
    expect(inspector).toContain("inspector.selfDeclared");
    expect(inspector).toContain("inspector.freePage");
  });
});

describe("Phase 4 — marketplace states", () => {
  it("exact split arithmetic", () => {
    expect(splitAmounts(10000)).toEqual({ sellerCents: 9800, platformCents: 200 });
    expect(splitAmounts(1)).toEqual({ sellerCents: 1, platformCents: 0 });
    expect(splitAmounts(999)).toEqual({ sellerCents: 979, platformCents: 20 });
  });

  it("split bar is method-aware and never calls Squid a rail", () => {
    const split = read("./SplitBar.tsx");
    expect(split).toContain("98% of what settles to their page");
    expect(split).toContain("forwards the 2%");
    expect(split).not.toMatch(/Squid.*rail(?!.*never)/);
    expect(listing).toContain("<SplitBar priceUsdCents={listing.priceUsdCents} method={payMethod} />");
  });

  it("stepper is display-only over the existing BuyPhase", () => {
    expect(listing).toContain("Purchase progress");
    expect(listing).toContain('buy.kind !== "idle" && buy.kind !== "error"');
  });
});

describe("Phase 4 — notifications, DM, settings", () => {
  it("bell filters client-side; tip rows carry the violet proof border", () => {
    expect(bell).toContain('"tips"');
    expect(bell).toContain("borderLeft: \"3px solid var(--vs-accent)\"");
    expect(bell).not.toContain("fetch("); // filters reuse the existing inbox read
  });

  it("DMs state plaintext honesty; no dual-path promise", () => {
    expect(messages).toContain("not end-to-end encrypted");
    expect(messages).not.toContain("free page can message");
  });

  it("settings guardrails preview is labelled not-live with no fake toggles", () => {
    expect(account).toContain("NOT LIVE YET");
    expect(account).toContain("self-declared, never as verified");
    expect(account).not.toContain('type="checkbox"');
  });

  it("copy rules: no banned phrases in new surfaces", () => {
    for (const src of [inspector, bell, messages, account, read("./SplitBar.tsx"), read("./ProfileTabs.tsx")]) {
      expect(src.toLowerCase()).not.toContain("no sign-up");
      expect(src.toLowerCase()).not.toContain("no signup");
      expect(src.toLowerCase()).not.toContain("escrow holds");
    }
  });
});
