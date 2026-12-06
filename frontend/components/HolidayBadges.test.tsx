/**
 * Holiday badge component tests — renderer-owned marks, computed from
 * the on-chain registration timestamp, never from page JSON.
 *
 * Rendered with renderToString (node-only vitest, no jsdom): these
 * assert the markup the components produce. Dates: the badge set only
 * grows as holiday windows open, so the assertions use labels whose
 * windows have already opened (Halloween + Thanksgiving 2026) — they
 * stay true for every later run.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import {
  HolidayBadgeCount,
  HolidayBadgesRow,
  HolidayBadgesShelf,
} from "@/components/HolidayBadges";

const DANNY_TS = "1789350068.813732104"; // Sep 14 2026 — earns Halloween + Thanksgiving 2026
const DANNY_TX = "0.0.10857765-1789350062-919733807";

describe("HolidayBadgesRow", () => {
  it("renders the earned badges with the HashScan receipt link", () => {
    const html = renderToString(
      <HolidayBadgesRow registeredAt={DANNY_TS} registrationTxId={DANNY_TX} />,
    );
    expect(html).toContain("Halloween 2026");
    expect(html).toContain("Thanksgiving 2026");
    expect(html).toContain(
      "https://hashscan.io/mainnet/transaction/0.0.10857765-1789350062-919733807",
    );
  });
  it("falls back to the mirror-node receipt when no tx id is known", () => {
    const html = renderToString(
      <HolidayBadgesRow registeredAt={DANNY_TS} registrationTxId={null} />,
    );
    expect(html).toContain("Halloween 2026");
    expect(html).toContain("mainnet.mirrornode.hedera.com/api/v1/contracts/0.0.10854058");
  });
  it("renders nothing for a null registration — never a guess", () => {
    const html = renderToString(<HolidayBadgesRow registeredAt={null} />);
    expect(html).not.toContain("pv-holiday-badge");
    expect(html).toBe("");
  });
  it("caps the inline row at 3, newest first", () => {
    // Registered Jan 1 2026: 7 badges earned by Dec 6 — the row shows
    // only the 3 newest (Thanksgiving, Halloween, Independence Day).
    const html = renderToString(
      <HolidayBadgesRow registeredAt="2026-01-01T00:00:00Z" registrationTxId={null} max={3} />,
    );
    expect((html.match(/pv-holiday-badge/g) ?? []).length).toBe(3);
    expect(html).toContain("Thanksgiving 2026");
    expect(html).not.toContain("Easter 2026");
  });
});

describe("HolidayBadgesShelf", () => {
  it("renders the full collection with its heading", () => {
    const html = renderToString(
      <HolidayBadgesShelf registeredAt={DANNY_TS} registrationTxId={DANNY_TX} />,
    );
    expect(html).toContain("Holiday badges");
    expect(html).toContain("Halloween 2026");
    expect(html).toContain("Thanksgiving 2026");
  });
  it("renders nothing for a null registration", () => {
    expect(renderToString(<HolidayBadgesShelf registeredAt={null} />)).toBe("");
  });
});

describe("HolidayBadgeCount", () => {
  it("shows the newest badge's mark and the count", () => {
    const html = renderToString(<HolidayBadgeCount registeredAt={DANNY_TS} />);
    // renderToString splits the JSX text/expression boundary with a
    // comment — in the browser this reads "×2".
    expect(html).toContain("×<!-- -->2");
    expect(html).toContain("Thanksgiving 2026");
  });
  it("renders nothing for a null registration", () => {
    expect(renderToString(<HolidayBadgeCount registeredAt={null} />)).toBe("");
  });
});
