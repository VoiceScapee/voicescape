"use client";

/**
 * <TipModal> — the standard Voicescape tip flow for a username.
 *
 * Amount presets (USD/HBAR), wallet connect, tipPage(username) contract call
 * (98% creator / 2% treasury, enforced on-chain), mirror-node confirmation,
 * and the success receipt. Used by town-hall posts and by the embeddable
 * tip widget (/embed/tip/[username]).
 *
 * Extracted verbatim from components/townhall/PostCard.tsx; the only
 * additions are the display-only `inline` and `initialAmount` props.
 */
import { useEffect, useMemo, useState } from "react";
import { consensusTimestampToDate } from "@/lib/tx-confirm";
import { tipPage, resolvePage, getTipsAddress } from "@/lib/contracts";
import { fetchAccountEvmAddress, isSameOnchainOwner } from "@/lib/account-evm";
import {
  friendlyWalletError,
  isStaleConnectionError,
  repairStaleConnection,
  useWallet,
  WALLET_ADAPTERS,
} from "@/lib/wallet";
import { useSession } from "@/lib/session";
import {
  getEvmProvider,
  isUserRejection,
  submitEvmTip,
  tinybarToWei,
} from "@/lib/evm-wallet";
import { getActiveChain } from "@/lib/chains";
import { getHbarUsdPrice } from "@/lib/x402";
import { usdToWei, hbarToWei } from "@/lib/tokens";
import {
  TIP_CURRENCY_KEY,
  TIP_PANEL_EVENT,
  readTipCurrency,
  type TipCurrency,
} from "@/lib/tip-currency";
import { IconTip, IconClose, IconCheck } from "@/components/icons";
import { useConfirmedTransaction } from "@/hooks/useConfirmedTransaction";
import { WalletTimeoutError } from "@/lib/tx";
import { recordConversionEvent } from "@/lib/metrics";
import type { ConversionContext } from "@/lib/metrics";
import {
  dwellFlowOpen,
  dwellReset,
  dwellSettled,
  dwellSignSubmit,
} from "@/lib/dwell";
import { reportError } from "@/lib/report-error";
import { TxConfirming, TxReceipt, type TxReceiptLine } from "@/components/TxConfirm";
import TipCelebration from "@/components/TipCelebration";
import { useDialogA11y } from "@/components/useDialogA11y";
import { pushToast } from "@/lib/toasts";
import { getAuthHeaders } from "@/lib/auth-client";
import {
  TIP_NETWORK_FEE_HBAR,
  TIP_NETWORK_FEE_USD_APPROX,
  TIP_FINALITY_LABEL,
} from "@/lib/fees";
import { tap, confirmPulse } from "@/lib/haptics";

const TIP_PRESETS = [1, 5, 10];
const TIP_PRESETS_HBAR = [1, 5, 10, 25, 50];

