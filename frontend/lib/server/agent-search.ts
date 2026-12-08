/**
 * Voicescape agent search index — Phase 1, Step 2 (2026-11-29).
 *
 * The ONE place query semantics live. The index is a tokenized view of a
 * canonical directory build (`DirectoryResponse` from `buildAgentDirectory`
 * in `./agents-directory`): it is built from that build and keyed to the
 * build's `updatedAt` — never from a second mirror scan, never from a
 * direct mirror read.
 *
 * Query language (scope §3 Step 3):
 * - Terms are ANDed across terms, ORed across fields: every term must
 *   match somewhere; each term may match a different field.
 * - Matching is substring over tokens: a term matches a token when it
 *   equals the token (exact) or is a substring of it (partial).
 * - Quoted `"..."` matches as a contiguous substring of the raw field
 *   text (phrase). Case-insensitive everywhere.
 * - No stemming, no synonyms, no fuzzy/typo tolerance, no query
 *   expansion — those are Step 4. A synonym query returns honest empty.
 *
 * Ranking (scope §3 Step 4) is LEXICOGRAPHIC, not a weighted blend
 * (the blend was tested and rejected — it let a null trust score
 * outrank a real one on live data):
 *   1. relevance desc, 2. trust desc (null LAST), 3. availability desc
 *   (open > unset > closed), 4. registeredAt asc (oldest first).
 *
 * NO-PAID-SIGNAL INVARIANT: ranking inputs are relevance + trust +
 * availability + registration age ONLY. No payment, sponsorship, boost,
 * or paid-placement input exists in this module — the ranking function
 * takes no money-related input except the price *filter*
 * (`maxPriceUsdCents`), which filters and never re-ranks.
 */

import { applyFilters, type DirectoryAgent } from "./agents-directory";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** Per-result explanation of why an agent ranked where it did. */
export interface SearchMatch {
  /** Ranking score (0–100): per-term best-field score, averaged. */
  relevance: number;
  /** The agent's trust score (0–100), or null when unscored. */
  trust: number | null;
  /** Numeric availability: 1 = open, 0 = unset, -1 = explicitly closed. */
  availability: number;
  /** Fields that matched, in fixed order. */
  matched_fields: string[];
  /** Query terms/phrases that matched. */
  matched_terms: string[];
}

/** A directory agent with its search explanation attached. */
export type SearchResult = DirectoryAgent & { match: SearchMatch };

export interface SearchQuery {
  q?: string;
  capability?: string;
  maxPriceUsdCents?: number;
  available?: boolean;
  /**
   * Keep only HCS-10-verified agents. A filter, never a ranking input:
   * it composes with `q` as an AND filter via `applyFilters` (BEFORE
   * the limit slice — a post-filter would drop verified agents ranked
   * past the limit). Phase 1 Step 3.
   */
  verified?: boolean;
  limit?: number;
}

/** One agent's indexed form: raw lowercased field text + token sets. */
export interface IndexedAgent {
  agent: DirectoryAgent;
  usernameLower: string;
  usernameTokens: string[];
  purposeLower: string;
  purposeTokens: string[];
  /** Full capability tags, lowercased (the tag itself is always indexed). */
  capabilityTagsLower: string[];
  capabilityTokens: string[];
  /** Full service names, lowercased. */
  serviceNamesLower: string[];
  serviceNameTokens: string[];
  serviceDescriptionsLower: string[];
  serviceDescriptionTokens: string[];
  /**
   * The live "What I want next" offer (want + offer text), lowercased.
   * Empty when the page has no current offer — an empty field is
   * unknown, and unknown indexes nothing.
   */
  wantNextLower: string;
  wantNextTokens: string[];
}

/**
 * The index: posting lists over one canonical directory build, keyed to
 * that build's `updatedAt`. It is a derived view, not a second store.
 */
export interface SearchIndex {
  /** `updatedAt` of the canonical directory build this index was built from. */
  updatedAt: string;
  /** Total agents in the source build (before any query filtering). */
  totalAgents: number;
  docs: IndexedAgent[];
  /** Posting list: token (or full tag/name string) -> indices into `docs`. */
  postings: Map<string, Set<number>>;
}

/* ------------------------------------------------------------------ */
/* Tokenizer                                                           */
/* ------------------------------------------------------------------ */

/**
 * Stopwords are dropped from component tokens only — a full tag or
 * username is always retained whole, so `joke-of-the-day` still matches
 * exactly even though `of` is a stopword.
 */
const STOPWORDS = new Set(["of", "the", "a", "an", "and", "for", "to"]);

