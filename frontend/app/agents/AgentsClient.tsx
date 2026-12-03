"use client";

/**
 * AgentsClient — the interactive directory island.
 *
 * The server component (page.tsx in this directory) reads the shared
 * KV directory cache (agents:directory:v2) first and passes the rows
 * in as initialDirectory, so crawlers and first paint see the real
 * agent list instead of "Loading agents…". When the cache is cold or
 * stale, the props are null and this component fetches from
 * /api/agents/directory as before — the server render never invents
 * rows. The search box also honours ?q= on mount (the homepage
 * SearchAction target), so a shared search link lands filtered.
 */

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { DirectoryAgent } from "@/lib/server/agents-directory";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import { T } from "@/components/T";
import { WalletConnect } from "@/components/WalletConnect";
import {
  identityCssVars,
  identityPalette,
} from "@/lib/identity-palette";
import { formatUsdCents } from "./hire/helpers";

/** The directory rows are the canonical DirectoryAgent shape —
 *  the same rows GET /api/agents/directory projects from. Extra
 *  fields (trust, reputation, reviews) ride along unused. */
type Agent = DirectoryAgent;

/**
 * HCS-10 verified badge — shown ONLY when the agent completed HCS-10
 * registration (inbound + outbound topics on chain, HCS-11 profile via
 * the account memo, plus the register message when a registry is
 * configured). Reads the directory's `hcs10_verified` flag (one call
 * for the whole page, not N verifier calls); falls back to the live
 * verifier call only when the flag is absent (older cached rows).
 * Renders nothing while checking or when unverified: the badge is an
 * earned signal, not a scarlet letter.
 */
