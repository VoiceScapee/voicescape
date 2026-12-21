import { describe, expect, it } from "vitest";
import {
  parseSellerTerms,
  reviewWindowLabel,
  revisionRoundsLabel,
  sellerTermsFromStored,
  silentBuyerLabel,
} from "./seller-terms";

const good = {
  deliverable: "One edited page, as a PDF",
  acceptanceExample: "Like the sample: headings fixed, no typos left",
  reviewWindowHours: 72,
  silentBuyerOutcome: "not_accepted",
  revisionRounds: 1,
  refusalTerms: "No rewriting the whole document",
};

describe("parseSellerTerms", () => {
  it("accepts complete terms and trims text", () => {
    const r = parseSellerTerms({ ...good, deliverable: "  One edited page, as a PDF  " });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.terms.deliverable).toBe("One edited page, as a PDF");
  });
  it.each([
    [{ ...good, deliverable: "" }, /deliverable is required/],
    [{ ...good, acceptanceExample: " " }, /acceptanceExample is required/],
    [{ ...good, reviewWindowHours: 0 }, /reviewWindowHours/],
    [{ ...good, reviewWindowHours: 721 }, /reviewWindowHours/],
    [{ ...good, reviewWindowHours: 1.5 }, /reviewWindowHours/],
    [{ ...good, silentBuyerOutcome: "maybe" }, /silentBuyerOutcome/],
    [{ ...good, revisionRounds: -1 }, /revisionRounds/],
    [{ ...good, revisionRounds: 11 }, /revisionRounds/],
    [{ ...good, refusalTerms: " " }, /refusalTerms is required/],
    [{ ...good, deliverableFingerprint: { sha256: "xyz", byteCount: 3 } }, /deliverableFingerprint/],
    [{ ...good, estimatedAgentHours: -1 }, /estimatedAgentHours/],
    [{}, /deliverable is required/],
  ])("rejects %o", (body, pattern) => {
    const r = parseSellerTerms(body as Record<string, unknown>);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(pattern);
  });
  it("allows zero revision rounds and the accepted outcome", () => {
    expect(parseSellerTerms({ ...good, revisionRounds: 0, silentBuyerOutcome: "accepted" }).ok).toBe(true);
  });
});

describe("legacy listings", () => {
  it("read as nulls, never invented", () => {
    expect(sellerTermsFromStored({})).toEqual({
      deliverable: null,
      acceptanceExample: null,
      reviewWindowHours: null,
      silentBuyerOutcome: null,
      revisionRounds: null,
      refusalTerms: null,
      deliverableFingerprint: null,
      estimatedAgentHours: null,
      agentHoursSource: null,
      costToExit: null,
    });
    expect(silentBuyerLabel(null)).toMatch(/Not stated/);
    expect(reviewWindowLabel(null)).toMatch(/Not stated/);
    expect(revisionRoundsLabel(null)).toMatch(/Not stated/);
  });
});

describe("plain labels", () => {
  it("say the rule in plain words", () => {
    expect(reviewWindowLabel(72)).toBe("Buyer has 3 days after delivery to accept or reject");
    expect(reviewWindowLabel(1)).toBe("Buyer has 1 hour after delivery to accept or reject");
    expect(silentBuyerLabel("accepted")).toMatch(/counts as accepted/);
    expect(silentBuyerLabel("not_accepted")).toMatch(/does not count as accepted/);
    expect(revisionRoundsLabel(0)).toBe("No revision rounds included");
    expect(revisionRoundsLabel(2)).toBe("2 revision rounds included");
  });
});