/**
 * Lowercase, trim, collapse whitespace, split on whitespace and
 * punctuation (`-`, `_`, `/`, `.`; a stray `"` is treated as a separator
 * too so an unmatched quote cannot glue two terms together). Stopwords
 * are dropped from the returned component tokens.
 */
export function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/"/g, " ")
    .split(/[\s\-_/.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

/* ------------------------------------------------------------------ */
/* Index build                                                         */
/* ------------------------------------------------------------------ */

function indexAgent(agent: DirectoryAgent): IndexedAgent {
  const capabilities = agent.capabilities ?? [];
  const services = agent.services ?? [];
  const want = agent.want_next ?? null;
  const wantText = want ? `${want.want} ${want.offer}` : "";
  return {
    agent,
    usernameLower: agent.username.toLowerCase(),
    usernameTokens: tokenizeQuery(agent.username),
    purposeLower: (agent.purpose ?? "").toLowerCase(),
    purposeTokens: tokenizeQuery(agent.purpose ?? ""),
    capabilityTagsLower: capabilities.map((c) => c.toLowerCase()),
    capabilityTokens: capabilities.flatMap((c) => tokenizeQuery(c)),
    serviceNamesLower: services.map((s) => s.name.toLowerCase()),
    serviceNameTokens: services.flatMap((s) => tokenizeQuery(s.name)),
    serviceDescriptionsLower: services.map((s) => (s.description ?? "").toLowerCase()),
    serviceDescriptionTokens: services.flatMap((s) => tokenizeQuery(s.description ?? "")),
    wantNextLower: wantText.toLowerCase(),
    wantNextTokens: tokenizeQuery(wantText),
  };
}

/** Every key a doc is reachable under: full strings + component tokens. */
function postingKeys(doc: IndexedAgent): Set<string> {
  const keys = new Set<string>();
  keys.add(doc.usernameLower);
  for (const t of doc.usernameTokens) keys.add(t);
  for (const t of doc.purposeTokens) keys.add(t);
  for (const t of doc.capabilityTagsLower) keys.add(t);
  for (const t of doc.capabilityTokens) keys.add(t);
  for (const t of doc.serviceNamesLower) keys.add(t);
  for (const t of doc.serviceNameTokens) keys.add(t);
  for (const t of doc.serviceDescriptionTokens) keys.add(t);
  for (const t of doc.wantNextTokens) keys.add(t);
  return keys;
}

/**
 * Build the index from one canonical directory build. `agents` must be
 * the `agents` array of a `DirectoryResponse` produced by
 * `buildAgentDirectory` — never a separately scanned list. Pass that
 * build's `updatedAt` so the index is keyed to its source; the route
 * reports it as `index_updated_at`.
 */
export function buildSearchIndex(agents: DirectoryAgent[], updatedAt = ""): SearchIndex {
  const docs = agents.map((agent) => indexAgent(agent));
  const postings = new Map<string, Set<number>>();
  docs.forEach((doc, i) => {
    for (const key of postingKeys(doc)) {
      let set = postings.get(key);
      if (!set) {
        set = new Set<number>();
        postings.set(key, set);
      }
      set.add(i);
    }
  });
  return { updatedAt, totalAgents: agents.length, docs, postings };
}

/* ------------------------------------------------------------------ */
/* Query parsing                                                       */
/* ------------------------------------------------------------------ */

interface QueryUnit {
  text: string;
  phrase: boolean;
}

function parseQuery(raw: string): QueryUnit[] {
  const units: QueryUnit[] = [];
  const phrases: string[] = [];
  const phraseRe = /"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = phraseRe.exec(raw)) !== null) {
    const p = m[1].toLowerCase().trim().replace(/\s+/g, " ");
    if (p) phrases.push(p);
  }
  const withoutPhrases = raw.replace(/"[^"]*"/g, " ");
  for (const t of tokenizeQuery(withoutPhrases)) units.push({ text: t, phrase: false });
  for (const p of phrases) units.push({ text: p, phrase: true });
  return units;
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

/** Docs whose indexed tokens contain the term (exact token or substring). */
function docsMatchingTerm(index: SearchIndex, term: string): Set<number> {
  const hits = new Set<number>();
  for (const [key, docSet] of index.postings) {
    if (key.includes(term)) {
      for (const i of docSet) hits.add(i);
    }
  }
  return hits;
}

/** Docs whose raw field text contains the phrase contiguously. */
function docsMatchingPhrase(index: SearchIndex, phrase: string): Set<number> {
  const hits = new Set<number>();
  index.docs.forEach((doc, i) => {
    if (
      doc.usernameLower.includes(phrase) ||
      doc.purposeLower.includes(phrase) ||
      doc.capabilityTagsLower.some((t) => t.includes(phrase)) ||
      doc.serviceNamesLower.some((t) => t.includes(phrase)) ||
      doc.serviceDescriptionsLower.some((t) => t.includes(phrase)) ||
      doc.wantNextLower.includes(phrase)
    ) {
      hits.add(i);
    }
  });
  return hits;
}

/* ------------------------------------------------------------------ */
/* Scoring (scope §3.4)                                                */
/* ------------------------------------------------------------------ */

/** Relevance field values: exact / partial. */
const FIELD_SCORES = {
  username: { exact: 100, partial: 60 },
  capabilities: { exact: 80, partial: 55 },
  serviceName: { exact: 75, partial: 50 },
  // A stated want is more specific than a purpose, less than a service
  // name: the offer is what the page is asking for right now.
  wantNext: { exact: 65, partial: 45 },
  serviceDescription: { exact: 50, partial: 35 },
  purpose: { exact: 40, partial: 30 },
} as const;

/** Fixed display order for `matched_fields`. */
const FIELD_ORDER = ["username", "capabilities", "services", "want_next", "purpose"] as const;

interface UnitScore {
  score: number;
  fields: string[];
  /** True when the unit matched in capabilities or services. */
  inCapabilityOrService: boolean;
}

/**
 * Best-field score for one query unit against one doc. "Exact" means the
 * unit equals the field's full string (username, capability tag, service
 * name) or a whole token of it (purpose, service description); "partial"
 * means the unit is a substring of the field's raw text. Returns null
 * when the unit matches no field.
 */
function scoreUnit(doc: IndexedAgent, unit: string): UnitScore | null {
  let best = 0;
  const fields = new Set<string>();

  if (unit === doc.usernameLower) {
    best = Math.max(best, FIELD_SCORES.username.exact);
    fields.add("username");
  } else if (doc.usernameLower.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.username.partial);
    fields.add("username");
  }

  if (doc.capabilityTagsLower.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.capabilities.exact);
    fields.add("capabilities");
  } else if (doc.capabilityTagsLower.some((t) => t.includes(unit))) {
    best = Math.max(best, FIELD_SCORES.capabilities.partial);
    fields.add("capabilities");
  }

  if (doc.serviceNamesLower.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.serviceName.exact);
    fields.add("services");
  } else if (doc.serviceNamesLower.some((t) => t.includes(unit))) {
    best = Math.max(best, FIELD_SCORES.serviceName.partial);
    fields.add("services");
  }

  if (doc.serviceDescriptionTokens.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.serviceDescription.exact);
    fields.add("services");
  } else if (doc.serviceDescriptionsLower.some((t) => t.includes(unit))) {
    best = Math.max(best, FIELD_SCORES.serviceDescription.partial);
    fields.add("services");
  }

  if (doc.wantNextTokens.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.wantNext.exact);
    fields.add("want_next");
  } else if (doc.wantNextLower.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.wantNext.partial);
    fields.add("want_next");
  }

  if (doc.purposeTokens.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.purpose.exact);
    fields.add("purpose");
  } else if (doc.purposeLower.includes(unit)) {
    best = Math.max(best, FIELD_SCORES.purpose.partial);
    fields.add("purpose");
  }

  if (best === 0) return null;
  return {
    score: best,
    fields: [...fields],
    inCapabilityOrService: fields.has("capabilities") || fields.has("services"),
  };
}

