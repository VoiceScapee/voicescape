import { T } from "@/components/T";

/**
 * FundingPanel — the one Squid funding-route panel, reused everywhere
 * a first-timer stalls (Dec 11 2026 whole-UI Phase 2; scope:
 * voicescape-squid-integrator-ux-scope-2026-12-11.md).
 *
 * Framing (settled, non-negotiable): TWO settlement rails (Hedera
 * contract 98/2 + x402 gateway) and ONE Squid funding route that tops
 * up your OWN Hedera wallet. It is not a way to pay a page, never
 * "pay with USDC", no 98/2 on the funding leg, never custodial.
 *
 * Display/link only: no quote call, no signing, no spend from here.
 * The CTA links out to the live Hedera bridge UI without any
 * integrator id in the URL (the id stays server-side for the agent
 * MCP path; a server-side quote proxy is a later, separate decision).
 * Fee copy is example-labelled (~14c fixed, $5 sensible minimum,
 * $5 → ~$4.84) with the quote named as the source of truth.
 *
 * Placements: tip panel (token-empty state + pay-sheet entry),
 * builder publish/connect area, /account settings. `collapsible`
 * renders the one entry phrase as a <details> summary so the panel
 * never crowds a pay sheet; the full panel is one tap away.
 */

const BRIDGE_URL = "https://www.saucerswap.finance/bridge";

function FundingBody() {
  return (
    <div className="vs-fund-body">
      <p className="vs-fund-kicker">
        <span className="vs-fund-badge">
          <T k="fund.badge" />
        </span>
      </p>
      <h3 className="vs-fund-title">
        <T k="fund.title" />
      </h3>
      <p className="vs-fund-intro">
        <T k="fund.intro" />
      </p>
      <div className="vs-fund-steps">
        <div className="vs-fund-step">
          <span className="vs-fund-num" aria-hidden="true">1</span>
          <strong>
            <T k="fund.step1t" />
          </strong>
          <p>
            <T k="fund.step1" />
          </p>
        </div>
        <div className="vs-fund-step">
          <span className="vs-fund-num" aria-hidden="true">2</span>
          <strong>
            <T k="fund.step2t" />
          </strong>
          <p>
            <T k="fund.step2" />
          </p>
        </div>
        <div className="vs-fund-step">
          <span className="vs-fund-num" aria-hidden="true">3</span>
          <strong>
            <T k="fund.step3t" />
          </strong>
          <p>
            <T k="fund.step3" />
          </p>
        </div>
      </div>
      <p className="vs-fund-fee">
        <T k="fund.fee" />
      </p>
      <p className="vs-fund-next">
        <T k="fund.next" />
      </p>
      <a
        className="vs-btn vs-btn-ghost vs-fund-cta"
        href={BRIDGE_URL}
        target="_blank"
        rel="noopener noreferrer"
      >
        <T k="fund.cta" /> →
      </a>
    </div>
  );
}

export default function FundingPanel({
  collapsible = false,
}: {
  collapsible?: boolean;
}) {
  if (collapsible) {
    return (
      <details className="vs-fund vs-fund-collapsible">
        <summary className="vs-fund-entry">
          <T k="fund.entry" />
        </summary>
        <FundingBody />
      </details>
    );
  }
  return (
    <div className="vs-fund">
      <FundingBody />
    </div>
  );
}
