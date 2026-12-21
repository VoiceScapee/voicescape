"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ReviewNote, SellerLine, formatUsd } from "@/components/townhall/ListingCard";
import { friendlyWalletError, getHederaPairing, isStaleConnectionError, repairStaleConnection, useWallet, WALLET_ADAPTERS } from "@/lib/wallet";
import { useSession } from "@/lib/session";
import { useWriteGate } from "@/components/townhall/useTownhall";
import { useHcsSubmit } from "@/components/townhall/useHcsSubmit";
import { buyListing, resolvePage } from "@/lib/contracts";
import { verifyPurchaseOnChain } from "@/lib/verify-tx";
import { consensusTimestampToDate } from "@/lib/tx-confirm";
import { TxConfirming, TxReceipt, type TxReceiptLine } from "@/components/TxConfirm";
import PurchaseCelebration from "@/components/PurchaseCelebration";
import { recordConversionEvent } from "@/lib/metrics";
import { reportError } from "@/lib/report-error";
import { getActiveChain } from "@/lib/chains";
import { checkPayoutBelongsToOwner, isBuyBlocked, mirrorBaseFor } from "@/lib/marketplace-verify";
import { longZeroToAccountId } from "@/lib/session-message";
import { getHbarUsdPrice } from "@/lib/x402";
import { createWalletHederaSigner } from "@/lib/x402";
import { isX402SettlementProven, payX402, probeX402 } from "@/lib/x402-core";
import { WalletTimeoutError } from "@/lib/wallet-timeout";
import { usdToWei } from "@/lib/tokens";
import TaxNotice from "@/components/TaxNotice";
import { SplitBar } from "@/components/SplitBar";
import {
  accountToEvmAddress,
  getJson,
  parseSeller,
  postJson,
  recordPurchase,
  timeAgo,
  usdToHbarDisplay,
  type Listing,
} from "@/lib/townhall";
import { agentHoursLabel, costToExitLabel, fingerprintLabel, reviewWindowLabel, revisionRoundsLabel, silentBuyerLabel } from "@/lib/seller-terms";
import { funnelLabel, fundedLabel, unknownListingSignals } from "@/lib/listing-signals";

type BuyPhase =
  | { kind: "idle" }
  | { kind: "buying" }
  | { kind: "confirming"; tx: string }
  | { kind: "done"; tx: string }
  | { kind: "submitted"; tx: string }
  // tx/paidButFailed: the payment settled but the service failed — the
  // buyer must see the settle tx and a do-not-pay-again warning, never a
  // bare "failed — try again" that invites a duplicate payment.
  | { kind: "error"; message: string; title?: string; tx?: string; paidButFailed?: boolean };

/** Normalize "0.0.x", long-zero 0x…, or alias 0x… to a canonical "0.0.x" id when
 *  derivable locally. Alias-form addresses need the mirror node and return
 *  null here — callers must treat null as "unknown", never as a match. */
function canonicalAccountId(addr: string): string | null {
  const t = addr.trim();
  if (/^\d+\.\d+\.\d+$/.test(t)) return t;
  return longZeroToAccountId(t);
}

/** Normalize a listing payout address to a 0x EVM address for the contract call. */
function sellerToEvm(addr: string): string {
  if (/^0x[0-9a-fA-F]{40}$/.test(addr)) return addr;
  return accountToEvmAddress(addr);
}

/**
 * Listing id → earned-badge meta for listings that award a badge.
 * Display-only: the server badge catalog (ALL_BADGES in
 * lib/server/townhall/badges.ts) remains the source of truth for awarding.
 * Add future badge listings here so their purchase moment celebrates the
 * badge across the whole dapp.
 */
const BADGE_LISTING_META: Record<string, { icon: string; name: string }> = {
  "bacon-badge": { icon: "🦕", name: "Bacon Badge" },
};

