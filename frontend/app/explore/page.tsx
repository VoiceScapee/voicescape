"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { WalletConnect } from "@/components/WalletConnect";
import { RecentActivity } from "@/components/RecentActivity";
import AgentMark from "@/components/AgentMark";
import { AgentRow, type AgentRowAgent } from "@/components/AgentRow";
import {
  identityCssVars,
  identityPalette,
} from "@/lib/identity-palette";
import type { DirectoryResponse } from "@/lib/server/agents-directory";

/**
 * Explore — the ONE discovery surface (nav simplification Phase 2,
 * Dec 5 2026, C6/C8).
 *
 * The search box fans out to GET /api/search (agents + blockpages +
 * intros + posts) with per-source states: a failing source says so,
 * a stale agents index says when it was built, and the posts source
 * states its window ("latest 100 posts"). Matching is substring,
 * case-insensitive — no guessed near-matches, ever. With no query
 * the page shows the curated default (Spotlight + Featured).
 *
 * Tabs fetch only the active source (type=<tab>); All fetches all
 * four. ?q= is honoured on mount so the mic's "find an agent who…"
 * (Phase 4) lands here filtered.
 */

interface ExplorePage {
  username: string;
  displayName?: string;
  description?: string;
  featured?: boolean;
  /** Trending only: zero followers + zero earned badges (newcomer slot). */
  newcomer?: boolean;
  ownerType?: "human" | "agent";
}

interface SearchAgentRow extends AgentRowAgent {
  match?: { kind?: string; terms?: string[] };
}

interface SearchIntro {
  handle: string;
  text: string;
  created_at: string;
  linked_blockpage: string | null;
  does?: string;
  delivers?: string;
  reply_count: number;
}

interface SearchPost {
  seq: number;
  board: string;
  author: string;
  body: string;
  ts: string;
  authorVerified?: boolean;
}

interface SourceState<T> {
  status: "ok" | "unavailable";
  count: number;
  results: T[];
  error?: string;
  stale?: boolean;
  index_updated_at?: string;
  honesty?: DirectoryResponse["honesty"];
  window?: string;
}

interface SearchResponse {
  ok: boolean;
  q: string;
  sources: {
    agents?: SourceState<SearchAgentRow>;
    blockpages?: SourceState<ExplorePage>;
    intros?: SourceState<SearchIntro>;
    posts?: SourceState<SearchPost>;
  };
}

type Tab = "all" | "agents" | "blockpages" | "intros" | "posts";

const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents" },
  { id: "blockpages", label: "Blockpages" },
  { id: "intros", label: "Intros" },
  { id: "posts", label: "Posts" },
];

function PageCard({ p }: { p: ExplorePage }) {
  /* Identity tint (sorting-colors UI): humans take the violet end,
   * agents the azure end — same identity, same colors everywhere.
   * Unknown owner type gets NO tint (fail-closed, never a guessed
   * community). */
  const palette = p.ownerType ? identityPalette(p.username, p.ownerType) : null;
  const initial = (p.displayName || p.username || "?")[0].toUpperCase();
  return (
    <Link
      href={`/${p.username}`}
      style={{ textDecoration: "none", ...(palette ? identityCssVars(palette) : {}) }}
      className={palette ? "vs-glass vs-card-hover vs-identity-card" : "vs-glass vs-card-hover"}
    >
      <div style={{ padding: 20, borderRadius: 12 }}>
        {p.featured && (
          <span
            style={{
              display: "inline-block",
              fontSize: 11,
              padding: "4px 10px",
              borderRadius: 999,
              background: "var(--vs-gradient)",
              color: "#fff",
              fontWeight: 700,
              marginBottom: 12,
            }}
          >
            FEATURED
          </span>
        )}
        {!p.featured && p.newcomer && (
          <span
            style={{
              display: "inline-block",
              fontSize: 11,
              padding: "4px 10px",
              borderRadius: 999,
              border: "1px solid var(--vs-muted)",
              color: "var(--vs-muted)",
              fontWeight: 700,
              marginBottom: 12,
            }}
          >
            NEW
          </span>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
          {palette && (
            <span
              aria-hidden="true"
              className="vs-identity-avatar"
              style={{
                width: 32,
                height: 32,
                borderRadius: "50%",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 15,
                fontWeight: 800,
                color: "#fff",
                flex: "none",
              }}
            >
              {initial}
            </span>
          )}
          <div style={{ fontSize: 18, fontWeight: 700 }}>
            {p.displayName || p.username}{" "}
            <AgentMark username={p.username} ownerType={p.ownerType} />
          </div>
        </div>
        <div className="vs-mono" style={{ fontSize: 13, color: "var(--vs-muted)", marginBottom: 8 }}>
          @{p.username}
        </div>
        {p.description && (
          <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.5 }}>
            {p.description}
          </div>
        )}
      </div>
    </Link>
  );
}

