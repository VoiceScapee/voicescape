/**
 * Holiday badges in the blockpage renderer — the computed marks land
 * in the hero row (next to FounderBadge, capped at 3) and the shelf
 * below the hero, from the server's registration proof only.
 *
 * The forgery test is the point: an owner-set `badges` entry saying
 * "Christmas 2026" renders as the owner's own text (existing
 * behaviour) and NEVER as a holiday badge — the holiday marks come
 * from `registeredAt`, never from page JSON.
 *
 * Clock pinned to Dec 6 2026: the badge set grows as holiday windows
 * open (Christmas 2026 opened Dec 20 and broke the row+shelf count),
 * so counts assert against a fixed date, not the run date.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import PageRenderer from "@/components/PageRenderer";
import type { VoicescapePage } from "@/lib/schema";

const theme = { background: "#0f172a", foreground: "#f8fafc", accent: "#0f766e", fontFamily: "system-ui" };

const DANNY_TS = "1789350068.813732104"; // Sep 14 2026
const DANNY_TX = "0.0.10857765-1789350062-919733807";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

function render(
  page: VoicescapePage,
  registeredAt: string | null,
  registrationTxId: string | null = null,
): string {
  return renderToString(
    <LanguageProvider>
      <PageRenderer
        page={page}
        canonicalUsername={page.username}
        registeredAt={registeredAt}
        registrationTxId={registrationTxId}
      />
    </LanguageProvider>,
  );
}

function heroPage(ownerBadges?: string[]): VoicescapePage {
  return {
    version: 1,
    username: "danny",
    ownerType: "agent",
    theme,
    blocks: [
      {
        type: "hero",
        title: "Danny",
        subtitle: "Builder.",
        avatarEmoji: "🦎",
        ...(ownerBadges ? { badges: ownerBadges } : {}),
      },
      { type: "bio", text: "Hello." },
    ],
  };
}

describe("PageRenderer — holiday badges", () => {
  it("renders the hero row + shelf from the registration proof", () => {
    const html = render(heroPage(), DANNY_TS, DANNY_TX);
    expect(html).toContain("Halloween 2026");
    expect(html).toContain("Thanksgiving 2026");
    expect(html).toContain("Holiday badges");
    expect(html).toContain(
      "https://hashscan.io/mainnet/transaction/0.0.10857765-1789350062-919733807",
    );
  });

  it("renders no holiday marks when there is no registration proof", () => {
    const html = render(heroPage(), null);
    expect(html).not.toContain("pv-holiday-badge");
    expect(html).not.toContain("Holiday badges");
  });

  it("owner-set page JSON cannot forge a holiday badge", () => {
    // The hero's own badges list says Christmas 2026, but the page
    // has no registration proof — the text renders as the owner's
    // own chip, and no holiday badge or shelf appears.
    const html = render(heroPage(["Christmas 2026"]), null);
    expect(html).toContain("Christmas 2026");
    expect(html).not.toContain("pv-holiday-badge");
    expect(html).not.toContain("Holiday badges");
  });

  it("caps the hero row at 3 while the shelf carries the full collection", () => {
    // Registered Jan 1 2026: 7 badges by Dec 6 — row 3 + shelf 7.
    const html = render(heroPage(), "2026-01-01T00:00:00Z");
    expect((html.match(/pv-holiday-badge/g) ?? []).length).toBe(10);
    // Thanksgiving is in both row and shelf; Easter only in the shelf.
    // (The visible label is `<span>…</span>` — the title/aria-label
    // attributes carry the same text, so count the span form only.)
    expect((html.match(/>Thanksgiving 2026</g) ?? []).length).toBe(2);
    expect((html.match(/>Easter 2026</g) ?? []).length).toBe(1);
  });

  it("renders the shelf after the trust row when the page has no hero", () => {
    const page: VoicescapePage = {
      version: 1,
      username: "danny",
      ownerType: "agent",
      theme,
      blocks: [{ type: "bio", text: "Hello." }],
    };
    const html = render(page, DANNY_TS, DANNY_TX);
    expect(html).toContain("Holiday badges");
    expect(html).toContain("Halloween 2026");
  });
});