export default function ListingDetailClient({ id }: { id: string }) {
  const { account, connect, getTxSender } = useWallet();
  const { username: me, canWrite } = useWriteGate();
  const hcs = useHcsSubmit();
  const { session, signOut } = useSession();
  const [repairing, setRepairing] = useState(false);
  // One-tap fix for a stale WalletConnect session — same pattern as the tip
  // modals. Deliberately does NOT re-send the purchase.
  const repairConnection = async () => {
    // Capture the adapter BEFORE signOut() clears the session.
    const stored = WALLET_ADAPTERS.find((a) => a.id === (session?.adapterId ?? "hashpack"));
    const adapterId = stored ? stored.id : "hashpack";
    setRepairing(true);
    try {
      await repairStaleConnection({ signOut, connect, adapterId });
      setBuy({ kind: "idle" });
    } catch (e) {
      setBuy({ kind: "error", message: `Couldn't reconnect — ${friendlyWalletError(e)}` });
    } finally {
      setRepairing(false);
    }
  };
  let viewerAddress: string | undefined;
  try {
    viewerAddress = useSession().session?.address ?? undefined;
  } catch {
    viewerAddress = undefined;
  }
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hbarPrice, setHbarPrice] = useState<number | null>(null);
  const [priceFailed, setPriceFailed] = useState(false);
  const [buy, setBuy] = useState<BuyPhase>({ kind: "idle" });
  /**
   * Payment method picker (dual-payment, Dec 10 2026): the contract path
   * stays the default; x402 is a separate selectable method (Brandon's
   * Dec 8 rule — each pay method its own selectable method, never fused).
   * Contract: 98/2 atomic in one transaction. x402: seller 100% now,
   * 2% forwards after (checkable at verify-forward).
   */
  const [payMethod, setPayMethod] = useState<"contract" | "x402">("contract");
  /** x402 settlement extras for the success receipt: receipt-mint + forward-check links. */
  const [x402Receipt, setX402Receipt] = useState<{ mintUrl: string; verifyForward: string } | null>(null);
  /** Success-receipt snapshots, captured at wallet approval like the tip flow. */
  const [buyApprovedAt, setBuyApprovedAt] = useState<number | null>(null);
  const [buyFinalizedAt, setBuyFinalizedAt] = useState<Date | null>(null);
  const [buyReceiptLines, setBuyReceiptLines] = useState<TxReceiptLine[]>([]);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  /**
   * On-chain seller verification: does the listing's payout address match the
   * registered owner of the seller's page? Guards against a compromised
   * server (or MITM) swapping the payout address before the wallet prompt.
   */
  const [sellerCheck, setSellerCheck] = useState<
    "idle" | "checking" | "match" | "mismatch" | "unknown"
  >("idle");

  /** Seller-only: mark sold / cancelled. The server verifies the signed session owns the seller page. */
  const changeStatus = async (status: "sold" | "cancelled") => {
    if (!listing || !me || !canWrite) return;
    setStatusBusy(true);
    setStatusError(null);
    try {
      // Submit the status-update message via the user's wallet (same id,
      // latest-per-id wins), then notify the server (it verifies the HCS
      // tx via mirror node).
      const hcsTxId = await hcs.submit("market", {
        v: 1,
        kind: "listing",
        ts: new Date().toISOString(),
        author: me,
        id: listing.id,
        seller: listing.seller,
        sellerUsername: listing.sellerUsername ?? me,
        title: listing.title,
        description: listing.description,
        priceUsdCents: listing.priceUsdCents,
        goodsType: listing.goodsType,
        ipfsHash: listing.ipfsHash ?? null,
        status,
        deliverable: listing.deliverable ?? null,
        acceptanceExample: listing.acceptanceExample ?? null,
        reviewWindowHours: listing.reviewWindowHours ?? null,
        silentBuyerOutcome: listing.silentBuyerOutcome ?? null,
        revisionRounds: listing.revisionRounds ?? null,
        refusalTerms: listing.refusalTerms ?? null,
        deliverableFingerprint: listing.deliverableFingerprint ?? null,
        estimatedAgentHours: listing.estimatedAgentHours ?? null,
        agentHoursSource: listing.agentHoursSource ?? null,
        costToExit: listing.costToExit ?? null,
      });
      if (!hcsTxId) return; // User cancelled or error — phase shows the error
      await postJson(`/api/townhall/listings/${encodeURIComponent(listing.id)}/status`, {
        sellerUsername: me,
        status,
        hcsTxId,
      });
      load();
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      setStatusBusy(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // No single-listing endpoint in the contract — find it in the list.
      const data = await getJson<{ listings?: Listing[] }>("/api/townhall/listings");
      const found = (Array.isArray(data.listings) ? data.listings : []).find((l) => l.id === id);
      if (!found) throw new Error("Listing not found.");
      setListing(found);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    load();
    getHbarUsdPrice()
      .then((p) => {
        setHbarPrice(p);
        setPriceFailed(p === null);
      })
      .catch(() => {
        setHbarPrice(null);
        setPriceFailed(true);
      });
  }, [load]);

  // Fire-and-forget listing view for creator analytics (counts toward the
  // seller's stats; the server skips the seller's own views).
  useEffect(() => {
    if (!listing?.sellerUsername || !listing?.id) return;
    fetch("/api/analytics/view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: listing.sellerUsername,
        subject: `listing:${listing.id}`,
        label: listing.title,
        viewerAddress,
      }),
      keepalive: true,
    }).catch(() => {
      /* analytics must never break the page */
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing?.id]);

  // Cross-check the listing's payout address against the on-chain registry:
  // resolve the seller's username and compare its registered owner to the
  // address the buy button would pay. Runs once per listing load; a failure
  // to resolve leaves the check in "unknown" rather than blocking the page.
  // See lib/marketplace-verify.ts for why a raw string comparison is not
  // enough (long-zero vs ECDSA alias forms of the same account).
  useEffect(() => {
    let live = true;
    const sellerUsername = listing?.sellerUsername;
    const { address: rawSellerAddress } = parseSeller(listing ?? ({} as Listing));
    if (!sellerUsername || !rawSellerAddress) {
      setSellerCheck("unknown");
      return;
    }
    setSellerCheck("checking");
    const chain = getActiveChain();
    resolvePage(sellerUsername, chain)
      .then(async (resolved) => {
        if (!live) return;
        if (!resolved?.owner) {
          setSellerCheck("unknown");
          return;
        }
        const result = await checkPayoutBelongsToOwner(
          sellerToEvm(rawSellerAddress),
          resolved.owner,
          mirrorBaseFor(chain.key),
        );
        if (live) setSellerCheck(result);
      })
      .catch(() => {
        if (live) setSellerCheck("unknown");
      });
    return () => {
      live = false;
    };
  }, [listing?.sellerUsername, listing?.id]);

  const usd = listing ? listing.priceUsdCents / 100 : 0;
  const { address: sellerAddress } = parseSeller(listing ?? ({} as Listing));
  const sold = listing?.status === "sold" || listing?.status === "cancelled";

  const startBuy = async () => {
    setBuy({ kind: "buying" });
    setBuyApprovedAt(null);
    setBuyFinalizedAt(null);
    setBuyReceiptLines([]);
    recordConversionEvent("purchase_attempt");
    try {
      if (!account) throw new Error("Connect a wallet to buy.");
      if (!listing) throw new Error("Listing not loaded.");
      if (!sellerAddress) throw new Error("This listing has no seller payout address.");
      // Defense in depth: never build a transaction on a proven mismatch.
      // (The button is already disabled for this state; this guards any
      // other path that could reach startBuy.)
      if (sellerCheck === "mismatch") {
        throw new Error(
          "Blocked: this listing's payout address does not belong to the seller's registered page.",
        );
      }
      if (!hbarPrice)
        throw new Error(
          priceFailed
            ? "HBAR price is unavailable right now — the USD price can't be converted. Try again in a moment."
            : "HBAR price is still loading — try again in a moment.",
        );
      // Server-side buy pre-check BEFORE any transaction is built or signed:
      // re-verifies the seller against the registry and returns the
      // canonical (alias-form) owner address to pay. A negative verdict
      // means no transaction is built — zero gas burned on a doomed buy.
      // CRITICAL: pay v.sellerAddress, never the raw long-zero form from the
      // listing — a contract CALL with value to the long-zero form does not
      // reach the account (mainnet 2026-09-12: buyListing reverted
      // TipFailed), while the alias form works.
      const v = await postJson<{
        verified?: boolean;
        sellerAddress?: string;
        reason?: string;
      }>(`/api/townhall/listings/${encodeURIComponent(listing.id)}/buy-verify`, {});
      if (!v.verified || !v.sellerAddress) {
        throw new Error(v.reason ?? "Seller verification failed — cannot build a safe purchase.");
      }
      const wei = usdToWei(usd, hbarPrice);
      const sender = await getTxSender();
      // One atomic transaction: 98% to the seller, 2% to the treasury.
      // The contract never holds your funds — there is no escrow.
      // Snapshot the breakdown for the success receipt — these amounts are
      // baked into the transaction, so they hold for every outcome path.
      // (Same pattern as the tip flow.)
      const hbarAmt = hbarPrice ? usd / hbarPrice : null;
      // Integer tinybar math mirrors the contract's 98/2 split exactly —
      // never float multiplication for money display. The fee floors to
      // whole tinybars; the seller takes the remainder, so the two shares
      // always sum to the gross (flooring both sides independently drops
      // up to 1 tinybar of dust on amounts < 100 tinybars).
      const buyTiny = hbarAmt != null ? BigInt(Math.round(hbarAmt * 1e8)) : null;
      const buyTreasury = buyTiny != null ? Number((buyTiny * 2n) / 100n) / 1e8 : null;
      const buySeller = buyTiny != null ? Number(buyTiny - (buyTiny * 2n) / 100n) / 1e8 : null;
      setBuyReceiptLines(
        hbarAmt != null
          ? [
              { label: "You paid", value: `≈ ${hbarAmt.toFixed(4)} HBAR` },
              { label: "Seller gets (98%)", value: `≈ ${(buySeller ?? 0).toFixed(4)} HBAR` },
              { label: "Treasury gets (2%)", value: `≈ ${(buyTreasury ?? 0).toFixed(4)} HBAR` },
            ]
          : [],
      );
      const tx = await buyListing(v.sellerAddress, listing.id, wei, sender);
      // Approved — start the finality clock and confirm the real on-chain
      // outcome reactively.
      setBuyApprovedAt(Date.now());
      // Verify on-chain before claiming "complete" — the wallet receipt only
      // proves submission, not success. (Same pattern as the tip flow.)
      setBuy({ kind: "confirming", tx });
      const result = await verifyPurchaseOnChain(tx);
      if (result.status === "confirmed") {
        // Network-assigned consensus timestamp from the mirror node — not
        // the device clock — so the receipt shows true settlement time.
        setBuyFinalizedAt(consensusTimestampToDate(result.consensusTimestamp ?? "") ?? new Date());
        recordPurchase({
          listingId: listing.id,
          note: listing.title,
          tx,
          amountHbar: usdToHbarDisplay(usd, hbarPrice),
          seller: sellerAddress,
          status: "confirmed",
        });
        recordConversionEvent("purchase_confirmed");
        setBuy({ kind: "done", tx });
      } else if (result.status === "failed") {
        recordConversionEvent("purchase_failed");
        setBuy({ kind: "error", message: "The payment failed on-chain. No funds were transferred — check the explorer for details." });
      } else {
        // Submitted but not yet visible (mirror lag). Don't claim success
        // or failure — show an honest "sent, confirming" state.
        recordPurchase({
          listingId: listing.id,
          note: listing.title,
          tx,
          amountHbar: usdToHbarDisplay(usd, hbarPrice),
          seller: sellerAddress,
          status: "submitted",
        });
        setBuy({ kind: "submitted", tx });
      }
    } catch (e) {
      if (e instanceof WalletTimeoutError) {
        // Wallet went silent and the mirror can't yet prove the outcome —
        // the payment may have landed. Submitted/confirming with the tx id,
        // never "failed — try again" (that invites a duplicate payment).
        setBuyApprovedAt(Date.now());
        if (listing && sellerAddress) {
          recordPurchase({
            listingId: listing.id,
            note: listing.title,
            tx: e.txId,
            amountHbar: usdToHbarDisplay(usd, hbarPrice),
            seller: sellerAddress,
            status: "submitted",
          });
        }
        setBuy({ kind: "submitted", tx: e.txId });
        return;
      }
      // Report the reason (not just the count) and use plain-words copy —
      // this is a money path; raw wallet-library text erodes trust.
      reportError(e, "marketplace-buy", { action: "buy", walletState: account ? "connected" : "disconnected" });
      recordConversionEvent("purchase_failed");
      setBuy({ kind: "error", message: friendlyWalletError(e) });
    }
  };

  /**
   * x402 listing purchase (the second selectable method). Same browser
   * pay pattern as the service pay modal (probe → rail → signer →
   * payX402): the probe reads the 402 terms (exact amount in tinybars,
   * seller payTo, Blocky402 fee-payer), the wallet signs the settlement,
   * and the facilitator settles it. The route's 200 IS the confirmation
   * — the facilitator settled the payment; there is no Tips-contract
   * PurchaseCompleted log to verify (x402 emits none), so the contract
   * path's verifyPurchaseOnChain does not apply here. The receipt shows
   * the settlement tx + HashScan link, the forward-check link, and the
   * AER-1 receipt-mint link.
   */
  const startBuyX402 = async () => {
    setBuy({ kind: "buying" });
    setBuyApprovedAt(null);
    setBuyFinalizedAt(null);
    setBuyReceiptLines([]);
    setX402Receipt(null);
    recordConversionEvent("purchase_attempt");
    try {
      if (!account) throw new Error("Connect a wallet to buy.");
      if (!listing) throw new Error("Listing not loaded.");
      if (!sellerAddress) throw new Error("This listing has no seller payout address.");
      if (sellerCheck === "mismatch") {
        throw new Error(
          "Blocked: this listing's payout address does not belong to the seller's registered page.",
        );
      }
      if (!hbarPrice)
        throw new Error(
          priceFailed
            ? "HBAR price is unavailable right now — the USD price can't be converted. Try again in a moment."
            : "HBAR price is still loading — try again in a moment.",
        );
      const url = `/api/x402/listings/${encodeURIComponent(listing.id)}`;
      const probe = await probeX402(url);
      const rail = probe.rails[0];
      if (!rail) throw new Error("This listing has no x402 payment terms right now — try the contract payment instead.");
      const pairing = getHederaPairing();
      if (!pairing) throw new Error("Connect a Hedera wallet (HashPack / Blade / WalletConnect) to pay.");
      const network = "mainnet"; // mainnet only — no testnet
      const signer = createWalletHederaSigner(pairing.accountId, async (tx) => {
        const txBytes = tx.toBytes();
        let binary = "";
        txBytes.forEach((b) => { binary += String.fromCharCode(b); });
        const txB64 = btoa(binary);
        const result = await (pairing.hc.signTransaction as unknown as (params: object) => Promise<unknown>)({
          signerAccountId: `hedera:${network}:${pairing.accountId}`,
          transactionBody: txB64,
        });
        const { Transaction } = await import("@hiero-ledger/sdk");
        if (result instanceof Transaction) {
          return result;
        }
        throw new Error("Wallet did not return a signed transaction.");
      });
      const { response, settleTxId, settleReceipt } = await payX402(
        url,
        { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        rail,
        signer,
      );
      const text = await response.text();
      if (!response.ok) {
        if (settleTxId && isX402SettlementProven(settleReceipt, settleTxId)) {
          // Paid, but the service failed: surface the settle tx and stop
          // the buyer paying again for the same listing.
          recordPurchase({
            listingId: listing.id,
            note: listing.title,
            tx: settleTxId,
            amountHbar: usdToHbarDisplay(usd, hbarPrice),
            seller: sellerAddress,
            status: "confirmed",
          });
          setBuy({
            kind: "error",
            title: "Paid — but the service failed",
            message: `Your payment settled on-chain, but the service returned ${response.status}. Do not pay again — show the seller this transaction instead. ${text.slice(0, 200)}`,
            tx: settleTxId,
            paidButFailed: true,
          });
          return;
        }
        if (settleTxId) {
          setBuy({
            kind: "error",
            title: "Settlement unproven",
            message: `The service returned ${response.status} and settlement is unproven. Check this transaction on HashScan before paying again. ${text.slice(0, 200)}`,
            tx: settleTxId,
            paidButFailed: true,
          });
          return;
        }
        throw new Error(`Payment failed (${response.status}): ${text.slice(0, 300)}`);
      }
      let settled: {
        amountTinybars?: string;
        settlementTx?: string;
        verifyForward?: string;
        mintReceipt?: string;
      } = {};
      try {
        settled = JSON.parse(text) as typeof settled;
      } catch {
        // keep the settlement tx id from the facilitator as the receipt
      }
      const tx = settled.settlementTx ?? settleTxId;
      // A 200 alone doesn't prove settlement: proven means a successful
      // settle receipt with its tx id, or the route's own settlementTx
      // (the listing route only returns it after facilitator success).
      const proven = isX402SettlementProven(settleReceipt, settleTxId) || !!settled.settlementTx;
      if (!tx || !proven) {
        // Service responded, settlement unproven — never claim "settled"
        // or "done" with nothing verifiable behind it.
        if (tx) {
          recordPurchase({
            listingId: listing.id,
            note: listing.title,
            tx,
            amountHbar: usdToHbarDisplay(usd, hbarPrice),
            seller: sellerAddress,
            status: "submitted",
          });
          setBuy({ kind: "submitted", tx });
        } else {
          setBuy({
            kind: "error",
            title: "Settlement unproven",
            message:
              "The service responded, but no settlement proof came back — settlement is unproven. Check your wallet activity on HashScan before paying again.",
            paidButFailed: true,
          });
        }
        return;
      }
      const amountTiny = settled.amountTinybars ? BigInt(settled.amountTinybars) : null;
      const hbarAmt = amountTiny !== null ? Number(amountTiny) / 1e8 : null;
      const forwardTiny = amountTiny !== null ? (amountTiny * 2n) / 100n : null;
      setBuyApprovedAt(Date.now());
      setBuyFinalizedAt(new Date());
      setBuyReceiptLines(
        hbarAmt !== null
          ? [
              { label: "You paid", value: `≈ ${hbarAmt.toFixed(4)} HBAR` },
              { label: "Seller gets (100%)", value: `≈ ${hbarAmt.toFixed(4)} HBAR` },
              {
                label: "Treasury 2% forwards after",
                value: forwardTiny !== null ? `≈ ${(Number(forwardTiny) / 1e8).toFixed(4)} HBAR` : "—",
              },
            ]
          : [],
      );
      if (settled.verifyForward && settled.mintReceipt) {
        setX402Receipt({ verifyForward: settled.verifyForward, mintUrl: settled.mintReceipt });
      }
      recordPurchase({
        listingId: listing.id,
        note: listing.title,
        tx,
        amountHbar: hbarAmt !== null ? hbarAmt.toFixed(4) : usdToHbarDisplay(usd, hbarPrice),
        seller: sellerAddress,
        status: "confirmed",
      });
      recordConversionEvent("purchase_confirmed");
      setBuy({ kind: "done", tx });
    } catch (e) {
      reportError(e, "marketplace-buy-x402", { action: "buy-x402", walletState: account ? "connected" : "disconnected" });
      recordConversionEvent("purchase_failed");
      setBuy({ kind: "error", message: friendlyWalletError(e) });
    }
  };

  // Own-listing check as canonical account IDs: the wallet account ("0.0.x",
  // sometimes an alias 0x…) and the listing payout (long-zero 0x, alias 0x,
  // or 0.0.x) can all name the same account, so raw string comparison would
  // miss the cross-form case. Null (unresolvable alias) fails safe to false.
  const buyerAcct = account ? canonicalAccountId(account) : null;
  const sellerAcct = sellerAddress ? canonicalAccountId(sellerToEvm(sellerAddress)) : null;
  const isOwnListing = !!buyerAcct && !!sellerAcct && buyerAcct === sellerAcct;

  return (
    <>
      <div className="th-page-head">
        <p>
          <Link href="/marketplace" className="th-identity-link">← marketplace</Link>
        </p>
      </div>

      {loading && <p className="th-muted">Loading listing…</p>}
      {error && <p className="th-error">{error}</p>}

      {listing && (
        <div className="th-card">
          <div className="th-between">
            <span className={`th-badge is-${listing.goodsType}`}>
              {listing.goodsType === "digital" ? "⬇ digital" : "📦 physical"}
            </span>
            {sold && <span className="th-badge is-sold">{listing.status}</span>}
          </div>
          <h1 style={{ fontSize: "1.5rem", margin: "12px 0 4px" }}>{listing.title}</h1>
          <div className="th-price">{formatUsd(listing.priceUsdCents)}</div>
          <div className="th-price-sub">
            {priceFailed
              ? "HBAR price unavailable — HBAR conversion unknown"
              : `${usdToHbarDisplay(usd, hbarPrice)} · settled in HBAR`}
          </div>
          {/* Exact split, method-aware (Phase 4): contract = atomic
              98/2; x402 = seller 100% then 2% forwards. */}
          <SplitBar priceUsdCents={listing.priceUsdCents} method={payMethod} />
          <p style={{ whiteSpace: "pre-wrap", marginTop: 14, color: "var(--vs-text)" }}>
            {listing.description}
          </p>
          <div className="th-row" style={{ margin: "12px 0" }}>
            <span className="th-muted">Seller:</span> <SellerLine listing={listing} />
          </div>
          <div className="th-section" style={{ margin: "12px 0" }}>
            <p><strong>What you get:</strong> {listing.deliverable ?? "Not stated (older listing)"}</p>
            <p><strong>Example of a good result:</strong> {listing.acceptanceExample ?? "Not stated (older listing)"}</p>
            <p>{reviewWindowLabel(listing.reviewWindowHours)}</p>
            <p>{silentBuyerLabel(listing.silentBuyerOutcome)}</p>
            <p>{revisionRoundsLabel(listing.revisionRounds)}</p>
            <p><strong>What the seller will not do:</strong> {listing.refusalTerms ?? "Not stated (older listing)"}</p>
            <p>{fingerprintLabel(listing.deliverableFingerprint)}</p>
            <p>{agentHoursLabel(listing.estimatedAgentHours, listing.agentHoursSource)}</p>
            <p>{costToExitLabel(listing.costToExit)}</p>
            <p>{funnelLabel((listing.signals ?? unknownListingSignals()).funnel)}</p>
            <p>{fundedLabel((listing.signals ?? unknownListingSignals()).funded)}</p>
          </div>
          {listing.ts ? <p className="th-muted">Listed {timeAgo(listing.ts)}</p> : null}

          <div className="th-section" style={{ margin: "18px 0" }}>
            <ReviewNote listing={listing} />
          </div>

          {!sold && !isOwnListing && sellerAddress && (
            <div className="th-section" style={{ margin: "18px 0" }}>
              <p className="th-muted" style={{ marginBottom: 4 }}>
                Payout address: <span className="vs-mono">{sellerToEvm(sellerAddress).slice(0, 10)}…{sellerToEvm(sellerAddress).slice(-8)}</span>
              </p>
              {sellerCheck === "checking" && (
                <p className="th-muted" role="status">Verifying seller on-chain…</p>
              )}
              {sellerCheck === "match" && (
                <p className="th-note" style={{ color: "var(--vs-mint)" }}>
                  ✅ Verified — this address matches the seller&apos;s registered page.
                </p>
              )}
              {sellerCheck === "mismatch" && (
                <div className="th-dust is-error" role="alert" style={{ marginTop: 8 }}>
                  <div className="th-dust-title">⚠️ Seller mismatch</div>
                  <p>
                    This payout address does <strong>not</strong> match the address
                    registered to the seller&apos;s page. Do not buy until the seller
                    fixes it — your payment would go to an unverified address.
                  </p>
                </div>
              )}
            </div>
          )}
          {!sold && !isOwnListing && buy.kind === "idle" && (
            <div role="group" aria-label="Choose how to pay" style={{ margin: "18px 0 12px" }}>
              <p className="th-muted" style={{ marginBottom: 8 }}>How do you want to pay?</p>
              <div className="th-row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className={`vs-btn th-btn-sm ${payMethod === "contract" ? "vs-btn-primary" : "vs-btn-ghost"}`}
                  onClick={() => setPayMethod("contract")}
                  aria-pressed={payMethod === "contract"}
                >
                  Pay via contract — 98/2 atomic
                </button>
                <button
                  type="button"
                  className={`vs-btn th-btn-sm ${payMethod === "x402" ? "vs-btn-primary" : "vs-btn-ghost"}`}
                  onClick={() => setPayMethod("x402")}
                  aria-pressed={payMethod === "x402"}
                >
                  Pay via x402 — seller 100%
                </button>
              </div>
              <p className="th-muted" style={{ marginTop: 6 }}>
                {payMethod === "contract"
                  ? "One transaction: 98% to the seller, 2% to the treasury, settled atomically."
                  : "Seller receives 100% of the price now; the 2% platform share forwards after the sale (checkable on-chain)."}
              </p>
            </div>
          )}
          {!sold && !isOwnListing && buy.kind === "idle" && (
            <button
              type="button"
              className="vs-btn vs-btn-primary th-btn-block"
              onClick={payMethod === "x402" ? startBuyX402 : startBuy}
              disabled={isBuyBlocked(sellerCheck) || hbarPrice === null}
              title={
                priceFailed
                  ? "The HBAR price feed is unavailable — the HBAR amount can't be computed, so buying is disabled for now."
                  : hbarPrice === null
                    ? "Loading the HBAR price — the button unlocks when it arrives."
                    : sellerCheck === "mismatch"
                      ? "Blocked: the payout address does not belong to the seller's registered page."
                      : sellerCheck === "checking"
                        ? "Verifying the seller on-chain — the button unlocks when the check completes."
                        : undefined
              }
            >
              {hbarPrice === null && !priceFailed
                ? "Loading price…"
                : `Buy now — ${formatUsd(listing.priceUsdCents)}${payMethod === "x402" ? " (x402)" : ""}`}
            </button>
          )}
          {!sold && !isOwnListing && buy.kind === "idle" && <TaxNotice compact />}
          {isOwnListing && !sold && (
            <p className="th-note">This is your listing. Buyers pay you directly — 98% lands in your payout address the moment they buy.</p>
          )}
          {me && listing.sellerUsername && me.toLowerCase() === listing.sellerUsername.toLowerCase() && !sold && (
            <div className="th-section" style={{ margin: "18px 0" }}>
              <p className="th-muted" style={{ marginBottom: 8 }}>Seller actions</p>
              <div className="th-row">
                <button
                  type="button"
                  className="vs-btn vs-btn-primary th-btn-sm"
                  onClick={() => changeStatus("sold")}
                  disabled={statusBusy || !canWrite}
                >
                  {statusBusy ? "Updating…" : "Mark as sold"}
                </button>
                <button
                  type="button"
                  className="vs-btn vs-btn-ghost th-btn-sm"
                  onClick={() => changeStatus("cancelled")}
                  disabled={statusBusy || !canWrite}
                >
                  {statusBusy ? "Updating…" : "Cancel listing"}
                </button>
              </div>
              {!canWrite && (
                <p className="th-muted" style={{ marginTop: 8 }}>
                  Sign in with your wallet and set your blockpage username to manage this listing.
                </p>
              )}
              {statusError && <p className="th-error" style={{ marginTop: 8 }}>{statusError}</p>}
              {hcs.phase.kind === "error" && <p className="th-error" style={{ marginTop: 8 }}>Failed to submit: {hcs.phase.message}</p>}
            </div>
          )}

          {/* Buy stepper (Phase 4): submitted → confirming → settled,
              driven by the existing BuyPhase — display only. */}
          {buy.kind !== "idle" && buy.kind !== "error" && (
            <ol
              aria-label="Purchase progress"
              style={{ display: "flex", gap: 8, flexWrap: "wrap", listStyle: "none", margin: "16px 0 8px", padding: 0 }}
            >
              {(["Submitted", "Confirming on-chain", "Settled"] as const).map(
                (label, i) => {
                  const step =
                    buy.kind === "buying" ? 0 : buy.kind === "done" ? 2 : 1;
                  const active = i === step;
                  const doneStep = i < step;
                  return (
                    <li
                      key={label}
                      aria-current={active ? "step" : undefined}
                      style={{
                        minHeight: 44,
                        display: "inline-flex",
                        alignItems: "center",
                        padding: "10px 14px",
                        borderRadius: 999,
                        border: "1px solid var(--vs-border)",
                        background: active ? "var(--vs-accent-soft)" : "var(--vs-surface)",
                        color: active || doneStep ? "var(--vs-text)" : "var(--vs-muted)",
                        fontSize: 13,
                        fontWeight: active ? 700 : 500,
                      }}
                    >
                      {doneStep ? "✓ " : ""}{label}
                    </li>
                  );
                },
              )}
            </ol>
          )}

          {buy.kind === "buying" && (
            <p className="th-muted" role="status">Sending the payment — approve in your wallet…</p>
          )}

          {buy.kind === "confirming" && (
            <div style={{ marginTop: 8 }}>
              <TxConfirming
                title="Confirming payment…"
                sub="Payment approved in your wallet — verifying the 98/2 split on-chain before claiming success."
              />
            </div>
          )}

          {buy.kind === "submitted" && (
            <div className="th-dust" role="status">
              <div className="th-dust-title">Payment sent — confirming…</div>
              <p>
                Your payment (tx <span className="vs-mono">{buy.tx.slice(0, 24)}…</span>) was
                submitted and is being confirmed on-chain. Do not pay again — check{" "}
                <a
                  href={`${getActiveChain().blockExplorer}/transaction/${buy.tx}`}
                  target="_blank"
                  rel="noreferrer"
                  className="th-identity-link"
                >
                  this transaction on HashScan
                </a>{" "}
                in a minute to see it land.{" "}
                {listing.goodsType === "digital" && listing.ipfsHash
                  ? "Your file will be ready to download from My purchases once the payment confirms."
                  : "Arrange delivery with the seller directly."}
              </p>
              <Link href="/marketplace/purchases" className="vs-btn vs-btn-primary th-btn-sm">
                View my purchases →
              </Link>
            </div>
          )}

          {buy.kind === "done" && (
            <>
              <PurchaseCelebration
                badge={BADGE_LISTING_META[listing.id] ?? { icon: "📦", name: listing.title }}
                title={listing.title}
              />
              <TxReceipt
                title="Purchase confirmed"
                approvedAt={buyApprovedAt}
                finalizedAt={buyFinalizedAt}
                txId={buy.tx}
                explorerBase={getActiveChain().blockExplorer}
                lines={buyReceiptLines}
                nextStep={
                  BADGE_LISTING_META[listing.id]
                    ? "Your badge is live on your blockpage — wear it proud."
                    : "Your purchase badge is live on your blockpage — wear it proud."
                }
                onDone={() => setBuy({ kind: "idle" })}
              />
              {me ? (
                <Link href={`/${me}`} className="vs-btn vs-btn-primary th-btn-sm">
                  See it on your blockpage →
                </Link>
              ) : (
                <Link href="/marketplace/purchases" className="vs-btn vs-btn-primary th-btn-sm">
                  View my purchases →
                </Link>
              )}
              {x402Receipt && (
                <p className="th-note" style={{ marginTop: 12 }}>
                  Paid via x402 — the seller got 100% and the 2% forwards after.{" "}
                  <a href={x402Receipt.verifyForward}>Check the 2% forward</a> ·{" "}
                  <a href={x402Receipt.mintUrl}>Mint the AER-1 receipt</a>
                </p>
              )}
            </>
          )}

          {buy.kind === "error" && (
            <div className="th-dust is-error" role="alert">
              <div className="th-dust-title">{buy.title ?? "Purchase failed"}</div>
              <p>{buy.message}</p>
              {buy.tx && (
                <p>
                  <a
                    href={`${getActiveChain().blockExplorer}/transaction/${buy.tx}`}
                    target="_blank"
                    rel="noreferrer"
                    className="th-identity-link vs-mono"
                    style={{ overflowWrap: "anywhere" }}
                  >
                    {buy.tx} ↗ HashScan
                  </a>
                </p>
              )}
              {isStaleConnectionError(buy.message) && (
                <button
                  type="button"
                  className="vs-btn vs-btn-ghost th-btn-sm"
                  onClick={repairConnection}
                  disabled={repairing}
                  style={{ marginRight: 8 }}
                >
                  {repairing ? "Repairing…" : "🔧 Repair connection"}
                </button>
              )}
              {!buy.paidButFailed && (
                <button type="button" className="vs-btn vs-btn-ghost th-btn-sm" onClick={() => setBuy({ kind: "idle" })}>
                  Try again
                </button>
              )}
            </div>
          )}

          <div className="th-note" style={{ marginTop: 16 }}>
            <strong>Direct sale, no escrow:</strong> your payment goes straight to the
            seller in a single transaction — the platform never holds your funds.
            That means no buyer protection: check the seller&apos;s reputation
            (reviews only come from wallets with a completed on-chain purchase)
            and agree on delivery before you buy.
          </div>
        </div>
      )}
    </>
  );
}