export default function TipModal({
  author,
  onClose,
  inline = false,
  initialAmount,
  surface = "post",
}: {
  author: string;
  onClose: () => void;
  /**
   * Render the bare tip panel with no overlay or close chrome. Used by the
   * embeddable tip widget (/embed/tip/[username]). The tip flow is identical.
   */
  inline?: boolean;
  /**
   * Preselect a tip amount (USD). Display default only — the tip flow,
   * presets, and the on-chain 98/2 split are unchanged.
   */
  initialAmount?: number;
  /**
   * Coarse surface label for telemetry ("blockpage" = /[username] tip
   * panel, "post" = town-hall tip button). Anonymous aggregate only.
   */
  surface?: ConversionContext;
}) {
  const { account, connect, getTxSender } = useWallet();
  const { session, signOut } = useSession();
  // Tip-with-a-note (Idea C): after a tip settles, one extra step writes
  // a guestbook note on the recipient's page with the settled tx id as
  // the join key. No second signature, no gas — the note is off-chain
  // by design (there is no memo field in tipPage or TipSent); the
  // receipt link beside it is the on-chain part. The tip never waits on
  // the note, and declining it leaves a clean settled tip.
  const [noteName, setNoteName] = useState(
    () => session?.username ?? "",
  );
  const [noteBody, setNoteBody] = useState("");
  const [notePosting, setNotePosting] = useState(false);
  const [notePosted, setNotePosted] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const postTipNote = async () => {
    const cleanBody = noteBody.trim();
    if (!cleanBody || notePosting || !txId || !noteAmountHbar) return;
    setNotePosting(true);
    setNoteError(null);
    try {
      const res = await fetch(
        `/api/guest-comments/${encodeURIComponent(author)}/general`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({
            name: noteName.trim() || "a tipper",
            body: cleanBody,
            tip_tx_id: txId,
            tip_amount_hbar: noteAmountHbar,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string" ? data.error : "couldn't post your note",
        );
      }
      setNotePosted(true);
    } catch (e) {
      setNoteError(e instanceof Error ? e.message : String(e));
    } finally {
      setNotePosting(false);
    }
  };
  // Dialog a11y (Escape, focus trap, focus return, scroll lock) — overlay
  // only; the inline embed render is not a dialog.
  const dialogRef = useDialogA11y(onClose, !inline);
  // Optional preselected amount (embed ?amount=). Clamped 1..1000; null
  // keeps the existing default. Never touches amounts sent on-chain beyond
  // what the visitor explicitly confirms.
  const presetAmount =
    initialAmount != null && Number.isFinite(initialAmount)
      ? Math.min(1000, Math.max(1, Math.round(initialAmount)))
      : null;
  const [usd, setUsd] = useState(presetAmount ?? 5);
  // Visitor-chosen tip currency, shared with the blockpage tip panel.
  const [currency, setCurrency] = useState<TipCurrency>(() => readTipCurrency());
  const [hbarAmount, setHbarAmount] = useState(presetAmount ?? 5);
  const isHbar = currency === "hbar";
  useEffect(() => {
    try {
      window.localStorage.setItem(TIP_CURRENCY_KEY, currency);
    } catch {
      // Private mode etc. — the toggle still works for this visit.
    }
  }, [currency]);
  // Let the floating Buddy button hide while a tip panel is open.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(TIP_PANEL_EVENT, { detail: true }));
    return () => {
      window.dispatchEvent(new CustomEvent(TIP_PANEL_EVENT, { detail: false }));
    };
  }, []);
  // Dwell-time telemetry: open a server-timestamped flow (T1) on mount.
  // Fire-and-forget — telemetry never blocks the tip flow.
  useEffect(() => {
    void dwellFlowOpen(surface);
    return () => {
      dwellReset();
    };
  }, [surface]);
  const [price, setPrice] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [txId, setTxId] = useState<string | null>(null);
  const [submittedTxId, setSubmittedTxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One-tap fix for a stale WalletConnect session — same pattern as the
  // blockpage tip modal: only shown when the error means the pairing died.
  const staleConnection = isStaleConnectionError(error);
  const repairConnection = async () => {
    // Capture the adapter BEFORE signOut() clears the session.
    const stored = WALLET_ADAPTERS.find((a) => a.id === (session?.adapterId ?? "hashpack"));
    const adapterId = stored ? stored.id : "hashpack";
    setRepairing(true);
    setError(null);
    try {
      await repairStaleConnection({ signOut, connect, adapterId });
      // Success: error stays cleared; the user taps Tip again deliberately.
    } catch (e) {
      setError(`Couldn't reconnect — ${friendlyWalletError(e)}`);
    } finally {
      setRepairing(false);
    }
  };
  // Set once the wallet approves: the hook polls the mirror node until the
  // transaction reaches consensus, so the UI reacts to the real outcome.
  const [confirmTxId, setConfirmTxId] = useState<string | null>(null);
  // EVM-wallet tip path (additive — the Hedera path above is untouched).
  // When set, the modal polls /api/evm/verify-tip until the mirror node
  // proves the TipSent event, then promotes the tip to the confirmed
  // receipt exactly like the Hedera path.
  const [evmAvailable, setEvmAvailable] = useState(false);
  const [evmBusy, setEvmBusy] = useState(false);
  const [evmPending, setEvmPending] = useState<{
    from: string;
    toOwner: string;
    grossTinybar: string;
    sinceTimestamp: string;
  } | null>(null);
  useEffect(() => {
    setEvmAvailable(getEvmProvider() !== null);
  }, []);
  // Finality clock: wallet approval → consensus, shown on the receipt.
  const [approvedAt, setApprovedAt] = useState<number | null>(null);
  const [finalizedAt, setFinalizedAt] = useState<Date | null>(null);
  // The receipt shows the network-assigned consensus timestamp, not the
  // device clock — first-principles fair timing. The same timestamp feeds
  // dwell telemetry as T3 (settlement), server-validated on receipt.
  const confirmOpts = useMemo(
    () => ({
      onConsensus: (ts: string | null) => {
        const at = consensusTimestampToDate(ts ?? "");
        setFinalizedAt(at ?? new Date());
        dwellSettled(at ? at.getTime() : null);
      },
    }),
    [],
  );
  const confirmStatus = useConfirmedTransaction(confirmTxId, confirmOpts);
  const [receiptLines, setReceiptLines] = useState<TxReceiptLine[]>([]);
  // Creator's 98% cut for the success toast — snapshotted with receiptLines.
  const [receiptCreatorHbar, setReceiptCreatorHbar] = useState<string | null>(null);
  // Gross tipped amount in HBAR, for the tip-note metadata (the receipt
  // lines carry the split; the note carries what was sent). Null until
  // the tip confirms — the note step only renders on a settled tip.
  const noteAmountHbar =
    txId !== null
      ? isHbar
        ? String(hbarAmount)
        : price
          ? (usd / price).toFixed(4)
          : null
      : null;
  const chain = getActiveChain();

  // Human-readable tip preview (display only): the money moment BEFORE the
  // wallet prompt. Amounts use the same integer-tinybar 98/2 math as the
  // receipt; the fee is the measured mainnet contract-call fee (lib/fees).
  const previewHbar = isHbar ? hbarAmount : price ? usd / price : null;
  // Creator share = gross − treasury fee (the contract's exact math: the
  // fee floors to whole tinybars, the creator takes the remainder, so the
  // two always sum to the gross. Never floor both sides independently —
  // that drops up to 1 tinybar of dust on amounts < 100 tinybars).
  const previewTiny = previewHbar != null ? BigInt(Math.round(previewHbar * 1e8)) : null;
  const previewCreatorHbar =
    previewTiny != null ? Number(previewTiny - (previewTiny * 2n) / 100n) / 1e8 : null;

  const [priceFailed, setPriceFailed] = useState(false);
  useEffect(() => {
    getHbarUsdPrice()
      .then((p) => {
        setPrice(p);
        setPriceFailed(p === null);
      })
      .catch(() => {
        setPrice(null);
        setPriceFailed(true);
      });
  }, []);

  // Mirror-node verdict landed — move to the matching end state.
  useEffect(() => {
    if (!confirmTxId) return;
    if (confirmStatus === "confirmed") {
      // onConsensus already set the network timestamp; keep it — only fall
      // back to the device clock if it somehow didn't fire.
      setFinalizedAt((prev) => prev ?? new Date());
      setTxId(confirmTxId);
      recordConversionEvent("tip_confirmed", "post");
      confirmPulse();
      pushToast({
        kind: "success",
        title: "Tip confirmed",
        sub:
          receiptCreatorHbar != null
            ? `@${author} received ${receiptCreatorHbar} HBAR`
            : `Your tip to @${author} is on-chain.`,
        txId: confirmTxId,
        explorerBase: chain.blockExplorer,
      });
    } else if (confirmStatus === "failed") {
      setError("The transaction failed on-chain. No tip was sent.");
      recordConversionEvent("tip_failed", "post");
      pushToast({
        kind: "error",
        title: "Tip failed on-chain",
        sub: "No tip was sent.",
      });
    } else if (confirmStatus === "expired") {
      // The mirror has indexed past this transaction's validity window
      // without seeing it: it can never land, no tip was sent, and retrying
      // with a fresh transaction is safe.
      setError(
        "The transaction never reached the Hedera network — no tip was sent and it's safe to retry.",
      );
      recordConversionEvent("tip_failed", "post");
      pushToast({
        kind: "error",
        title: "Tip never reached Hedera",
        sub: "No tip was sent — it's safe to retry.",
      });
    } else if (confirmStatus === "timeout") {
      // Submitted but not yet visible (mirror lag). Money may have moved —
      // never claim failure; show the honest "submitted" state.
      setSubmittedTxId(confirmTxId);
      pushToast({
        kind: "info",
        title: "Tip submitted",
        sub: "Still confirming — check HashScan in a minute to see it land.",
        txId: confirmTxId,
        explorerBase: chain.blockExplorer,
      });
    }
  }, [confirmStatus, confirmTxId]);

  const tip = async () => {
    setError(null);
    tap();
    if (!account) {
      setError("Connect a wallet to tip.");
      return;
    }
    // USD mode needs the price feed to convert; HBAR mode is exact.
    const p = price;
    if (!isHbar && p == null) {
      setError(
        priceFailed
          ? "HBAR price is unavailable right now — switch to HBAR mode to tip the exact amount."
          : "HBAR price is still loading — try again in a moment.",
      );
      return;
    }
    // Guardrail: never prompt a wallet signature for a doomed tip. The
    // contract reverts for unregistered pages — pre-check the registry
    // first so the user never signs a transaction that cannot succeed.
    setBusy(true);
    recordConversionEvent("tip_attempt", "post");
    try {
      const registered = await resolvePage(author, getActiveChain());
      if (!registered) {
        setError(`@${author} isn't registered on-chain — the tip would fail.`);
        return;
      }
      const sender = await getTxSender();
      // Self-tip block: the page owner tipping their own page just moves
      // money to themselves (minus the treasury cut) and pollutes the
      // wash verdict. The contract allows it; the dapp refuses it here,
      // before any wallet prompt. Alias-aware: an ECDSA owner's Registry
      // address is the alias, not the long-zero form. If the mirror
      // lookup fails, the check falls back to the long-zero form
      // (ED25519 owners still match); an unresolvable sender is allowed
      // through rather than blocking legitimate tips during a mirror
      // outage — verify_tip still flags a self-tip in the receipt.
      const senderAlias = await fetchAccountEvmAddress(sender.account).catch(() => null);
      if (isSameOnchainOwner(registered.owner, sender.account, senderAlias)) {
        setError(
          "That's your own page — tipping yourself just sends money to your own wallet. Tip another creator instead.",
        );
        return;
      }
      // Snapshot the breakdown for the success receipt — these amounts are
      // baked into the transaction, so they hold for every outcome path.
      const hbarAmt = isHbar ? hbarAmount : usd / (p as number);
      // Integer tinybar math mirrors the contract's 98/2 split exactly —
      // never float multiplication for money display. The fee floors to
      // whole tinybars; the creator takes the remainder, so the two shares
      // always sum to the gross (flooring both sides independently drops
      // up to 1 tinybar of dust on amounts < 100 tinybars).
      const receiptTiny = BigInt(Math.round(hbarAmt * 1e8));
      const receiptTreasury = Number((receiptTiny * 2n) / 100n) / 1e8;
      const receiptCreator = Number(receiptTiny - (receiptTiny * 2n) / 100n) / 1e8;
      setReceiptCreatorHbar(receiptCreator.toFixed(4));
      setReceiptLines(
        isHbar
          ? [
              { label: "You sent", value: `${hbarAmount} HBAR` },
              { label: `@${author} gets (98%)`, value: `${receiptCreator.toFixed(4)} HBAR` },
              { label: "Treasury gets (2%)", value: `${receiptTreasury.toFixed(4)} HBAR` },
            ]
          : [
              { label: "You sent", value: `$${usd} (≈ ${hbarAmt.toFixed(4)} HBAR)` },
              { label: `@${author} gets (98%)`, value: `≈ ${receiptCreator.toFixed(4)} HBAR` },
              { label: "Treasury gets (2%)", value: `≈ ${receiptTreasury.toFixed(4)} HBAR` },
            ],
      );
      const id = await tipPage(author, isHbar ? hbarToWei(hbarAmount) : usdToWei(usd, p as number), sender);
      // Approved — start the finality clock and confirm the real on-chain
      // outcome reactively. The dwell T2 (signature submitted) is stamped
      // server-side on receipt of the sign event below.
      dwellSignSubmit();
      setApprovedAt(Date.now());
      setConfirmTxId(id);
      pushToast({
        kind: "pending",
        title: "Tip submitted",
        sub: `Confirming on Hedera (${TIP_FINALITY_LABEL})…`,
        txId: id,
        explorerBase: chain.blockExplorer,
      });
    } catch (e) {
      if (e instanceof WalletTimeoutError) {
        // Wallet went silent after approval — don't guess; confirm on-chain.
        // The signature was submitted (we have a tx id), so T2 still counts.
        dwellSignSubmit();
        setApprovedAt(Date.now());
        setConfirmTxId(e.txId);
        pushToast({
          kind: "pending",
          title: "Tip submitted",
          sub: `Confirming on Hedera (${TIP_FINALITY_LABEL})…`,
          txId: e.txId,
          explorerBase: chain.blockExplorer,
        });
      } else {
        // Wallet-side failure (rejection, wallet-library error): record the
        // outcome so the funnel never shows a bare attempt, report the
        // reason, and map known wallet-library TypeErrors to actionable copy.
        reportError(e, "post-tip", { action: "tip-submit", walletState: account ? "connected" : "disconnected" });
        setError(`Tip failed: ${friendlyWalletError(e)}`);
        recordConversionEvent("tip_failed", "post");
      }
    } finally {
      setBusy(false);
    }
  };

  // EVM-wallet tip: same amount math and registry guard as the Hedera
  // path, but the transaction goes through the visitor's own EVM wallet
  // (MetaMask-style) on Hedera mainnet via the JSON-RPC relay. The
  // returned hash is UNCONFIRMED — the polling effect below promotes it
  // to the receipt only when the mirror node proves the TipSent event.
  const evmTip = async () => {
    setError(null);
    tap();
    const p = price;
    if (!isHbar && p == null) {
      setError(
        priceFailed
          ? "HBAR price is unavailable right now — switch to HBAR mode to tip the exact amount."
          : "HBAR price is still loading — try again in a moment.",
      );
      return;
    }
    const provider = getEvmProvider();
    if (!provider) {
      setError("No EVM wallet found in this browser — install MetaMask or another EVM wallet to tip this way.");
      return;
    }
    const tipsAddress = getTipsAddress();
    if (!tipsAddress) {
      setError("Tips contract address is not configured.");
      return;
    }
    setEvmBusy(true);
    recordConversionEvent("tip_attempt", "post");
    try {
      const resolved = await resolvePage(author, getActiveChain());
      if (!resolved) {
        setError(`@${author} isn't registered on-chain — the tip would fail.`);
        return;
      }
      const hbarAmt = isHbar ? hbarAmount : usd / (p as number);
      const receiptTiny = BigInt(Math.round(hbarAmt * 1e8));
      const { txHash, from } = await submitEvmTip(provider, {
        tipsAddress,
        username: author,
        valueWei: tinybarToWei(receiptTiny),
      });
      const sinceTimestamp = `${Math.floor(Date.now() / 1000) - 300}.000000000`;
      setEvmPending({
        from,
        toOwner: resolved.owner,
        grossTinybar: receiptTiny.toString(),
        sinceTimestamp,
      });
      setApprovedAt(Date.now());
      setSubmittedTxId(txHash);
      pushToast({
        kind: "pending",
        title: "Tip submitted",
        sub: "Confirming on Hedera — checking for the on-chain tip…",
        txId: txHash,
        explorerBase: chain.blockExplorer,
      });
    } catch (e) {
      if (isUserRejection(e)) {
        setError("Tip cancelled in your wallet.");
      } else {
        reportError(e, "post-tip", { action: "evm-tip-submit", walletState: "connected" });
        setError(`Tip failed: ${friendlyWalletError(e)}`);
      }
      recordConversionEvent("tip_failed", "post");
    } finally {
      setEvmBusy(false);
    }
  };

  // Poll the server TipSent proof for a submitted EVM tip. On proof, the
  // tip graduates to the same confirmed receipt as the Hedera path; on
  // timeout (~2 minutes) the submitted panel (with HashScan link) stays
  // put and polling stops — the tip is neither confirmed nor failed.
  useEffect(() => {
    if (!evmPending || !submittedTxId || txId) return;
    let stopped = false;
    let attempts = 0;
    const check = async () => {
      attempts += 1;
      try {
        const res = await fetch("/api/evm/verify-tip", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(evmPending),
        });
        const json = (await res.json()) as {
          verified?: boolean;
          matched?: { grossTinybar?: string; feeTinybar?: string };
        };
        if (!json.verified || !json.matched) return;
        if (stopped) return;
        const gross = BigInt(json.matched.grossTinybar ?? "0");
        const fee = BigInt(json.matched.feeTinybar ?? "0");
        const creatorHbar = Number(gross - fee) / 1e8;
        const treasuryHbar = Number(fee) / 1e8;
        setReceiptCreatorHbar(creatorHbar.toFixed(4));
        setReceiptLines([
          { label: "You sent", value: `${(Number(gross) / 1e8).toFixed(4)} HBAR` },
          { label: `@${author} gets (98%)`, value: `${creatorHbar.toFixed(4)} HBAR` },
          { label: "Treasury gets (2%)", value: `${treasuryHbar.toFixed(4)} HBAR` },
        ]);
        setFinalizedAt(new Date());
        setTxId(submittedTxId);
        setEvmPending(null);
      } catch {
        // Transient fetch failure — keep polling until the attempt budget ends.
      }
      if (attempts >= 24) {
        setEvmPending(null);
      }
    };
    void check();
    const id = setInterval(() => {
      void check();
    }, 5000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [evmPending, submittedTxId, txId, author]);

  const reset = () => {
    setTxId(null);
    setSubmittedTxId(null);
    setConfirmTxId(null);
    setApprovedAt(null);
    setFinalizedAt(null);
    setReceiptLines([]);
    setReceiptCreatorHbar(null);
    setError(null);
    setEvmPending(null);
    setEvmBusy(false);
    setNoteBody("");
    setNotePosted(false);
    setNoteError(null);
    // Fresh dwell flow for the next attempt (T1 re-stamped on open).
    dwellReset();
    void dwellFlowOpen(surface);
  };

  // One panel, two shells: the overlay dialog for in-app (town hall) use,
  // the bare panel for the embeddable widget. The tip flow is identical.
  const panel = (
      <div className={`th-modal${inline ? " th-modal-inline" : ""}`}>
        <div className="th-modal-head">
          <h3>
            <IconTip size={18} /> Tip @{author}
          </h3>
          {!inline && (
            <button type="button" className="th-icon-btn" onClick={onClose} aria-label="Close">
              <IconClose size={16} />
            </button>
          )}
        </div>
        {txId ? (
          <>
            <TipCelebration
              usd={isHbar ? `${hbarAmount} HBAR` : `$${usd.toFixed(2)}`}
              hbar={isHbar ? null : price ? (usd / price).toFixed(4) : null}
              username={author}
            />
            <TxReceipt
              title="Tip confirmed"
              approvedAt={approvedAt}
              finalizedAt={finalizedAt}
              txId={txId}
              explorerBase={chain.blockExplorer}
              lines={receiptLines}
              nextStep={`It's live on @${author}'s page — they'll see your tip right away.`}
              onAgain={reset}
              onDone={onClose}
            />
            {noteAmountHbar !== null && (
              <div style={{ marginTop: 16 }}>
                {notePosted ? (
                  <p className="th-note" role="status">
                    ✓ Note posted on{" "}
                    <a
                      className="th-identity-link"
                      href={`/${author}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      @{author}&apos;s page
                    </a>{" "}
                    — it shows in their intros thread with the receipt.
                  </p>
                ) : (
                  <>
                    <h4 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 700 }}>
                      Add a note to this tip
                    </h4>
                    <p className="th-muted" style={{ margin: "0 0 8px" }}>
                      Optional — a guestbook note on @{author}&apos;s page
                      (off-chain), linked to this tip&apos;s receipt. No
                      second signature, no gas.
                    </p>
                    <input
                      className="vs-input"
                      value={noteName}
                      onChange={(e) => setNoteName(e.target.value)}
                      placeholder="Your name"
                      maxLength={24}
                      aria-label="Your name for the note"
                      style={{ marginBottom: 8 }}
                    />
                    <textarea
                      className="vs-input"
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                      placeholder="Say something nice…"
                      rows={2}
                      maxLength={500}
                      aria-label="Note on your tip"
                      style={{ marginBottom: 8 }}
                    />
                    <button
                      type="button"
                      className="vs-btn vs-btn-ghost th-btn-block"
                      onClick={postTipNote}
                      disabled={notePosting || !noteBody.trim()}
                    >
                      {notePosting ? "Posting note…" : "Post note with this tip"}
                    </button>
                    {noteError && (
                      <p className="th-error" role="alert">
                        Couldn&apos;t post your note: {noteError}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        ) : submittedTxId ? (
          <div className="th-tip-done">
            <IconCheck size={28} />
            <p>
              Tip of {isHbar ? `${hbarAmount} HBAR` : `$${usd}`} submitted to @{author}. It&apos;s still being confirmed on-chain —
              check HashScan in a minute to see it land.
            </p>
            <p className="vs-mono th-tx">{submittedTxId}</p>
            <a
              className="th-identity-link"
              href={`${chain.blockExplorer}/transaction/${submittedTxId}`}
              target="_blank"
              rel="noreferrer"
            >
              View on HashScan
            </a>
            <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
              <button type="button" className="vs-btn vs-btn-ghost th-btn-sm" onClick={reset}>
                Tip again
              </button>
              <button type="button" className="vs-btn vs-btn-ghost th-btn-sm" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="th-cur-toggle" role="group" aria-label="Tip currency">
              {(["usd", "hbar"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`th-cur${currency === c ? " is-active" : ""}`}
                  aria-pressed={currency === c}
                  onClick={() => setCurrency(c)}
                >
                  {c === "usd" ? "USD" : "HBAR"}
                </button>
              ))}
            </div>
            <div className="th-chip-row" role="group" aria-label="Tip amount">
              {(isHbar ? TIP_PRESETS_HBAR : TIP_PRESETS).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`th-chip${(isHbar ? hbarAmount : usd) === p ? " is-active" : ""}`}
                  onClick={() => (isHbar ? setHbarAmount(p) : setUsd(p))}
                >
                  {isHbar ? `${p} ℏ` : `$${p}`}
                </button>
              ))}
            </div>
            <p className="th-muted">
              {isHbar
                ? `${hbarAmount} HBAR`
                : price
                  ? `≈ ${(usd / price).toFixed(4)} HBAR`
                  : priceFailed
                    ? "Price unavailable — HBAR mode works"
                    : "Loading HBAR price…"}
            </p>
            {/* Human-readable money moment (display only): what happens when
                they tap Tip — amount, honest network fee, speed, and the
                98% the creator receives. Shown BEFORE the wallet prompt. */}
            {previewHbar != null && previewCreatorHbar != null && (
              <div className="th-tip-preview" aria-label="Tip preview">
                <div className="th-tip-preview-row">
                  <span>Tip</span>
                  <span>
                    {isHbar
                      ? `${hbarAmount} HBAR → @${author}`
                      : `$${usd} (≈ ${previewHbar.toFixed(4)} HBAR) → @${author}`}
                  </span>
                </div>
                <div className="th-tip-preview-row">
                  <span>Network fee</span>
                  <span>
                    ≈ {TIP_NETWORK_FEE_HBAR} HBAR ({TIP_NETWORK_FEE_USD_APPROX})
                  </span>
                </div>
                <div className="th-tip-preview-row">
                  <span>Confirms in</span>
                  <span>{TIP_FINALITY_LABEL} on Hedera</span>
                </div>
                <div className="th-tip-preview-row is-highlight">
                  <span>@{author} gets 98%</span>
                  <span>{previewCreatorHbar.toFixed(4)} HBAR</span>
                </div>
                <p className="th-tip-preview-note">
                  The 98/2 split is enforced by the Tips smart contract —
                  nobody holds your money in between.
                </p>
              </div>
            )}
            <button
              type="button"
              className="vs-btn vs-btn-primary th-btn-block"
              onClick={tip}
              disabled={busy || confirmStatus === "confirming"}
            >
              <IconTip size={18} />{" "}
              {confirmStatus === "confirming"
                ? "Confirming on Hedera…"
                : busy
                  ? "Tipping…"
                  : isHbar
                    ? `Tip ${hbarAmount} HBAR`
                    : `Tip $${usd}`}
            </button>
            {evmAvailable && (
              <button
                type="button"
                className="vs-btn vs-btn-ghost th-btn-block"
                onClick={evmTip}
                disabled={busy || evmBusy || confirmStatus === "confirming"}
                style={{ marginTop: 8 }}
              >
                <IconTip size={18} />{" "}
                {evmBusy ? "Waiting on your EVM wallet…" : "Tip with EVM wallet (MetaMask)"}
              </button>
            )}
            {evmBusy && (
              <TxConfirming
                title="Waiting on your EVM wallet…"
                sub="Approve the transaction in your wallet, then Voicescape checks the mirror node for the on-chain tip."
              />
            )}
            {busy && !confirmTxId && (
              <TxConfirming
                title="Waiting on your wallet…"
                sub="Waiting for your wallet to return the transaction. Keep this page open. If you already approved, Voicescape will keep checking for the result."
              />
            )}
            {confirmStatus === "confirming" && (
              <div style={{ marginTop: 4 }}>
                <TxConfirming
                  sub="Approved in your wallet — waiting for Hedera to reach consensus (usually a few seconds)."
                  txId={confirmTxId}
                  explorerBase={chain.blockExplorer}
                />
              </div>
            )}
            {error && (
              <p className="th-error">
                {error}{" "}
                {staleConnection && (
                  <>
                    <button
                      type="button"
                      onClick={repairConnection}
                      disabled={repairing}
                      style={{ marginLeft: 8 }}
                    >
                      {repairing ? "Repairing…" : "🔧 Repair connection"}
                    </button>{" "}
                  </>
                )}
                <a
                  href="https://discord.gg/2KGzPduUN5"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Need help? Get support on Discord →
                </a>
              </p>
            )}
          </>
        )}
      </div>
  );
  if (inline) return panel;
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="th-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Tip ${author}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {panel}
    </div>
  );
}

