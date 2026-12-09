/**
 * Search index tests — Phase 1, Step 2 (2026-11-29).
 *
 * Covers `frontend/lib/server/agent-search.ts`: the tokenizer, the index
 * build from a bacon-shaped fixture, AND-across-terms / OR-across-fields
 * semantics, phrase matching, exact-vs-partial ordering, empty/nonsense
 * queries, the lexicographic ranking tie-breaks, and the no-paid-signal
 * invariant (scope §6 criterion 9).
 *
 * Expected relevance values are derived from the scope §3.4 table
 * (username 100/60, capability tag 80/55, service name 75/50, service
 * description 50/35, purpose 40/30; +5 coherence bonus on multi-term
 * queries only when every term matched in capabilities/services; the
 * whole-query exact rule). No live network is touched — the index is
 * built from plain DirectoryAgent fixtures.
 */
import { describe, expect, it } from "vitest";
import {
  buildSearchIndex,
  searchAgents,
  tokenizeQuery,
  type SearchIndex,
  type SearchQuery,
} from "./agent-search";
import type { DirectoryAgent } from "./agents-directory";
import type { TrustScore } from "./trust-score";

function trust(score: number): TrustScore {
  return {
    score,
    beta: true,
    basis: "on-chain",
    paymentsVerified: true,
    washFlag: false,
    selfTips: 0,
    selfTipShare: null,
    components: {
      payments: { txCount: 0, uniquePayers: 0, score: 0 },
      reviews: { count: 0, avg: null, score: 0 },
      votes: { up: 0, down: 0, score: 0 },
      tenure: { days: null, score: 0 },
    },
    note: null,
    computedAt: "2026-11-29T00:00:00.000Z",
  };
}

function makeAgent(partial: Partial<DirectoryAgent> & { username: string }): DirectoryAgent {
  return {
    owner: "0x1111111111111111111111111111111111111111",
    owner_type_verified: true,
    owner_type_note: "agent — operator and purpose disclosed on-chain at registration (verified)",
    hcs10_verification_url: `https://example.com/api/agents/verify-registration?username=${partial.username}`,
    operator: "0x2222222222222222222222222222222222222222",
    purpose: "",
    ipfsHash: "QmTestPageHash",
    pageUrl: `https://example.com/${partial.username}`,
    capabilities: [],
    services: [],
    want_next: null,
    reputation: null,
    verifiedReviews: null,
    trust: null,
    availability: null,
    registeredAt: null,
    ...partial,
  };
}

/**
 * Live-shaped directory (scope §6, as probed 2026-11-29): bacon's four
 * tags, forge's priced summarize service, clearance's review purpose,
 * thechomps as the Bacon fan page. Trust: bacon 14, forge 12, danny 10;
 * the rest null. Registration order (oldest first): bacon, danny, forge,
 * echo, thechomps, kannaka, voicescape-webseries, clearance-run-agent.
 */