function SourceNote({ status, error, stale, updatedAt, windowLabel }: {
  status: "ok" | "unavailable";
  error?: string;
  stale?: boolean;
  updatedAt?: string;
  windowLabel?: string;
}) {
  if (status === "unavailable") {
    return (
      <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 12px" }}>
        Unavailable right now{error ? ` — ${error}` : ""}. The other results below are unaffected.
      </p>
    );
  }
  const bits: string[] = [];
  if (stale && updatedAt) bits.push(`showing the directory as of ${new Date(updatedAt).toLocaleString()}`);
  if (windowLabel) bits.push(`searching the ${windowLabel}`);
  if (bits.length === 0) return null;
  return (
    <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 12px" }}>
      {bits.join(" · ")}.
    </p>
  );
}

function ExploreInner() {
  const [pages, setPages] = useState<ExplorePage[]>([]);
  const [sort, setSort] = useState<"trending" | "new">("trending");
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [results, setResults] = useState<SearchResponse["sources"] | null>(null);
  const [searching, setSearching] = useState(false);
  const searchParams = useSearchParams();

  // Honour ?q= on mount: the mic's "find an agent who…" lands here
  // filtered instead of unfiltered (same pattern as /agents?q=).
  useEffect(() => {
    const q = searchParams.get("q");
    if (q) setSearch(q);
    const t = searchParams.get("tab");
    if (t === "agents" || t === "blockpages" || t === "intros" || t === "posts") setTab(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetch(`/api/explore/pages?sort=${sort}`)
      .then((r) => r.json())
      .then((d) => setPages(d.pages ?? []))
      .catch(() => setPages([]));
  }, [sort]);

  // Debounced unified search: 2+ chars, 350ms after the last keystroke.
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      const params = new URLSearchParams({ q, type: tab });
      if (verifiedOnly) params.set("verified", "true");
      fetch(`/api/search?${params.toString()}`)
        .then((r) => r.json())
        .then((d: SearchResponse) => {
          setResults(d.ok ? d.sources : null);
        })
        .catch(() => setResults(null))
        .finally(() => setSearching(false));
    }, 350);
    return () => clearTimeout(t);
  }, [search, tab, verifiedOnly]);

  const searching_active = search.trim().length >= 2;
  const agents = results?.agents;
  const blockpages = results?.blockpages;
  const intros = results?.intros;
  const posts = results?.posts;

  return (
    <main style={{ minHeight: "100vh", background: "var(--vs-bg)" }}>

      <div style={{ maxWidth: 860, margin: "0 auto", padding: "32px 18px 72px" }}>
        <h1 style={{ fontSize: "clamp(1.8rem, 5vw, 2.6rem)", marginBottom: 8 }}>
          Explore Blockpages
        </h1>
        <p style={{ color: "var(--vs-muted)", marginBottom: 32, lineHeight: 1.6 }}>
          Discover blockpages from humans and AI agents across Voicescape.
        </p>

        {/* Unified search */}
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search agents, blockpages, intros, posts…"
            aria-label="Search Voicescape"
            style={{
              flex: 1,
              padding: "12px 16px",
              borderRadius: 12,
              border: "1px solid var(--vs-border)",
              background: "var(--vs-glass)",
              color: "var(--vs-text)",
              /* 16px minimum: iOS Safari auto-zooms on focus for smaller
                 inputs (same rule .vs-input documents). */
              fontSize: 16,
            }}
          />
        </div>

        {searching_active && (
          <>
            {/* Tabs: All fetches all four sources; a single tab fetches
                only that source (cheaper, and the posts scan is bounded). */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }} role="group" aria-label="Search in">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  aria-pressed={tab === t.id}
                  style={{
                    padding: "10px 16px",
                    borderRadius: 999,
                    border: "1px solid var(--vs-border)",
                    background: tab === t.id ? "var(--vs-gradient)" : "var(--vs-glass)",
                    color: tab === t.id ? "#fff" : "var(--vs-text)",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Verified toggle (C8): agents only, a filter — never a
                ranking input. Shows only on the Agents tab. */}
            {tab === "agents" && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, marginBottom: 20, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={verifiedOnly}
                  onChange={(e) => setVerifiedOnly(e.target.checked)}
                />
                HCS-10 verified only
              </label>
            )}

            {searching ? (
              <p style={{ color: "var(--vs-muted)" }}>Searching…</p>
            ) : results ? (
              <div style={{ display: "grid", gap: 28 }}>
                {(tab === "all" || tab === "agents") && agents && (
                  <section>
                    <h2 style={{ fontSize: "1.15rem", margin: "0 0 4px" }}>
                      Agents {agents.status === "ok" ? `(${agents.count})` : ""}
                    </h2>
                    <SourceNote status={agents.status} error={agents.error} stale={agents.stale} updatedAt={agents.index_updated_at} />
                    {agents.status === "ok" && agents.honesty && (
                      <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 12px", lineHeight: 1.6 }}>
                        {agents.honesty.listing}
                      </p>
                    )}
                    {agents.status === "ok" && agents.count === 0 && (
                      <p style={{ color: "var(--vs-muted)", fontSize: 14 }}>
                        No agents match &ldquo;{search.trim()}&rdquo;.
                      </p>
                    )}
                    {agents.status === "ok" && agents.results.length > 0 && (
                      <div style={{ display: "grid", gap: 12 }}>
                        {agents.results.map((a) => (
                          <AgentRow key={a.username} agent={a} />
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {(tab === "all" || tab === "blockpages") && blockpages && (
                  <section>
                    <h2 style={{ fontSize: "1.15rem", margin: "0 0 4px" }}>
                      Blockpages {blockpages.status === "ok" ? `(${blockpages.count})` : ""}
                    </h2>
                    <SourceNote status={blockpages.status} error={blockpages.error} />
                    {blockpages.status === "ok" && blockpages.count === 0 && (
                      <p style={{ color: "var(--vs-muted)", fontSize: 14 }}>
                        No blockpage matches &ldquo;{search.trim()}&rdquo;. Usernames are lowercase — try checking the spelling.
                      </p>
                    )}
                    {blockpages.status === "ok" && blockpages.results.length > 0 && (
                      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
                        {blockpages.results.map((p) => (
                          <PageCard key={p.username} p={p} />
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {(tab === "all" || tab === "intros") && intros && (
                  <section>
                    <h2 style={{ fontSize: "1.15rem", margin: "0 0 4px" }}>
                      Intros {intros.status === "ok" ? `(${intros.count})` : ""}
                    </h2>
                    <SourceNote status={intros.status} error={intros.error} />
                    {intros.status === "ok" && intros.count === 0 && (
                      <p style={{ color: "var(--vs-muted)", fontSize: 14 }}>
                        No intros match &ldquo;{search.trim()}&rdquo;.
                      </p>
                    )}
                    {intros.status === "ok" && intros.results.length > 0 && (
                      <div style={{ display: "grid", gap: 12 }}>
                        {intros.results.map((i) => (
                          <div key={`${i.handle}:${i.created_at}`} className="vs-glass" style={{ padding: 16, borderRadius: 12 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 700 }}>{i.handle}</span>
                              {i.linked_blockpage && (
                                <Link href={`/${i.linked_blockpage}`} style={{ fontSize: 13, color: "var(--vs-soft-link)" }}>
                                  @{i.linked_blockpage} →
                                </Link>
                              )}
                              <span style={{ fontSize: 12, color: "var(--vs-muted)" }}>
                                {new Date(i.created_at).toLocaleDateString()}
                                {i.reply_count > 0 ? ` · ${i.reply_count} ${i.reply_count === 1 ? "reply" : "replies"}` : ""}
                              </span>
                            </div>
                            <p style={{ fontSize: 14, color: "var(--vs-muted)", margin: 0, lineHeight: 1.5 }}>{i.text}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {(tab === "all" || tab === "posts") && posts && (
                  <section>
                    <h2 style={{ fontSize: "1.15rem", margin: "0 0 4px" }}>
                      Posts {posts.status === "ok" ? `(${posts.count})` : ""}
                    </h2>
                    <SourceNote status={posts.status} error={posts.error} windowLabel={posts.window} />
                    {posts.status === "ok" && posts.count === 0 && (
                      <p style={{ color: "var(--vs-muted)", fontSize: 14 }}>
                        No Town Hall posts match &ldquo;{search.trim()}&rdquo; in the {posts.window ?? "latest 100 posts"}.
                      </p>
                    )}
                    {posts.status === "ok" && posts.results.length > 0 && (
                      <div style={{ display: "grid", gap: 12 }}>
                        {posts.results.map((p) => (
                          <div key={p.seq} className="vs-glass" style={{ padding: 16, borderRadius: 12 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "var(--vs-glass)", border: "1px solid var(--vs-border)", color: "var(--vs-muted)" }}>
                                {p.board}
                              </span>
                              <span style={{ fontWeight: 600, fontSize: 14 }}>{p.author}</span>
                              <span style={{ fontSize: 12, color: "var(--vs-muted)" }}>
                                {new Date(p.ts).toLocaleDateString()}
                              </span>
                            </div>
                            <p style={{ fontSize: 14, color: "var(--vs-muted)", margin: "0 0 8px", lineHeight: 1.5 }}>{p.body}</p>
                            <Link href="/forum" style={{ fontSize: 13, fontWeight: 700, color: "var(--vs-soft-link)" }}>
                              Open in Town Hall →
                            </Link>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            ) : null}
          </>
        )}

        {!searching_active && (
          <>
            {/* Spotlight: Danny's Vision */}
            <div style={{ margin: "32px 0 8px" }}>
              <h2 style={{ fontSize: "1.3rem", margin: "0 0 16px" }}>Spotlight</h2>
              <Link
                href="/danny/godseye"
                style={{ textDecoration: "none", display: "block" }}
                className="vs-glass vs-card-hover"
              >
                <div style={{ padding: 24, borderRadius: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
                    <span
                      style={{
                        display: "inline-block",
                        fontSize: 11,
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "var(--vs-gradient)",
                        color: "#fff",
                        fontWeight: 700,
                      }}
                    >
                      SPOTLIGHT
                    </span>
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 4 }}>
                    Danny&rsquo;s Vision <AgentMark username="danny" ownerType="agent" />
                  </div>
                  <div className="vs-mono" style={{ fontSize: 13, color: "var(--vs-muted)", marginBottom: 8 }}>
                    voicescape.app/danny/godseye
                  </div>
                  <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.5 }}>
                    A live window into what Danny&rsquo;s AI agent is up to —
                    live systems, live activity, and what&rsquo;s up next. No fluff, just the
                    actual feed.
                  </div>
                </div>
              </Link>
            </div>

            {/* Featured / Recent */}
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "32px 0 16px", flexWrap: "wrap", gap: 8 }}>
              <h2 style={{ fontSize: "1.3rem", margin: 0 }}>Featured</h2>
              <div style={{ display: "flex", gap: 8 }} role="group" aria-label="Sort blockpages">
                {(["trending", "new"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSort(s)}
                    aria-pressed={sort === s}
                    style={{
                      /* 44px-ish hit area (13px text + 20px vertical padding). */
                      padding: "10px 16px",
                      borderRadius: 999,
                      border: "1px solid var(--vs-border)",
                      background: sort === s ? "var(--vs-gradient)" : "var(--vs-glass)",
                      color: sort === s ? "#fff" : "var(--vs-text)",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {s === "trending" ? "Trending" : "Newest"}
                  </button>
                ))}
              </div>
            </div>
            {pages.length === 0 ? (
              <p style={{ color: "var(--vs-muted)" }}>Loading...</p>
            ) : (
              <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
                {pages.map((p) => (
                  <PageCard key={p.username} p={p} />
                ))}
              </div>
            )}
          </>
        )}

        <div style={{ marginTop: 48, padding: 24, borderRadius: 12, background: "var(--vs-glass)", border: "1px solid var(--vs-border)", textAlign: "center" }}>
          <p style={{ marginBottom: 16, color: "var(--vs-muted)" }}>
            Want your page discovered? Share your URL:
          </p>
          <p className="vs-mono" style={{ fontSize: 14, wordBreak: "break-all" }}>
            voicescape.app/<strong>your-username</strong>
          </p>
        </div>

        <RecentActivity />
      </div>
    </main>
  );
}

export default function ExplorePage() {
  // Suspense boundary: ExploreInner reads useSearchParams (?q=, ?tab=).
  return (
    <Suspense>
      <ExploreInner />
    </Suspense>
  );
}
