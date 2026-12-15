"use client";

/**
 * Seller refund-promise editor (builder, per service).
 *
 * The seller writes plain refund terms, picks a window + valid-until
 * date, and taps Sign: the canonical document (lib/refund-promise.ts)
 * is pinned to IPFS, digested (sha256 of the exact bytes), and signed
 * with the seller's OWN wallet (free message signature — no
 * transaction, no fee, the dapp never sees a key). The signed
 * declaration lands on the service item; it goes live when the seller
 * publishes the page, and the x402 gateway then pins it in the 402 +
 * receipt, bound to the payTo account (server re-verifies at 402
 * time). No promise = receipts read explicit "none" — said plainly
 * here, never implied.
 *
 * A refund is a new transfer from the seller's payout account, not a
 * reversal; Voicescape never holds the money. The copy says so.
 */

import { useState } from "react";
import {
  buildRefundPromiseDocument,
  buildRefundPromiseSignMessage,
  refundPromiseDigest,
  refundPromiseUiStatus,
  refundPromiseValidUntilIso,
  validateRefundPromiseDraft,
  type DeclaredRefundPromise,
} from "@/lib/refund-promise";
import { pinRefundPromiseDocument } from "@/lib/ipfs";
import {
  signWalletMessage,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
} from "@/lib/signed-page-updates";
import { getHederaPairing, useWallet } from "@/lib/wallet";
import { useLanguage } from "@/lib/i18n/LanguageContext";

export interface RefundPromiseServiceItem {
  name: string;
  refundPromise?: DeclaredRefundPromise;
}

function defaultValidUntil(): string {
  const d = new Date(Date.now() + 90 * 24 * 3600_000);
  return d.toISOString().slice(0, 10);
}

export default function RefundPromiseEditor({
  service,
  onChange,
}: {
  service: RefundPromiseServiceItem;
  /** Receives the signed declaration, or undefined to remove it. */
  onChange: (promise: DeclaredRefundPromise | undefined) => void;
}) {
  const { account } = useWallet();
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState("");
  const [windowDays, setWindowDays] = useState(14);
  const [validUntil, setValidUntil] = useState(defaultValidUntil);
  const [step, setStep] = useState<"idle" | "pinning" | "signing">("idle");
  const [error, setError] = useState<string | null>(null);
  const [justSigned, setJustSigned] = useState(false);

  const { status, promise } = refundPromiseUiStatus(
    service.refundPromise,
    account && /^0\.0\.\d+$/.test(account) ? account : null,
    Date.now(),
  );

  const sign = async () => {
    setError(null);
    setJustSigned(false);
    const pairing = getHederaPairing();
    const sellerAccount = pairing?.accountId ?? account;
    if (!pairing || !sellerAccount || !/^0\.0\.\d+$/.test(sellerAccount)) {
      setError(
        t("refund.connectFirst"),
      );
      return;
    }
    if (!service.name.trim()) {
      setError(t("refund.nameFirst"));
      return;
    }
    const draft = { terms, windowDays, validUntil };
    const invalid = validateRefundPromiseDraft(draft, Date.now());
    if (invalid) {
      setError(invalid);
      return;
    }
    try {
      setStep("pinning");
      const documentText = buildRefundPromiseDocument({
        serviceName: service.name,
        sellerAccount,
        draft,
      });
      const { url } = await pinRefundPromiseDocument(documentText);
      const digest = await refundPromiseDigest(documentText);
      const signedAt = new Date().toISOString();
      const fields = {
        url,
        digest,
        valid_until: refundPromiseValidUntilIso(validUntil),
        signer_account: sellerAccount,
        signed_at: signedAt,
      };
      setStep("signing");
      const signature = await signWalletMessage({
        connector: pairing.hc,
        signerAccountId: sellerAccount,
        message: buildRefundPromiseSignMessage(fields),
      });
      onChange({ ...fields, signature });
      setJustSigned(true);
      setOpen(false);
    } catch (e) {
      if (e instanceof SignedUpdateSignTimeoutError) {
        setError(
          t("refund.approveWallet"),
        );
      } else if (e instanceof SignedUpdateSignUnavailableError) {
        setError(t("refund.approveWallet"));
      } else {
        setError(e instanceof Error ? e.message : "Signing failed — nothing was changed.");
      }
    } finally {
      setStep("idle");
    }
  };

  return (
    <div className="vb-field" style={{ marginTop: 8 }}>
      <span className="vs-label">{t("refund.title")}</span>
      {status === "none" && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.none")}
        </p>
      )}
      {status === "live" && promise && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.live").replace("{account}", promise.signer_account).replace("{date}", promise.valid_until.slice(0, 10))}{" "}<a href={promise.url} target="_blank" rel="noreferrer">↗</a>
        </p>
      )}
      {status === "expired" && promise && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.expired").replace("{date}", promise.valid_until.slice(0, 10))}
        </p>
      )}
      {status === "signer-mismatch" && promise && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.mismatch").replace("{account}", promise.signer_account)}
        </p>
      )}
      {status === "malformed" && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.malformed")}
        </p>
      )}
      {justSigned && (
        <p className="vs-hint" style={{ marginTop: 0 }}>
          {t("refund.signed")}
        </p>
      )}

      {!open && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="vs-btn vs-btn-ghost" onClick={() => setOpen(true)}>
            {status === "none" ? t("refund.add") : t("refund.signNew")}
          </button>
          {service.refundPromise && (
            <button
              type="button"
              className="vs-btn vs-btn-ghost"
              onClick={() => {
                onChange(undefined);
                setJustSigned(false);
              }}
            >
              {t("refund.remove")}
            </button>
          )}
        </div>
      )}

      {open && (
        <>
          <p className="vs-hint" style={{ marginTop: 0 }}>
            {t("refund.claimsHint")}
          </p>
          <label className="vb-field">
            <span className="vs-label">{t("refund.terms")}</span>
            <textarea
              className="vs-input"
              rows={4}
              maxLength={2000}
              value={terms}
              placeholder="e.g. If the call fails or returns an error after payment, message me within the window with your receipt and I refund the full amount to the paying account."
              onChange={(e) => setTerms(e.target.value)}
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">{t("refund.window")}</span>
            <input
              className="vs-input"
              inputMode="numeric"
              value={String(windowDays)}
              onChange={(e) =>
                setWindowDays(Math.max(0, Math.floor(Number(e.target.value.replace(/[^0-9]/g, "")) || 0)))
              }
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">{t("refund.goodUntil")}</span>
            <input
              className="vs-input"
              type="date"
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
            />
          </label>
          {error && <p className="vb-error">{error}</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="vs-btn"
              disabled={step !== "idle"}
              onClick={() => void sign()}
            >
              {step === "pinning"
                ? t("refund.pinning")
                : step === "signing"
                  ? t("refund.approveWallet")
                  : t("refund.pinSign")}
            </button>
            <button
              type="button"
              className="vs-btn vs-btn-ghost"
              disabled={step !== "idle"}
              onClick={() => setOpen(false)}
            >
              {t("refund.cancel")}
            </button>
          </div>
        </>
      )}
      {!open && error && <p className="vb-error">{error}</p>}
    </div>
  );
}