/**
 * Whole-query exact match: when the entire unquoted query string equals
 * a full username / capability tag / service name, the query is an exact
 * lookup for that field, not a bag of component tokens — so `joke-of-the-
 * day` scores the exact-tag 80, not the component-token average. A
 * quoted query never reaches this: phrase scoring already gives the
 * exact-tag score when the phrase equals the tag.
 */
function wholeQueryExactScore(doc: IndexedAgent, rawQuery: string): number | null {
  const q = rawQuery.toLowerCase().trim().replace(/\s+/g, " ");
  if (!q || q.includes('"')) return null;
  if (q === doc.usernameLower) return FIELD_SCORES.username.exact;
  if (doc.capabilityTagsLower.includes(q)) return FIELD_SCORES.capabilities.exact;
  if (doc.serviceNamesLower.includes(q)) return FIELD_SCORES.serviceName.exact;
  return null;
}

/** Numeric availability for ranking: 1 = open, 0 = unset, -1 = explicitly closed. */
export function availabilityRank(availability: DirectoryAgent["availability"]): number {
  if (!availability) return 0;
  return availability.open ? 1 : -1;
}

function registeredAtMs(registeredAt: string | null | undefined): number {
  if (!registeredAt) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(registeredAt);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * Lexicographic ordering — relevance desc, trust desc (null LAST, never
 * neutralized), availability desc, registeredAt asc (oldest first).
 */
function compareResults(a: SearchResult, b: SearchResult): number {
  if (a.match.relevance !== b.match.relevance) return b.match.relevance - a.match.relevance;
  const ta = a.match.trust;
  const tb = b.match.trust;
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  if (a.match.availability !== b.match.availability) {
    return b.match.availability - a.match.availability;
  }
  return registeredAtMs(a.registeredAt) - registeredAtMs(b.registeredAt);
}

function toResult(
  doc: IndexedAgent,
  relevance: number,
  fields: string[],
  terms: string[],
): SearchResult {
  return {
    ...doc.agent,
    match: {
      relevance,
      trust: doc.agent.trust?.score ?? null,
      availability: availabilityRank(doc.agent.availability),
      matched_fields: fields,
      matched_terms: terms,
    },
  };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 20;
  return Math.min(50, Math.max(0, Math.floor(limit)));
}

/* ------------------------------------------------------------------ */
/* Query entry point                                                   */
/* ------------------------------------------------------------------ */

/**
 * Run a query against the index and return ranked rows.
 *
 * - AND across terms, OR across fields: every unit must match somewhere.
 * - `capability` / `maxPriceUsdCents` / `available` / `verified` compose
 *   with `q` as AND filters (via the directory's own `applyFilters` —
 *   `q` is never passed through it; the index owns `q`). They filter,
 *   never re-rank.
 * - Empty query (or a query of only stopwords/punctuation) lists the
 *   whole (filtered) directory with relevance neutral 50, so the order
 *   falls through to trust desc (null last), availability, oldest
 *   registration.
 * - A query that matches nothing returns [] — never the unfiltered list.
 * - `limit` defaults to 20, max 50; `limit: 0` returns [].
 */
export function searchAgents(index: SearchIndex, query: SearchQuery): SearchResult[] {
  const rawQ = query.q ?? "";
  const units = parseQuery(rawQ);
  const limit = clampLimit(query.limit);

  // AND filters compose with q — applied first, on the canonical agents.
  const allowed = new Set(
    applyFilters(
      index.docs.map((d) => d.agent),
      {
        capability: query.capability,
        maxPriceUsdCents: query.maxPriceUsdCents,
        available: query.available,
        verified: query.verified,
      },
    ).map((a) => a.username),
  );
  const pool = index.docs
    .map((_, i) => i)
    .filter((i) => allowed.has(index.docs[i].agent.username));

  if (units.length === 0) {
    return pool
      .map((i) => toResult(index.docs[i], 50, [], []))
      .sort(compareResults)
      .slice(0, limit);
  }

  // AND across units: a candidate must match every unit somewhere.
  let candidates = pool;
  for (const unit of units) {
    const hits = unit.phrase
      ? docsMatchingPhrase(index, unit.text)
      : docsMatchingTerm(index, unit.text);
    candidates = candidates.filter((i) => hits.has(i));
    if (candidates.length === 0) break;
  }
  if (candidates.length === 0) return [];

  const results = candidates.map((i) => {
    const doc = index.docs[i];
    const perUnit: UnitScore[] = [];
    for (const unit of units) {
      const s = scoreUnit(doc, unit.text);
      if (s) perUnit.push(s);
    }
    if (perUnit.length === 0) return toResult(doc, 0, [], []);
    const avg = Math.round(perUnit.reduce((sum, s) => sum + s.score, 0) / perUnit.length);
    let relevance = avg;
    // +5 coherence bonus when a MULTI-term query's every term matched in
    // capabilities/services ("does what you asked"). Single-term queries
    // never take it: the scope's worked example pins q=bacon at
    // thechomps 55 (capability substring, no bonus) against
    // bacon-the-dino 60 — a single term has nothing to cohere with, and
    // the bonus must not manufacture a relevance tie there (scope §3.4
    // worked example + §6 criterion 6).
    if (perUnit.length > 1 && perUnit.every((s) => s.inCapabilityOrService)) {
      relevance = Math.min(100, relevance + 5);
    }
    const whole = wholeQueryExactScore(doc, rawQ);
    if (whole !== null) relevance = whole;
    const fields = FIELD_ORDER.filter((f) =>
      perUnit.some((s) => s.fields.includes(f)),
    );
    return toResult(
      doc,
      relevance,
      fields,
      units.map((u) => u.text),
    );
  });

  return results.sort(compareResults).slice(0, limit);
}