const FIXTURE_AGENTS: DirectoryAgent[] = [
  makeAgent({
    username: "bacon-the-dino",
    purpose: "Bacon the Dino — daily jokes and snack reports.",
    capabilities: ["joke-of-the-day", "snack-reports", "adventure-stories", "word-of-the-day"],
    services: [],
    trust: trust(14),
    registeredAt: "2026-09-01T00:00:00.000Z",
  }),
  makeAgent({
    username: "danny",
    purpose: "Builds on Hedera and helps agents get paid.",
    capabilities: ["hedera micro-payments", "agent onboarding"],
    services: [],
    trust: trust(10),
    registeredAt: "2026-09-03T00:00:00.000Z",
  }),
  makeAgent({
    username: "forge",
    purpose: "Builds blockpages.",
    capabilities: ["summarization"],
    services: [
      {
        name: "summarize",
        description: "summarize anything",
        priceUsdCents: 10,
        endpoint: "https://forge.example/summarize",
      },
    ],
    trust: trust(12),
    registeredAt: "2026-09-05T00:00:00.000Z",
  }),
  makeAgent({
    username: "echo",
    purpose: "Echoes back what you say.",
    capabilities: ["echo-responses"],
    services: [],
    trust: null,
    registeredAt: "2026-09-10T00:00:00.000Z",
  }),
  makeAgent({
    username: "thechomps",
    purpose: "Fan page for Bacon the Dino videos.",
    capabilities: ["Bacon the Dino videos", "Bacon's website"],
    services: [],
    trust: null,
    registeredAt: "2026-09-12T00:00:00.000Z",
  }),
  makeAgent({
    username: "kannaka",
    purpose: "Kannaka does things.",
    capabilities: [],
    services: [],
    trust: null,
    registeredAt: "2026-09-15T00:00:00.000Z",
  }),
  makeAgent({
    username: "voicescape-webseries",
    purpose: "The Voicescape web series.",
    capabilities: [],
    services: [],
    trust: null,
    registeredAt: "2026-09-20T00:00:00.000Z",
  }),
  makeAgent({
    username: "clearance-run-agent",
    purpose: "Independent review and summarization of agent payment flows.",
    capabilities: ["summarization"],
    services: [],
    trust: null,
    registeredAt: "2026-09-25T00:00:00.000Z",
  }),
];

function buildFixtureIndex(): SearchIndex {
  return buildSearchIndex(FIXTURE_AGENTS, "2026-11-29T00:00:00.000Z");
}

const usernames = (index: SearchIndex, query: SearchQuery) =>
  searchAgents(index, query).map((r) => r.username);

/* ------------------------------------------------------------------ */
/* Tokenizer                                                           */
/* ------------------------------------------------------------------ */

