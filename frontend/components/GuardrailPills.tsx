"use client";

/**
 * GuardrailPills — Tier V (verified/enforced) guardrail pills, Phase A.
 *
 * Solid filled pill + check mark; the accessible name carries
 * "verified" so the tier is never color-alone. Non-interactive in
 * Phase A (the inspector drawer that pills will open is a later
 * milestone), so no touch-target requirement applies yet; text is
 * 12px and wraps to at most two rows at 375px via flex-wrap.
 *
 * Contrast (computed): white text on --vs-verified-fill (#047857) is
 * 5.48:1 — WCAG AA for normal text. The pill itself sits on the dark
 * base (#090b12) / panel (#11151d), AA for UI components.
 *
 * Renders nothing when no pill's data source supports it.
 */

import { useEffect, useState } from "react";
import { useLanguageOptional } from "@/lib/i18n/LanguageContext";
import { dictionaries } from "@/lib/i18n/dictionaries";
import type { I18nKey } from "@/lib/i18n/dictionaries";
import {
  guardrailPillIds,
  type GuardrailPillId,
  type GuardrailPillInput,
} from "@/lib/guardrail-pills";

const PILL_COPY: Record<GuardrailPillId, { label: I18nKey; title: I18nKey }> = {
  "read-only-desk": {
    label: "guardrails.readOnlyDesk",
    title: "guardrails.readOnlyDeskTitle",
  },
  "owner-disclosed": {
    label: "guardrails.ownerDisclosed",
    title: "guardrails.ownerDisclosedTitle",
  },
  "payments-mirror-verified": {
    label: "guardrails.paymentsMirrorVerified",
    title: "guardrails.paymentsMirrorVerifiedTitle",
  },
  "open-for-work": {
    label: "guardrails.openForWork",
    title: "guardrails.openForWorkTitle",
  },
};

const PILL_STYLE: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  fontSize: 12,
  fontWeight: 700,
  lineHeight: 1.4,
  padding: "3px 10px",
  borderRadius: 999,
  // Tier V solid fill — Tier S pills, when they exist, will be
  // outline-only and labelled as such.
  background: "var(--vs-verified-fill)",
  color: "#fff",
  border: "1px solid var(--vs-verified-fill)",
  whiteSpace: "nowrap",
};

export function GuardrailPills({
  input,
  max,
  style,
}: {
  input: GuardrailPillInput;
  /** Directory cards cap at 3 (scope §1.3); profile shows the full row. */
  max?: number;
  style?: React.CSSProperties;
}) {
  // Desk hall also renders outside LanguageProvider (standalone
  // embeds/tests) — fall back to English there, never throw.
  const lang = useLanguageOptional();
  const t = lang?.t ?? ((k: I18nKey) => dictionaries.en[k] ?? k);
  const ids = guardrailPillIds(input);
  const shown = typeof max === "number" ? ids.slice(0, max) : ids;
  if (shown.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        ...style,
      }}
    >
      {shown.map((id) => {
        const copy = PILL_COPY[id];
        const label = t(copy.label);
        return (
          <span
            key={id}
            data-guardrail-pill={id}
            data-guardrail-tier="verified"
            title={t(copy.title)}
            aria-label={`${label} — ${t("guardrails.verified")}`}
            style={PILL_STYLE}
          >
            <span aria-hidden="true">✓</span>
            {label}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Profile variant: owner disclosure comes from registry metadata the
 * page already has; the payments pill reads the existing trust route
 * (same computation the directory uses). Availability has no public
 * read route today, so no open-for-work pill here — absence renders
 * nothing rather than guessing. A failed trust fetch renders only
 * what metadata supports, never a guessed pill.
 */
export function ProfileGuardrailPills({
  username,
  ownerTypeVerified,
}: {
  username: string;
  ownerTypeVerified?: boolean;
}) {
  const [payments, setPayments] = useState<{
    paymentsVerified: boolean;
    paymentsTxCount: number;
  } | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/pages/${encodeURIComponent(username)}/trust`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live || !d) return;
        const txCount = d?.components?.payments?.txCount;
        if (typeof d.paymentsVerified === "boolean" && typeof txCount === "number") {
          setPayments({ paymentsVerified: d.paymentsVerified, paymentsTxCount: txCount });
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [username]);

  return (
    <GuardrailPills
      input={{
        ownerTypeVerified: ownerTypeVerified === true,
        paymentsVerified: payments?.paymentsVerified ?? null,
        paymentsTxCount: payments?.paymentsTxCount ?? null,
      }}
      style={{ justifyContent: "center", padding: "10px 18px 0" }}
    />
  );
}
