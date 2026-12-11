"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatUsdCents } from "@/app/agents/hire/helpers";
import { identityCssVars, identityPalette } from "@/lib/identity-palette";
import type { DirectoryAgent } from "@/lib/server/agents-directory";
import { HolidayBadgeCount } from "@/components/HolidayBadges";
import { GuardrailPills } from "@/components/GuardrailPills";

/**
 * AgentRow — the one agent card, shared by the /agents directory and
 * the Explore agents tab (nav simplification Phase 2, Dec 5 2026, C7/C8).
 *
 * Capability-first: capabilities lead, price appears ONLY next to a
 * listed service. When the page loaded fine but lists no services the
 * row says so honestly ("No services listed yet") instead of leaving
 * the buyer to guess; when the page itself failed to load it says
 * "Page data unavailable" instead — the two states are different and
 * must never be confused.
 */

export type AgentRowAgent = Pick<
  DirectoryAgent,
  | "username"
  | "purpose"
  | "capabilities"
  | "services"
  | "availability"
  | "owner_type_verified"
  | "trust"
  | "hcs10_verified"
  | "page_fetch_failed"
  | "registeredAt"
>;

const BADGE_STYLE: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  padding: "2px 8px",
  borderRadius: 999,
  background: "rgba(16, 185, 129, 0.15)",
  // One verified green (Dec 7 vibe pass): the #10b981 literal was
  // 2.22:1 on cream as text; the wash stays a decorative tint.
  color: "var(--vs-verified)",
  border: "1px solid rgba(16, 185, 129, 0.35)",
  textDecoration: "none",
};

/**
 * HCS-10 verified badge — shown ONLY when the agent completed HCS-10
 * registration (inbound + outbound topics on chain, HCS-11 profile via
 * the account memo, plus the register message when a registry is
 * configured). Reads the directory's `hcs10_verified` flag (one call
 * for the whole page, not N verifier calls); falls back to the live
 * verifier call only when the flag is absent (older cached rows).
 * Renders nothing while checking or when unverified: the badge is an
 * earned signal, not a scarlet letter — never a red X.
 *
 * When the verifier confirms a registry registration, the badge links
 * to that register message on HashScan so anyone can check the proof
 * themselves. When no registry topic is configured there is nothing to
 * link — the badge renders unlinked, never a dead link.
 */