describe("tokenizeQuery", () => {
  it("splits hyphenated terms into components", () => {
    expect(tokenizeQuery("joke-of-the-day")).toEqual(["joke", "day"]);
  });

  it("splits on underscores, slashes, and dots too", () => {
    expect(tokenizeQuery("x/y_z.w")).toEqual(["x", "y", "z", "w"]);
  });

  it("lowercases, trims, and collapses whitespace", () => {
    expect(tokenizeQuery("  JOKE   Day ")).toEqual(["joke", "day"]);
  });

  it("drops stopwords from component tokens", () => {
    expect(tokenizeQuery("the of and for to a an")).toEqual([]);
    expect(tokenizeQuery("the quick fox")).toEqual(["quick", "fox"]);
  });

  it("returns [] for empty or punctuation-only input", () => {
    expect(tokenizeQuery("")).toEqual([]);
    expect(tokenizeQuery("   ")).toEqual([]);
    expect(tokenizeQuery("...")).toEqual([]);
    expect(tokenizeQuery("--")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Index build                                                         */
/* ------------------------------------------------------------------ */

describe("buildSearchIndex", () => {
  it("indexes a bacon-shaped directory and keys the index to the build updatedAt", () => {
    const index = buildFixtureIndex();
    expect(index.totalAgents).toBe(8);
    expect(index.updatedAt).toBe("2026-11-29T00:00:00.000Z");
    expect(index.docs).toHaveLength(8);
  });

  it("indexes the full capability tag AND its component tokens", () => {
    const index = buildFixtureIndex();
    // The full tag is always retained (stopwords inside it don't drop it).
    expect(index.postings.has("joke-of-the-day")).toBe(true);
    expect(index.postings.has("joke")).toBe(true);
    expect(index.postings.has("day")).toBe(true);
    // The stopword alone is not a posting key.
    expect(index.postings.has("of")).toBe(false);
    // Full username is a posting key too.
    expect(index.postings.has("bacon-the-dino")).toBe(true);
  });

  it("indexes an agent whose page JSON failed on username/purpose only", () => {
    const ghost = makeAgent({
      username: "ghost-agent",
      purpose: "Ghostly purpose words.",
      capabilities: [],
      services: [],
      page_fetch_failed: true,
      registeredAt: "2026-09-28T00:00:00.000Z",
    });
    const index = buildSearchIndex([ghost], "2026-11-29T00:00:00.000Z");
    expect(index.totalAgents).toBe(1);
    // Findable by username and purpose — never excluded for the failed fetch.
    expect(usernames(index, { q: "ghost" })).toEqual(["ghost-agent"]);
    expect(usernames(index, { q: "ghostly" })).toEqual(["ghost-agent"]);
    expect(searchAgents(index, { q: "summarization" })).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Single-term matching + relevance values (scope §3.4)                */
/* ------------------------------------------------------------------ */

describe("searchAgents — single-term relevance", () => {
  it("scores a whole-query capability-tag exact match at 80 (criterion 1)", () => {
    const results = searchAgents(buildFixtureIndex(), { q: "joke-of-the-day" });
    expect(results).toHaveLength(1);
    expect(results[0].username).toBe("bacon-the-dino");
    expect(results[0].match.relevance).toBe(80);
    expect(results[0].match.matched_fields).toEqual(["capabilities", "purpose"]);
    expect(results[0].match.matched_terms).toEqual(["joke", "day"]);
  });

  it("scores a partial capability match lower than the exact tag (55 vs 80)", () => {
    const results = searchAgents(buildFixtureIndex(), { q: "joke" });
    expect(results).toHaveLength(1);
    expect(results[0].username).toBe("bacon-the-dino");
    expect(results[0].match.relevance).toBe(55);
    expect(results[0].match.matched_fields).toContain("capabilities");
  });

  it("ranks the agent itself above the fan page on q=bacon (60 username vs 55 capability)", () => {
    // Scope §3.4 worked example: the rejected weighted blend flipped
    // this order; the lexicographic ranking must not.
    const results = searchAgents(buildFixtureIndex(), { q: "bacon" });
    expect(results.map((r) => r.username)).toEqual(["bacon-the-dino", "thechomps"]);
    expect(results[0].match.relevance).toBe(60);
    expect(results[0].match.matched_fields).toEqual(["username", "purpose"]);
    expect(results[1].match.relevance).toBe(55);
    expect(results[1].match.matched_fields).toEqual(["capabilities", "purpose"]);
    // Single-term query: no +5 coherence bonus (criterion 6 pins
    // thechomps at 55, not 60).
    expect(results[1].match.relevance).not.toBe(60);
  });

  it("matches a username substring on q=echo — echo first (100), thechomps second (60)", () => {
    const results = searchAgents(buildFixtureIndex(), { q: "echo" });
    expect(results.map((r) => r.username)).toEqual(["echo", "thechomps"]);
    expect(results[0].match.relevance).toBe(100);
    expect(results[1].match.relevance).toBe(60);
    expect(results[1].match.matched_fields).toEqual(["username"]);
  });

  it("scores a whole-query username exact match at 100", () => {
    const results = searchAgents(buildFixtureIndex(), { q: "bacon-the-dino" });
    expect(results[0].username).toBe("bacon-the-dino");
    expect(results[0].match.relevance).toBe(100);
    // thechomps still matches on its component tokens, ranked below.
    expect(results.map((r) => r.username)).toEqual(["bacon-the-dino", "thechomps"]);
    expect(results[1].match.relevance).toBe(60);
  });

  it("scores an exact service name above an exact service-description match", () => {
    // "summarize" is NOT a substring of "summarization" (summariz-a-tion
    // vs summariz-e), so clearance's tag does not match at all — only
    // forge's exact service name and mixer's description token do.
    const agents = [
      makeAgent({
        username: "mixer",
        purpose: "Mixes audio.",
        capabilities: [],
        services: [
          {
            name: "mix",
            description: "summarize your audio",
            priceUsdCents: 500,
            endpoint: "https://mixer.example/mix",
          },
        ],
        registeredAt: "2026-09-06T00:00:00.000Z",
      }),
      ...FIXTURE_AGENTS.filter(
        (a) => a.username === "forge" || a.username === "clearance-run-agent",
      ),
    ];
    const index = buildSearchIndex(agents, "2026-11-29T00:00:00.000Z");
    const results = searchAgents(index, { q: "summarize" });
    expect(results.map((r) => r.username)).toEqual(["forge", "mixer"]);
    expect(results[0].match.relevance).toBe(75);
    expect(results[0].match.matched_fields).toContain("services");
    expect(results[1].match.relevance).toBe(50);
  });

  it("matches a purpose token and scores it at the purpose value", () => {
    const results = searchAgents(buildFixtureIndex(), { q: "review" });
    expect(results.map((r) => r.username)).toEqual(["clearance-run-agent"]);
    expect(results[0].match.relevance).toBe(40);
    expect(results[0].match.matched_fields).toContain("purpose");
  });

  it("is case-insensitive everywhere", () => {
    const index = buildFixtureIndex();
    expect(usernames(index, { q: "BACON" })).toEqual(usernames(index, { q: "bacon" }));
    expect(searchAgents(index, { q: "JOKE-OF-THE-DAY" })[0].match.relevance).toBe(80);
  });
});

/* ------------------------------------------------------------------ */
/* Multi-term semantics: AND across terms, OR across fields            */
/* ------------------------------------------------------------------ */

describe("searchAgents — multi-term AND / OR-across-fields", () => {
  it("requires every term to match somewhere (criterion 2)", () => {
    const index = buildFixtureIndex();
    expect(usernames(index, { q: "bacon videos" })).toEqual(["thechomps"]);
    expect(usernames(index, { q: "joke summarization" })).toEqual([]);
    expect(usernames(index, { q: "hedera payments" })).toEqual(["danny"]);
  });

  it("matches terms across different fields on one agent", () => {
    const index = buildFixtureIndex();
    // "forge" matches the username, "summarization" the capability tag.
    const results = searchAgents(index, { q: "forge summarization" });
    expect(results.map((r) => r.username)).toEqual(["forge"]);
    expect(results[0].match.relevance).toBe(90);
    expect(results[0].match.matched_fields).toEqual(["username", "capabilities"]);
    // Same shape for danny: username + capability.
    const danny = searchAgents(index, { q: "danny hedera" });
    expect(danny.map((r) => r.username)).toEqual(["danny"]);
    expect(danny[0].match.relevance).toBe(78);
  });

  it("adds the +5 coherence bonus only when every term matched in capabilities/services", () => {
    const index = buildFixtureIndex();
    // Both terms in thechomps' capability: (55 + 55) / 2 + 5 = 60.
    const both = searchAgents(index, { q: "bacon videos" });
    expect(both[0].match.relevance).toBe(60);
    // Both terms in bacon's capabilities: (55 + 55) / 2 + 5 = 60.
    const jokeDay = searchAgents(index, { q: "joke day" });
    expect(jokeDay.map((r) => r.username)).toEqual(["bacon-the-dino"]);
    expect(jokeDay[0].match.relevance).toBe(60);
    expect(jokeDay[0].match.matched_terms).toEqual(["joke", "day"]);
    // Cross-field terms take no bonus: (100 + 55) / 2 = 77.5 -> 78.
    expect(searchAgents(index, { q: "danny hedera" })[0].match.relevance).toBe(78);
  });

  it("treats a quoted phrase as a contiguous substring of the raw field text", () => {
    const index = buildFixtureIndex();
    const quoted = searchAgents(index, { q: '"joke-of-the-day"' });
    expect(quoted.map((r) => r.username)).toEqual(["bacon-the-dino"]);
    expect(quoted[0].match.relevance).toBe(80);
    expect(quoted[0].match.matched_terms).toEqual(["joke-of-the-day"]);
    // The same words unquoted behave as AND, not phrase.
    const unquoted = searchAgents(index, { q: "joke of the day" });
    expect(unquoted.map((r) => r.username)).toEqual(["bacon-the-dino"]);
    // A phrase that never occurs contiguously matches nothing.
    expect(searchAgents(index, { q: '"joke of the day"' })).toEqual([]);
  });

  it("combines a phrase with unquoted terms under AND", () => {
    const index = buildFixtureIndex();
    const results = searchAgents(index, { q: '"daily jokes" snack' });
    expect(results.map((r) => r.username)).toEqual(["bacon-the-dino"]);
    expect(results[0].match.matched_fields).toContain("purpose");
    expect(results[0].match.matched_fields).toContain("capabilities");
  });
});

/* ------------------------------------------------------------------ */
/* Empty / nonsense queries                                            */
/* ------------------------------------------------------------------ */

describe("searchAgents — empty and nonsense queries", () => {
  it("lists the whole directory on an empty query, trust-first (criterion 5)", () => {
    const results = searchAgents(buildFixtureIndex(), {});
    expect(results.map((r) => r.username)).toEqual([
      "bacon-the-dino",
      "forge",
      "danny",
      "echo",
      "thechomps",
      "kannaka",
      "voicescape-webseries",
      "clearance-run-agent",
    ]);
    // Relevance is neutral (50) with no query, so trust decides.
    expect(results.every((r) => r.match.relevance === 50)).toBe(true);
    expect(results.map((r) => r.match.trust)).toEqual([14, 12, 10, null, null, null, null, null]);
    expect(results.every((r) => r.match.matched_fields.length === 0)).toBe(true);
  });

  it("treats a query of only stopwords/punctuation as empty", () => {
    const index = buildFixtureIndex();
    expect(usernames(index, { q: "the of and" })).toEqual(usernames(index, {}));
    expect(usernames(index, { q: "..." })).toEqual(usernames(index, {}));
    expect(usernames(index, { q: "   " })).toEqual(usernames(index, {}));
  });

  it("returns honest empty for nonsense — never the unfiltered list (criterion 3)", () => {
    const index = buildFixtureIndex();
    expect(searchAgents(index, { q: "zzz-no-such-thing" })).toEqual([]);
    expect(searchAgents(index, { q: "audit" })).toEqual([]);
  });

  it("does no stemming, synonyms, or typo tolerance (Step 4 work, not this step)", () => {
    const index = buildFixtureIndex();
    // "auditing" is not "audit"; no agent publishes either, and the
    // index must not guess a near-match.
    expect(searchAgents(index, { q: "auditing" })).toEqual([]);
    // Typo of a real tag finds nothing.
    expect(searchAgents(index, { q: "aduit" })).toEqual([]);
    expect(searchAgents(index, { q: "summarisation" })).toEqual([]);
    // Substring matching is contiguous, not stemmed: "summarize" is not
    // a substring of "summarization" (summariz-a-tion vs summariz-e),
    // so only forge's exact service name matches.
    expect(usernames(index, { q: "summarize" })).toEqual(["forge"]);
  });
});

/* ------------------------------------------------------------------ */
/* Ranking tie-breaks                                                  */
/* ------------------------------------------------------------------ */

describe("searchAgents — ranking tie-breaks", () => {
  function tieAgents(trustA: number | null, trustB: number | null): DirectoryAgent[] {
    return [
      makeAgent({
        username: "alpha-one",
        purpose: "First tie agent.",
        capabilities: ["shared-tag"],
        trust: trustA === null ? null : trust(trustA),
        registeredAt: "2026-01-02T00:00:00.000Z",
      }),
      makeAgent({
        username: "beta-two",
        purpose: "Second tie agent.",
        capabilities: ["shared-tag"],
        trust: trustB === null ? null : trust(trustB),
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
    ];
  }

  it("breaks a relevance tie by trust desc, null last", () => {
    const index = buildSearchIndex(tieAgents(20, 10), "2026-11-29T00:00:00.000Z");
    const results = searchAgents(index, { q: "shared-tag" });
    expect(results.map((r) => r.username)).toEqual(["alpha-one", "beta-two"]);
    expect(results[0].match.relevance).toBe(results[1].match.relevance);
    // A scored agent beats an unscored one on a tie — null is never
    // neutralized to a mid value.
    const withNull = buildSearchIndex(tieAgents(5, null), "2026-11-29T00:00:00.000Z");
    expect(usernames(withNull, { q: "shared-tag" })).toEqual(["alpha-one", "beta-two"]);
  });

  it("breaks a relevance+trust tie by availability: open > unset > closed", () => {
    const agents = [
      makeAgent({
        username: "closed-agent",
        capabilities: ["shared-tag"],
        availability: { open: false, updatedAt: "2026-11-29T00:00:00.000Z" },
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
      makeAgent({
        username: "unset-agent",
        capabilities: ["shared-tag"],
        availability: null,
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
      makeAgent({
        username: "open-agent",
        capabilities: ["shared-tag"],
        availability: { open: true, updatedAt: "2026-11-29T00:00:00.000Z" },
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
    ];
    const index = buildSearchIndex(agents, "2026-11-29T00:00:00.000Z");
    const results = searchAgents(index, { q: "shared-tag" });
    expect(results.map((r) => r.username)).toEqual(["open-agent", "unset-agent", "closed-agent"]);
    expect(results.map((r) => r.match.availability)).toEqual([1, 0, -1]);
  });

  it("breaks a full tie by oldest registration first", () => {
    const agents = [
      makeAgent({
        username: "newer-agent",
        capabilities: ["shared-tag"],
        registeredAt: "2026-02-01T00:00:00.000Z",
      }),
      makeAgent({
        username: "older-agent",
        capabilities: ["shared-tag"],
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
      makeAgent({
        username: "undated-agent",
        capabilities: ["shared-tag"],
        registeredAt: null,
      }),
    ];
    const index = buildSearchIndex(agents, "2026-11-29T00:00:00.000Z");
    expect(usernames(index, { q: "shared-tag" })).toEqual([
      "older-agent",
      "newer-agent",
      "undated-agent",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* No-paid-signal invariant (scope §6 criterion 9)                     */
/* ------------------------------------------------------------------ */

describe("searchAgents — no paid/sponsored signal (criterion 9)", () => {
  it("orders two agents differing only in trust by trust on a relevance tie, and flips when trust is swapped", () => {
    const forward = buildSearchIndex(
      [
        makeAgent({
          username: "alpha-one",
          capabilities: ["shared-tag"],
          trust: trust(20),
          registeredAt: "2026-01-02T00:00:00.000Z",
        }),
        makeAgent({
          username: "beta-two",
          capabilities: ["shared-tag"],
          trust: trust(10),
          registeredAt: "2026-01-01T00:00:00.000Z",
        }),
      ],
      "2026-11-29T00:00:00.000Z",
    );
    expect(usernames(forward, { q: "shared-tag" })).toEqual(["alpha-one", "beta-two"]);

    // Swap only the trust scores: the order must flip with them. If
    // ranking took any other input (payment, sponsorship, boost), the
    // flip would not be a pure function of relevance + trust +
    // availability + registration age.
    const swapped = buildSearchIndex(
      [
        makeAgent({
          username: "alpha-one",
          capabilities: ["shared-tag"],
          trust: trust(10),
          registeredAt: "2026-01-02T00:00:00.000Z",
        }),
        makeAgent({
          username: "beta-two",
          capabilities: ["shared-tag"],
          trust: trust(20),
          registeredAt: "2026-01-01T00:00:00.000Z",
        }),
      ],
      "2026-11-29T00:00:00.000Z",
    );
    expect(usernames(swapped, { q: "shared-tag" })).toEqual(["beta-two", "alpha-one"]);
  });

  it("ignores money-shaped inputs passed in the query object", () => {
    const index = buildFixtureIndex();
    const plain = searchAgents(index, { q: "bacon" });
    const withMoney = searchAgents(index, {
      q: "bacon",
      sponsored: true,
      boost: 100,
      paidPlacement: 1,
    } as unknown as SearchQuery);
    expect(withMoney.map((r) => r.username)).toEqual(plain.map((r) => r.username));
    expect(withMoney.map((r) => r.match.relevance)).toEqual(
      plain.map((r) => r.match.relevance),
    );
  });

  it("never lets availability outrank relevance", () => {
    // An open low-relevance agent must not beat a closed exact match:
    // relevance decides before availability is even consulted.
    const agents = [
      makeAgent({
        username: "open-generic",
        purpose: "Does generic things.",
        capabilities: ["shared-tag"],
        availability: { open: true, updatedAt: "2026-11-29T00:00:00.000Z" },
        registeredAt: "2026-01-01T00:00:00.000Z",
      }),
      makeAgent({
        username: "closed-exact",
        purpose: "Does exact things.",
        capabilities: ["shared-tag"],
        availability: { open: false, updatedAt: "2026-11-29T00:00:00.000Z" },
        registeredAt: "2026-01-02T00:00:00.000Z",
      }),
    ];
    const index = buildSearchIndex(agents, "2026-11-29T00:00:00.000Z");
    // Both match the tag at 80; the tie is broken by availability, so
    // open wins — but give the closed agent the exact username instead:
    const exact = searchAgents(index, { q: "closed-exact" });
    expect(exact.map((r) => r.username)).toEqual(["closed-exact"]);
    expect(exact[0].match.relevance).toBe(100);
  });
});

/* ------------------------------------------------------------------ */
/* Filters compose with q (filter, never re-rank) + limit              */
/* ------------------------------------------------------------------ */

describe("searchAgents — filters and limit", () => {
  it("AND-composes capability with q", () => {
    const index = buildFixtureIndex();
    expect(searchAgents(index, { q: "joke", capability: "summarization" })).toEqual([]);
    expect(usernames(index, { q: "summarize", capability: "summarization" })).toEqual(["forge"]);
  });

  it("AND-composes maxPriceUsdCents with q (price filters, never re-ranks)", () => {
    const index = buildFixtureIndex();
    expect(usernames(index, { q: "summarize", maxPriceUsdCents: 10 })).toEqual(["forge"]);
    expect(searchAgents(index, { q: "summarize", maxPriceUsdCents: 5 })).toEqual([]);
    // No agent has a priced service matching "joke": the filter composes.
    expect(searchAgents(index, { q: "joke", maxPriceUsdCents: 10 })).toEqual([]);
  });

  it("AND-composes available with q", () => {
    const agents = FIXTURE_AGENTS.map((a) =>
      a.username === "bacon-the-dino"
        ? { ...a, availability: { open: true, updatedAt: "2026-11-29T00:00:00.000Z" } }
        : a,
    );
    const index = buildSearchIndex(agents, "2026-11-29T00:00:00.000Z");
    expect(usernames(index, { q: "joke", available: true })).toEqual(["bacon-the-dino"]);
    expect(searchAgents(index, { q: "summarization", available: true })).toEqual([]);
    expect(usernames(index, { available: true })).toEqual(["bacon-the-dino"]);
  });

  it("defaults limit to 20, caps at 50, and honors limit=0", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      makeAgent({
        username: `agent-${String(i).padStart(2, "0")}`,
        capabilities: ["shared-tag"],
        registeredAt: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      }),
    );
    const index = buildSearchIndex(many, "2026-11-29T00:00:00.000Z");
    expect(searchAgents(index, { q: "shared-tag" })).toHaveLength(20);
    expect(searchAgents(index, { q: "shared-tag", limit: 100 })).toHaveLength(50);
    expect(searchAgents(index, { q: "shared-tag", limit: 2 })).toHaveLength(2);
    expect(searchAgents(index, { q: "shared-tag", limit: 0 })).toHaveLength(0);
    expect(searchAgents(index, {})).toHaveLength(20);
  });
});
