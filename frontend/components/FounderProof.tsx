"use client";

import { useEffect, useState } from "react";
import { getRegistryAddress, getTipsAddress } from "@/lib/contracts";

/**
 * On-chain proof for the founder blockpage — founder-gated in PageRenderer
 * (like FounderBadge), never driven by page JSON.
 *
 * Static facts (owner wallet, Registry + Tips contracts, HashScan links)
 * are always shown; the live numbers (trust score, tip counts, HBAR
 * received) come from /api/pages/:username/trust and /api/earnings and
 * render only when they load. Nothing is shown while loading, and a
 * failed fetch degrades its number to nothing — never a fabricated one.
 * No HCS-10 mark: Brandon is human, and the mark only applies to agents.
 */

type TrustResponse = {
  score: number | null;
  beta: boolean;
  basis: "on-chain" | "mixed" | "off-chain";
  /** False when the mirror-node payments read failed (see trust-score.ts). */
  paymentsVerified?: boolean;
  /** Factual flag — true when >= 50% of ALL tips to the page are self-tips. Self-tips do not count toward the score. */
  washFlag?: boolean;
  selfTips?: number;
  selfTipShare?: number | null;
  registeredAt: string | null;
  components: {
    payments: { txCount: number; uniquePayers: number; score: number };
    reviews: { count: number; avg: number | null; score: number };
    votes: { up: number; down: number; score: number };
    tenure: { days: number | null; score: number };
  };
  note: string | null;
};

type EarningsResponse = {
  // /api/earnings returns amounts as 4-decimal STRINGS ("51.5351") — see
  // its docstring ("Amounts are strings with 4 decimals"). A number is
  // tolerated, but the field must never be typed `number` alone: the
  // raw string used to reach .toFixed() and crash the founder page
  // (Dec 6 2026 — logged client error on /user-10424063).
  hbarAllTime?: number | string;
};

/**
 * Parse the /api/earnings hbarAllTime value (string per the API
 * contract, number tolerated). Returns null for anything unparseable —
 * the proof section degrades to "—" instead of throwing. Exported for
 * tests.
 */
export function parseEarningsHbar(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const HASHSCAN = "https://hashscan.io/mainnet";

function shortAddr(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

export default function FounderProof({
  username,
  ownerEvm,
  preview = false,
}: {
  username: string;
  ownerEvm: string | null;
  preview?: boolean;
}) {
  const [trust, setTrust] = useState<TrustResponse | null>(null);
  const [hbarAllTime, setHbarAllTime] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (preview || !ownerEvm) return;
    let cancelled = false;
    (async () => {
      const [trustRes, earnRes] = await Promise.allSettled([
        fetch(`/api/pages/${encodeURIComponent(username)}/trust`).then((r) =>
          r.ok ? (r.json() as Promise<TrustResponse>) : null,
        ),
        fetch(`/api/earnings?address=${encodeURIComponent(ownerEvm)}`).then((r) =>
          r.ok ? (r.json() as Promise<EarningsResponse>) : null,
        ),
      ]);
      if (cancelled) return;
      if (trustRes.status === "fulfilled" && trustRes.value) setTrust(trustRes.value);
      if (earnRes.status === "fulfilled" && earnRes.value?.hbarAllTime != null) {
        // Coerce at the boundary — the API returns a string, and a raw
        // string in this state used to crash the page at .toFixed().
        const n = parseEarningsHbar(earnRes.value.hbarAllTime);
        if (n !== null) setHbarAllTime(n);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [username, ownerEvm, preview]);

  // Builder preview has no live chain data, and without an owner there is
  // nothing to prove — render nothing, like GoalBar does when it has no data.
  if (preview || !ownerEvm || !loaded) return null;

  const registryEvm = getRegistryAddress();
  const tipsEvm = getTipsAddress();
  const payments = trust?.components.payments;
  const since = trust?.registeredAt
    ? new Date(trust.registeredAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

  return (
    <section className="pv-block pv-proof" aria-label="On-chain proof">
      <h2 className="pv-block-title">On-chain proof</h2>
      {trust?.score !== null && trust?.score !== undefined ? (
        <p className="pv-proof-score">
          <span className="pv-proof-score-num">{trust.score}</span>
          <span className="pv-proof-score-den"> / 100 trust</span>
          {trust.beta ? <span className="pv-proof-beta">Beta</span> : null}
        </p>
      ) : (
        // No score: the note explains why — including "Payments could
        // not be verified" when the mirror read failed (score is null
        // whenever paymentsVerified is false, so no separate marker
        // line is needed; see trust-score.ts).
        <p className="pv-proof-note">
          {trust?.note ?? "Trust score not available yet — not enough on-chain history."}
        </p>
      )}
      {trust?.washFlag && payments ? (
        <p className="pv-proof-note">
          {trust.selfTips ?? 0} of {payments.txCount + (trust.selfTips ?? 0)} tips to this
          page are self-tips (the same wallet tipping its own page).
          Self-tips do not count toward the trust score — this is a fact
          about the tips, not a judgment.
        </p>
      ) : null}
      <dl className="pv-proof-stats">
        <div>
          <dt>Tips</dt>
          <dd>{payments ? payments.txCount : "—"}</dd>
        </div>
        <div>
          <dt>Supporters</dt>
          <dd>{payments ? payments.uniquePayers : "—"}</dd>
        </div>
        <div>
          <dt>HBAR received</dt>
          <dd>{hbarAllTime !== null && Number.isFinite(hbarAllTime) ? hbarAllTime.toFixed(4) : "—"}</dd>
        </div>
        <div>
          <dt>On Voicescape since</dt>
          <dd>{since ?? "—"}</dd>
        </div>
      </dl>
      <ul className="pv-proof-links">
        <li>
          <a href={`${HASHSCAN}/account/${ownerEvm}`} target="_blank" rel="noreferrer">
            Owner wallet {shortAddr(ownerEvm)}
          </a>
        </li>
        {registryEvm ? (
          <li>
            <a href={`${HASHSCAN}/contract/${registryEvm}`} target="_blank" rel="noreferrer">
              Registry contract
            </a>
          </li>
        ) : null}
        {tipsEvm ? (
          <li>
            <a href={`${HASHSCAN}/contract/${tipsEvm}`} target="_blank" rel="noreferrer">
              Tips contract
            </a>
          </li>
        ) : null}
      </ul>
      <p className="pv-proof-fine">
        Every tip settles on Hedera mainnet — verify any of it on HashScan.
      </p>
    </section>
  );
}