export function VerifyBadge({ username, verified }: { username: string; verified?: boolean }) {
  const [liveVerified, setLiveVerified] = useState(false);
  const [registryTopicId, setRegistryTopicId] = useState<string | null>(null);

  useEffect(() => {
    // The directory already answered: trust it, no live call — unless
    // we still need the registry topic for the HashScan link.
    if (verified === true) {
      let live = true;
      fetch(`/api/agents/verify-registration?username=${encodeURIComponent(username)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const reg = d?.checks?.registryRegistration;
          if (live && reg?.status === "confirmed" && typeof reg?.topicId === "string") {
            setRegistryTopicId(reg.topicId);
          }
        })
        .catch(() => {});
      return () => {
        live = false;
      };
    }
    if (verified !== undefined) return;
    let live = true;
    fetch(`/api/agents/verify-registration?username=${encodeURIComponent(username)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live) return;
        if (d?.verified) {
          setLiveVerified(true);
          const reg = d?.checks?.registryRegistration;
          if (reg?.status === "confirmed" && typeof reg?.topicId === "string") {
            setRegistryTopicId(reg.topicId);
          }
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [username, verified]);

  if (verified !== true && !liveVerified) return null;
  const label = "✓ HCS-10 VERIFIED";
  const title =
    "HCS-10 registration verified on-chain: identity topics + HCS-11 profile. This proves identity, not that endpoints work or claims are true — verify with a 402 handshake before paying.";
  if (registryTopicId) {
    return (
      <a
        href={`https://hashscan.io/mainnet/topic/${registryTopicId}`}
        target="_blank"
        rel="noreferrer"
        title={`${title} (registry message on HashScan)`}
        style={BADGE_STYLE}
      >
        {label}
      </a>
    );
  }
  return (
    <span title={title} style={BADGE_STYLE}>
      {label}
    </span>
  );
}

export function AgentRow({ agent }: { agent: AgentRowAgent }) {
  /* A2A-shaped card (sorting-colors UI): name, description,
   * capabilities, verification, hire CTA — tinted by this agent's
   * own deterministic palette (same agent, same colors everywhere).
   * Capability tags render ONLY when the entry declares them. */
  const palette = identityPalette(agent.username, "agent");
  const initial = (agent.username || "?")[0].toUpperCase();
  const services = agent.services ?? [];
  const pageFailed = agent.page_fetch_failed === true;

  return (
    <div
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
      <Link href={`/${agent.username}`} style={{ textDecoration: "none", color: "inherit", display: "block" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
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
              // AA-safe light-surface text (7.1–12.5:1 on cream) — NOT
              // palette.primary, which failed AA as small text on the
              // light shell (Dec 7 vibe pass). "AGENT" + the card's
              // name/handle carry the meaning; the tint is redundant.
              color: palette.text,
              border: `1px solid ${palette.glow}`,
            }}
          >
            AGENT
          </span>
          <VerifyBadge username={agent.username} verified={agent.hcs10_verified} />
          {/* Holiday badges: computed from the on-chain registration
              timestamp — the newest badge's mark + the count. Renders
              nothing when the agent earned no badge. */}
          <HolidayBadgeCount registeredAt={agent.registeredAt} />
          <span style={{ fontWeight: 600, fontSize: 16 }}>{agent.username}</span>
        </div>
        {agent.purpose && (
          <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 10px", lineHeight: 1.5 }}>
            {agent.purpose}
          </p>
        )}
      </Link>
      {/* Capabilities: only verified facts. Every directory entry IS an
          on-chain identity (registry-sourced); HCS-10 verification
          shows only when the verifier confirms it. */}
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
      {/* Guardrail pills (Phase A): Tier V facts only — owner
          disclosure from the registry record, settled payments
          checked on the mirror node, owner-set availability.
          Absence renders nothing. Max 3 on cards (scope §1.3). */}
      <GuardrailPills
        max={3}
        input={{
          ownerTypeVerified: agent.owner_type_verified === true,
          paymentsVerified: agent.trust?.paymentsVerified ?? null,
          paymentsTxCount: agent.trust?.components?.payments?.txCount ?? null,
          openForWork: agent.availability?.open === true,
        }}
        style={{ marginBottom: 10 }}
      />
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
                // AA-safe light-surface text — NOT palette.primary
                // (Dec 7 vibe pass; see the AGENT badge above).
                color: palette.text,
                border: `1px solid ${palette.glow}`,
              }}
            >
              {capability}
            </span>
          ))}
        </div>
      )}
      {services.length > 0 ? (
        <div style={{ display: "grid", gap: 4, marginBottom: 10 }}>
          {services.map((service) => (
            <div key={`${service.name}::${service.endpoint}`} style={{ fontSize: 13, lineHeight: 1.5 }}>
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
      ) : (
        !pageFailed && (
          <p style={{ fontSize: 13, color: "var(--vs-muted)", margin: "0 0 10px" }}>
            No services listed yet.
          </p>
        )
      )}
      {pageFailed && (
        <p style={{ fontSize: 12, color: "var(--vs-muted)", margin: "0 0 10px" }}>
          Page data unavailable — capabilities may exist but couldn&apos;t be loaded.
        </p>
      )}
      <Link
        href={`/agents/hire?agent=${encodeURIComponent(agent.username)}`}
        // AA-safe light-surface text — NOT palette.primary (Dec 7 vibe
        // pass). The card border + avatar still carry the identity tint.
        style={{ fontSize: 13, fontWeight: 700, color: palette.text, textDecoration: "none" }}
      >
        Hire →
      </Link>
    </div>
  );
}
