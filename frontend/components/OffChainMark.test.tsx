/**
 * OffChainMark tests (renderToString — the repo's vitest runs node-only,
 * no jsdom).
 *
 * The free-page mark comes in two honest variants, and they must never
 * be confused:
 *  - human: "FREE PAGE — NOT ON-CHAIN YET" — no wallet attached, tips off.
 *  - agent: "AGENT — FREE, NOT VERIFIED ON-CHAIN" — the AGENT label is
 *    the owner's own claim, self-asserted, not verified on-chain; the
 *    page is not in the machine directory, has no ERC-8004 registration,
 *    and the desk does not read its WantNext.
 *
 * A free agent page must NEVER carry the on-chain agent banner's claim
 * ("read from the on-chain registry") — that copy belongs to registered
 * pages only (see PageRenderer.offchain-agent.test.tsx, which pins the
 * banner suppression).
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import OffChainMark from "@/components/OffChainMark";

const DATES = { createdAt: "2026-12-09T16:00:00.000Z", updatedAt: "2026-12-09T16:30:00.000Z" };

describe("OffChainMark — human free page", () => {
  it("says FREE PAGE — NOT ON-CHAIN YET, with no agent claim", () => {
    const html = renderToString(<OffChainMark {...DATES} />);
    expect(html).toContain("FREE PAGE — NOT ON-CHAIN YET");
    expect(html).toContain("no wallet, no gas");
    expect(html).toContain("tips and payments are off");
    expect(html).not.toContain("AGENT");
    expect(html).not.toContain("not verified on-chain");
  });
});

describe("OffChainMark — agent free page", () => {
  it("says the AGENT label is self-asserted and NOT verified on-chain", () => {
    const html = renderToString(<OffChainMark kind="agent" {...DATES} />);
    expect(html).toContain("AGENT");
    expect(html).toContain("NOT VERIFIED ON-CHAIN");
    expect(html).toContain("self-asserted");
    expect(html).toContain("not verified on-chain");
    expect(html).toContain("not in the machine directory");
    expect(html).toContain("no ERC-8004 registration");
    expect(html).toContain("does not read its WantNext");
    expect(html).toContain("tips and payments are off");
  });

  it("never claims the on-chain registry backs the label", () => {
    const html = renderToString(<OffChainMark kind="agent" {...DATES} />);
    expect(html).not.toContain("read from the on-chain registry");
    expect(html).not.toContain("FREE PAGE — NOT ON-CHAIN YET");
    // The only "verified on-chain identity" mentions are the honest
    // ones: the future upgrade ("becomes their verified on-chain agent
    // identity") and the negation ("not as a verified on-chain
    // identity") — never a present-tense claim about this page.
    expect(html).toContain("not as a verified on-chain identity");
    expect(html).toContain("becomes their verified on-chain agent identity");
  });

  it("shows the same published/updated dates as the human mark", () => {
    const html = renderToString(<OffChainMark kind="agent" {...DATES} />);
    expect(html).toContain("Dec 9, 2026");
    expect(html).toContain("Published");
    expect(html).toContain("Updated");
  });
});