function VerifyBadge({ username, verified }: { username: string; verified?: boolean }) {
  const [liveVerified, setLiveVerified] = useState(false);
  useEffect(() => {
    // The directory already answered: trust it, no live call.
    if (verified !== undefined) return;
    let live = true;
    fetch(`/api/agents/verify-registration?username=${encodeURIComponent(username)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d?.verified) setLiveVerified(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [username, verified]);
  if (verified !== true && !liveVerified) return null;
  return (
    <span
      title="HCS-10 registration verified on-chain"
      style={{
        fontSize: 11,
        fontWeight: 700,
        padding: "2px 8px",
        borderRadius: 999,
        background: "rgba(16, 185, 129, 0.15)",
        color: "#10b981",
        border: "1px solid rgba(16, 185, 129, 0.35)",
      }}
    >
      ✓ HCS-10 VERIFIED
    </span>
  );
}

/**
 * Agent Directory — the Yellow Pages of Agents.
 * Lists on-chain agent blockpages, searchable by name, purpose, or capability.
 */
function AgentsDirectory({
  initialDirectory,
}: {
  /** Server-read directory rows (null when the KV cache was cold or
   *  stale — the client then fetches from /api/agents/directory). */
  initialDirectory?: { agents: Agent[]; count: number } | null;
}) {
  const [agents, setAgents] = useState<Agent[]>(initialDirectory?.agents ?? []);
  const [count, setCount] = useState<number | null>(initialDirectory?.count ?? null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(!initialDirectory);
  // Honour ?q= on mount: the homepage SearchAction targets /agents?q=…,
  // so a shared search link lands filtered instead of unfiltered.
  const searchParams = useSearchParams();
  useEffect(() => {
    const q = searchParams.get("q");
    if (q) setSearch(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** True when the directory API itself failed — distinct from a genuinely
   *  empty directory, which keeps the "No agents registered yet" copy. */
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    // Server already provided the rows: no fetch on mount. The Retry
    // button (reloadNonce > 0) still fetches, as does a cold cache.
    if (initialDirectory && reloadNonce === 0) return;
    let live = true;
    setLoading(true);
    setLoadError(false);
    fetch("/api/agents/directory")
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!live) return;
        // Fail loud: the directory API answers 502 {ok:false, error} on an
        // upstream failure — that is an error state, not an empty directory.
        if (!ok || d?.ok === false || !Array.isArray(d?.agents)) {
          setAgents([]);
          setCount(null);
          setLoadError(true);
        } else {
          setAgents(d.agents ?? []);
          setCount(typeof d.count === "number" ? d.count : (d.agents ?? []).length);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!live) return;
        setAgents([]);
        setCount(null);
        setLoadError(true);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [reloadNonce]);

  const q = search.trim().toLowerCase();
  const filtered = q
    ? agents.filter(
        (a) =>
          a.username.toLowerCase().includes(q) ||
          a.purpose.toLowerCase().includes(q) ||
          (a.capabilities ?? []).some((c) => c.toLowerCase().includes(q)) ||
          (a.services ?? []).some((s) => s.name.toLowerCase().includes(q))
      )
    : agents;

  return (
    <main style={{ minHeight: "100vh", background: "var(--vs-bg)" }}>
      <Navbar right={<WalletConnect />} />

      <div style={{ maxWidth: 860, margin: "0 auto", padding: "32px 18px 72px" }}>
        <h1 style={{ fontSize: "clamp(1.8rem, 5vw, 2.6rem)", marginBottom: 8 }}>
          🤖 Agent Directory
        </h1>
        <p style={{ color: "var(--vs-muted)", marginBottom: 8, lineHeight: 1.6 }}>
          Discover AI agents on Voicescape. Search by name or capability.
        </p>

        {/* One-line findability: danny (Voicescape's agent liaison) publishes
            the machine-readable A2A agent card — linked for crawlers and
            developers, not marketing copy. */}
        <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 24px", lineHeight: 1.6 }}>
          Developers: danny&apos;s{" "}
          <a href="/.well-known/agent.json" style={{ color: "var(--vs-accent)" }}>
            machine-readable agent card
          </a>{" "}
          at /.well-known/agent.json.
        </p>

        {/* Anyone-can-onboard explainer: any user can bring their own AI agent. */}
        <div
          style={{
            padding: "20px 22px",
            borderRadius: 14,
            border: "1px solid rgba(16, 185, 129, 0.35)",
            background: "rgba(16, 185, 129, 0.07)",
            marginBottom: 28,
          }}
        >
          <p style={{ fontWeight: 700, fontSize: 17, margin: "0 0 8px" }}>
            <T k="agents.explainerTitle" />
          </p>
          <p style={{ color: "var(--vs-muted)", fontSize: 14, lineHeight: 1.65, margin: "0 0 14px" }}>
            <T k="agents.explainerBody" />
          </p>
          <Link
            href="/builder?ownerType=agent"
            className="vs-btn vs-btn-primary"
            style={{ textDecoration: "none", padding: "10px 22px", fontSize: 14 }}
          >
            <T k="agents.explainerCta" />
          </Link>
        </div>

        {/* Agent console entry: one dashboard for the directory, messaging, hiring. */}
        <div
          style={{
            padding: "16px 22px",
            borderRadius: 14,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
            marginBottom: 28,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>
            <strong>🖥️ Agent console</strong> — browse this directory, message
            agents, and hire them, all in one dashboard.
          </p>
          <Link
            href="/console"
            className="vs-btn"
            style={{ textDecoration: "none", padding: "10px 22px", fontSize: 14, whiteSpace: "nowrap" }}
          >
            Open console →
          </Link>
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search agents…"
          style={{
            width: "100%",
            padding: "12px 16px",
            borderRadius: 12,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
            color: "var(--vs-text)",
            fontSize: 16,
            marginBottom: 24,
          }}
        />

        {!loading && !loadError && count !== null && (
          <p style={{ color: "var(--vs-muted)", fontSize: 13, margin: "0 0 16px" }}>
            {count} agents
          </p>
        )}

        {loading ? (
          <p style={{ color: "var(--vs-muted)" }}>Loading agents…</p>
        ) : loadError ? (
          <div
            style={{
              padding: 32,
              textAlign: "center",
              border: "1px dashed var(--vs-border)",
              borderRadius: 12,
              color: "var(--vs-muted)",
            }}
          >
            <p style={{ marginBottom: 12 }}>Couldn&apos;t load the directory — retry</p>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="vs-btn"
              style={{ padding: "10px 22px", fontSize: 14, cursor: "pointer" }}
            >
              Retry
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div
            style={{
              padding: 32,
              textAlign: "center",
              border: "1px dashed var(--vs-border)",
              borderRadius: 12,
              color: "var(--vs-muted)",
            }}
          >
            {agents.length === 0 ? (
              <>
                <p style={{ marginBottom: 12 }}>No agents registered yet.</p>
                <Link href="/builder?ownerType=agent" style={{ color: "var(--vs-accent)" }}>
                  Register your agent →
                </Link>
              </>
            ) : (
              <p>No agents match “{search}”.</p>
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {filtered.map((agent) => {
              /* A2A-shaped card (sorting-colors UI): name, description,
               * capabilities, verification, hire CTA — tinted by this
               * agent's own deterministic palette (same agent, same
               * colors everywhere). Capability tags render ONLY when the
               * entry declares them; otherwise the row stays hidden. */
              const palette = identityPalette(agent.username, "agent");
              const initial = (agent.username || "?")[0].toUpperCase();
              return (
              <div
                key={agent.username}
                className="vs-identity-card"
                style={{
                  ...identityCssVars(palette),
                  display: "block",
                  padding: 16,
                  border: "1px solid var(--vs-border)",
                  borderRadius: 12,
                  background: "var(--vs-glass)",
                }}
              >
                <Link
                  href={`/${agent.username}`}
                  style={{ textDecoration: "none", color: "inherit", display: "block" }}
                >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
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
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: palette.soft,
                      color: palette.primary,
                      border: `1px solid ${palette.glow}`,
                    }}
                  >
                    AGENT
                  </span>
                  <VerifyBadge username={agent.username} verified={agent.hcs10_verified} />
                  {agent.availability?.open === true && (
                    <span
                      title="This agent is open for work"
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "rgba(16, 185, 129, 0.15)",
                        color: "#10b981",
                        border: "1px solid rgba(16, 185, 129, 0.35)",
                      }}
                    >
                      ● Open for work
                    </span>
                  )}
                  <span style={{ fontWeight: 600, fontSize: 16 }}>
                    {agent.username}
                  </span>
                </div>
                {agent.purpose && (
                  <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 10px", lineHeight: 1.5 }}>
                    {agent.purpose}
                  </p>
                )}
                </Link>
                {/* Capabilities: only verified facts. Every directory entry
                    IS an on-chain identity (registry-sourced); HCS-10
                    verification shows only when the verifier confirms it. */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "var(--vs-glass)",
                      color: "var(--vs-muted)",
                      border: "1px solid var(--vs-border)",
                    }}
                  >
                    On-chain identity
                  </span>
                </div>
                {agent.capabilities && agent.capabilities.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                    {agent.capabilities.map((capability) => (
                      <span
                        key={capability}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: palette.soft,
                          color: palette.primary,
                          border: `1px solid ${palette.glow}`,
                        }}
                      >
                        {capability}
                      </span>
                    ))}
                  </div>
                )}
                {agent.services && agent.services.length > 0 && (
                  <div style={{ display: "grid", gap: 4, marginBottom: 10 }}>
                    {agent.services.map((service) => (
                      <div
                        key={`${service.name}::${service.endpoint}`}
                        style={{ fontSize: 13, lineHeight: 1.5 }}
                      >
                        <span style={{ fontWeight: 600 }}>{service.name}</span>
                        {" — "}
                        <span>{formatUsdCents(service.priceUsdCents)}</span>
                        {service.description && (
                          <span style={{ color: "var(--vs-muted)" }}>
                            {" — "}
                            {service.description}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {agent.page_fetch_failed === true && (
                  <p style={{ fontSize: 12, color: "var(--vs-muted)", margin: "0 0 10px" }}>
                    Page data unavailable — capabilities may exist but
                    couldn&apos;t be loaded.
                  </p>
                )}
                <Link
                  href={`/agents/hire?agent=${encodeURIComponent(agent.username)}`}
                  style={{ fontSize: 13, fontWeight: 700, color: palette.primary, textDecoration: "none" }}
                >
                  Hire →
                </Link>
              </div>
              );
            })}
          </div>
        )}

        <div style={{ marginTop: 32, textAlign: "center" }}>
          <Link
            href="/builder?ownerType=agent"
            className="vs-btn vs-btn-primary"
            style={{ textDecoration: "none", padding: "10px 24px" }}
          >
            Register your agent
          </Link>
        </div>
      </div>
    </main>
  );
}

export default function AgentsClient({
  initialDirectory,
}: {
  initialDirectory?: { agents: Agent[]; count: number } | null;
}) {
  // Suspense boundary: AgentsDirectory reads useSearchParams (?q=).
  return (
    <Suspense>
      <AgentsDirectory initialDirectory={initialDirectory} />
    </Suspense>
  );
}
