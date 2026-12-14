"use client";

/**
 * BlockpageClient — the interactive blockpage island.
 *
 * The server component (page.tsx in this directory) resolves the page
 * on-chain first and passes the result in as initialPage /
 * initialEarnings, so crawlers and first paint see the real bio,
 * capabilities, services, and tip totals instead of "Resolving…
 * on-chain". When the server could not resolve (slow mirror, bad page
 * JSON), the props are null and this component resolves client-side
 * exactly as it did before — the server render never invents content.
 *
 * The layout (layout.tsx) already resolves the same page server-side
 * for metadata/JSON-LD; all three share one React-cached loader
 * (lib/server/blockpage-load.ts), so one request does one resolve.
 */

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { consensusTimestampToDate } from "@/lib/tx-confirm";
import { useSearchParams } from "next/navigation";
import PageRenderer, { type ServiceItem } from "@/components/PageRenderer";
import { useSession } from "@/lib/session";
import "@/components/renderer.css";
import { isValidPage, type RegistryMeta, type VoicescapePage } from "@/lib/schema";
import { getActiveChain } from "@/lib/chains";
import { approveTokenSpender, resolvePage, swapTokenForHbar, tipPage } from "@/lib/contracts";
import { fetchPageJson } from "@/lib/ipfs";
import { getEffectivePage, type SignedUpdateSummary } from "@/lib/signed-page-updates";
import SignedUpdateMark from "@/components/SignedUpdateMark";
import OffChainMark from "@/components/OffChainMark";
import { friendlyWalletError, getHederaPairing, isStaleConnectionError, isWalletSessionAlive, repairStaleConnection, STALE_CONNECTION_COPY, useWallet, WALLET_ADAPTERS } from "@/lib/wallet";
import { useConfirmedTransaction } from "@/hooks/useConfirmedTransaction";
import { useFundingGoal, TIP_CONFIRMED_EVENT } from "@/hooks/useFundingGoal";
import { WalletTimeoutError } from "@/lib/tx";
import { recordConversionEvent } from "@/lib/metrics";
import { reportError } from "@/lib/report-error";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useDialogA11y } from "@/components/useDialogA11y";
import { markClaimCongratsSeen, readClaimCongrats } from "@/lib/claim-congrats";
import {
  buildTipProofUrl,
  buildTipShareIntentUrl,
  fillTipShareText,
} from "@/lib/tx-proof";
import { WalletConnect } from "@/components/WalletConnect";
import SigninCodeCard from "@/components/SigninCodeCard";
import FundingPanel from "@/components/FundingPanel";
import CommentWall from "@/components/townhall/CommentWall";
import { FeedPostList } from "@/components/FeedPostList";
import { SavedPosts } from "@/components/SavedPosts";
import DannyAgentCard from "@/components/DannyAgentCard";
import DannyLiaisonPanel from "@/components/DannyLiaisonPanel";
import PageBadges from "@/components/townhall/PageBadges";
import ReputationBadge from "@/components/townhall/Reputation";
import OnChainLiveBadge from "@/components/OnChainLiveBadge";
import { TxConfirming, TxReceipt, type TxReceiptLine } from "@/components/TxConfirm";
import { pushToast } from "@/lib/toasts";
import { TIP_NETWORK_FEE_HBAR, TIP_FINALITY_LABEL } from "@/lib/fees";
import { tap, confirmPulse } from "@/lib/haptics";
import ProfileLinks from "@/components/townhall/ProfileLinks";
import ReferralCard from "@/components/townhall/ReferralCard";
import ReportButton from "@/components/townhall/ReportButton";
import { IconBolt, IconCheck, IconClose, IconExternal, IconTip } from "@/components/icons";
import { ShareButtons } from "@/components/ShareButtons";
import { buildPageShareUrl } from "@/lib/share";
import {
  createWalletHederaSigner,
  formatUsdCents,
  getHbarUsdPrice,
  isX402SettlementProven,
  payX402,
  probeX402,
  type X402Rail,
} from "@/lib/x402";
import { usdToWei, hbarToWei } from "@/lib/tokens";
import {
  TIP_CURRENCY_KEY,
  TIP_PANEL_EVENT,
  normalizeTipInput,
  readTipCurrency,
  type TipCurrency,
} from "@/lib/tip-currency";
import {
  SWAP_DEADLINE_SECS,
  formatTokenAmount,
  getAccountEvmAddress,
  getSwapQuote,
  getWalletTokens,
  hasTokenAllowance,
  parseTokenAmount,
  weiToHbar,
  type SwapQuote,
  type WalletToken,
} from "@/lib/swap";
import { AccountId } from "@hiero-ledger/sdk";
import { canonicalAddress, longZeroToAccountId } from "@/lib/session-message";
import { fetchAccountEvmAddress, isSameOnchainOwner } from "@/lib/account-evm";
import { TipPushToggle } from "@/components/TipPushToggle";
import TipCelebration from "@/components/TipCelebration";
import TaxNotice from "@/components/TaxNotice";
import { EarningsPanel, type EarningsData } from "@/components/EarningsPanel";
import { ProfileGuardrailPills } from "@/components/GuardrailPills";
import { ProfileTabs } from "@/components/ProfileTabs";
import { InspectorSheet } from "@/components/InspectorSheet";
import { T } from "@/components/T";
import { GoalBar } from "@/components/GoalBar";
import { FollowButton } from "@/components/FollowButton";
import { FollowCounts } from "@/components/FollowCounts";
import DeliveryReceipts from "@/components/DeliveryReceipts";
import X402ForwardFlags from "@/components/X402ForwardFlags";
import PageHistory from "@/components/PageHistory";
import type { HistoryVersionView } from "@/lib/server/page-history";

type LoadState =
  | { status: "loading" }
  | { status: "not-found" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      page: VoicescapePage;
      meta: RegistryMeta;
      /**
       * The signed off-chain update the served page came from, or null
       * when the on-chain version was served. Drives the
       * visitor-facing mark — null means no mark, never a mark for
       * content the visitor didn't see.
       */
      signedUpdate: SignedUpdateSummary | null;
      /**
       * On-chain registration timestamp + registerPage tx id, from the
       * server's holiday-registration index. Null on the client-side
       * resolve fallback (it has no registration proof) — the renderer
       * then shows no holiday badges, never a guess. Server path is
       * primary: first paint or not at all.
       */
      registeredAt: string | null;
      registrationTxId: string | null;
      /**
       * Old-version view (?v=): the history version being shown, or
       * null on the live page. When set, the page is read-only —
       * no tipping, no service pay, no guestbook posts, no voice
       * widget — and the banner replaces the SignedUpdateMark.
       */
      oldVersion?: HistoryVersionView | null;
      /**
       * Free off-chain page (dual-path, Dec 9 2026): the served page
       * came from the KV free store, not the Registry — no owner
       * wallet, no on-chain identity. Drives the visitor-facing
       * off-chain mark and the money-moving gates below (tips,
       * service pay, auto-tip all off). Null/absent on every
       * on-chain page.
       */
      offChain?: { createdAt: string; updatedAt: string } | null;
    }
  | {
      status: "old-version-unrenderable";
      meta: RegistryMeta;
      /**
       * The version exists (receipt verified) but its CID could not
       * be fetched right now — the visitor gets the receipt and an
       * honest line, never the current version silently substituted.
       */
      oldVersion: HistoryVersionView;
    };

const TIP_PRESETS_USD = ["0.10", "1", "5", "10", "25"];
const TIP_PRESETS_HBAR = ["1", "5", "10", "25", "50"];

function TipBox({
  username,
  paused,
  goalTargetHbar,
  onClose,
}: {
  username: string;
  /** True when the page's funding goal is reached: the tip form is replaced
   *  by an honest paused notice (covers the ?tip=1 deep link). */
  paused?: boolean;
  goalTargetHbar?: number | null;
  onClose: () => void;
}) {
  const { account, connect, getTxSender } = useWallet();
  const { session, signOut } = useSession();
  const dialogRef = useDialogA11y(onClose);
  const { t } = useLanguage();
  const [usd, setUsd] = useState("5");
  // Visitor-chosen tip mode: USD (converted to HBAR at send time), HBAR
  // directly (exact amounts, no price feed needed), or TOKEN (swap one of
  // the visitor's own HTS tokens to HBAR first, then tip). "token" is a
  // TipBox-local mode — the persisted tip-currency stays usd/hbar so the
  // town-hall tip never sees it.
  type TipMode = TipCurrency | "token";
  const [currency, setCurrency] = useState<TipMode>(() => {
    if (typeof window === "undefined") return "usd";
    try {
      const v = window.localStorage.getItem(TIP_CURRENCY_KEY);
      return v === "hbar" || v === "token" ? v : "usd";
    } catch {
      return "usd";
    }
  });
  const [hbarInput, setHbarInput] = useState("5");
  const isHbar = currency === "hbar";
  const isToken = currency === "token";
  // Pay-with-token state.
  const [tokenId, setTokenId] = useState("");
  const [tokenInput, setTokenInput] = useState("10");
  const [walletTokens, setWalletTokens] = useState<WalletToken[] | null>(null);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  // Plain-words progress for the multi-signature token flow ("Swapping…").
  const [swapStatus, setSwapStatus] = useState<string | null>(null);
  // Display label for the sent tip (used by the submitted/timeout view).
  const [sentLabel, setSentLabel] = useState<string | null>(null);
  useEffect(() => {
    try {
      window.localStorage.setItem(TIP_CURRENCY_KEY, currency);
    } catch {
      // Private mode etc. — the toggle still works for this visit.
    }
  }, [currency]);
  // Let the floating Buddy button hide while the tip panel is open.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(TIP_PANEL_EVENT, { detail: true }));
    return () => {
      window.dispatchEvent(new CustomEvent(TIP_PANEL_EVENT, { detail: false }));
    };
  }, []);
  const [hbarPrice, setHbarPrice] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One-tap stale-session repair: while true the "Repair connection" button
  // shows "Repairing…" and stays disabled.
  const [repairing, setRepairing] = useState(false);
  // Matches the stale-session detector in lib/session.tsx — the tip modal
  // only offers the repair button for wallet-connection failures, never for
  // amount/registration/price errors.
  const staleConnection = isStaleConnectionError(error);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submittedHash, setSubmittedHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set once the wallet approves: the hook polls the mirror node until the
  // transaction reaches consensus, so the UI reacts to the real outcome
  // instead of sitting frozen on "Tipping…".
  const [confirmTxId, setConfirmTxId] = useState<string | null>(null);
  // Finality clock: wallet approval → consensus, shown on the receipt.
  const [approvedAt, setApprovedAt] = useState<number | null>(null);
  const [finalizedAt, setFinalizedAt] = useState<Date | null>(null);
  // The receipt shows the network-assigned consensus timestamp (via
  // onConsensus), not the device clock — first-principles fair timing.
  // (Declared after the state so the callback never hits a TDZ.)
  const confirmOpts = useMemo(
    () => ({
      onConsensus: (ts: string | null) =>
        setFinalizedAt(consensusTimestampToDate(ts ?? "") ?? new Date()),
    }),
    [],
  );
  const confirmStatus = useConfirmedTransaction(confirmTxId, confirmOpts);
  const [receiptLines, setReceiptLines] = useState<TxReceiptLine[]>([]);
  // HBAR string for the shareable receipt card (snapshotted with the lines).
  const [shareHbar, setShareHbar] = useState<string | null>(null);
  const chain = getActiveChain();

  // Mirror-node verdict landed — move to the matching end state.
  useEffect(() => {
    if (!confirmTxId) return;
    if (confirmStatus === "confirmed") {
      // onConsensus already set the network timestamp; keep it — only fall
      // back to the device clock if it somehow didn't fire.
      setFinalizedAt((prev) => prev ?? new Date());
      setTxHash(confirmTxId);
      recordConversionEvent("tip_confirmed", "blockpage");
      // Nudge every funding-goal display on this page to refetch now.
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(TIP_CONFIRMED_EVENT));
      }
      confirmPulse();
      pushToast({
        kind: "success",
        title: "Tip confirmed",
        sub:
          shareHbar != null
            ? `@${username} received ≈ ${split98_2(Number(shareHbar)).creator.toFixed(4)} HBAR`
            : `Your tip to @${username} is on-chain.`,
        txId: confirmTxId,
        explorerBase: chain.blockExplorer,
      });
    } else if (confirmStatus === "failed") {
      setError("The transaction failed on-chain. No tip was sent — check the explorer for details.");
      recordConversionEvent("tip_failed", "blockpage");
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
      recordConversionEvent("tip_failed", "blockpage");
      pushToast({
        kind: "error",
        title: "Tip never reached Hedera",
        sub: "No tip was sent — it's safe to retry.",
      });
    } else if (confirmStatus === "timeout") {
      // Submitted but not yet visible (mirror lag). Money may have moved —
      // never claim failure; show the honest "submitted" state.
      setSubmittedHash(confirmTxId);
      pushToast({
        kind: "info",
        title: "Tip submitted",
        sub: "Still confirming — check HashScan in a minute to see it land.",
        txId: confirmTxId,
        explorerBase: chain.blockExplorer,
      });
    }
  }, [confirmStatus, confirmTxId]);

  const resetTip = () => {
    setTxHash(null);
    setSubmittedHash(null);
    setConfirmTxId(null);
    setApprovedAt(null);
    setFinalizedAt(null);
    setReceiptLines([]);
    setShareHbar(null);
    setSentLabel(null);
    setSwapStatus(null);
    setError(null);
  };

  const [priceFailed, setPriceFailed] = useState(false);
  useEffect(() => {
    getHbarUsdPrice()
      .then((p) => {
        setHbarPrice(p);
        setPriceFailed(p === null);
      })
      .catch(() => {
        setHbarPrice(null);
        setPriceFailed(true);
      });
  }, []);

  // Token mode: list the HTS tokens the connected wallet holds. Runs when
  // the visitor switches to Token mode or (re)connects their wallet.
  useEffect(() => {
    if (!isToken || !account) {
      setWalletTokens(null);
      return;
    }
    let cancelled = false;
    setTokensLoading(true);
    getWalletTokens(chain, account)
      .then((tokens) => {
        if (cancelled) return;
        setWalletTokens(tokens);
        // Default to USDC when they hold it, else their first token.
        const preferred = tokens.find((t) => t.tokenId === "0.0.456858") ?? tokens[0];
        if (preferred) setTokenId((prev) => prev || preferred.tokenId);
      })
      .catch(() => {
        if (!cancelled) setWalletTokens([]);
      })
      .finally(() => {
        if (!cancelled) setTokensLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isToken, account]);

  // Token mode: live swap quote, debounced while they type.
  useEffect(() => {
    if (!isToken || !tokenId) {
      setQuote(null);
      setQuoteError(null);
      return;
    }
    const token = walletTokens?.find((t) => t.tokenId === tokenId);
    const amountIn = token ? parseTokenAmount(tokenInput, token.decimals) : null;
    if (amountIn === null) {
      setQuote(null);
      setQuoteError(null);
      return;
    }
    let cancelled = false;
    setQuoteLoading(true);
    setQuoteError(null);
    const timer = setTimeout(() => {
      getSwapQuote(chain, tokenId, amountIn)
        .then((q) => {
          if (!cancelled) setQuote(q);
        })
        .catch((e) => {
          if (!cancelled) {
            setQuote(null);
            setQuoteError(e instanceof Error ? e.message : "Couldn't get a swap price.");
          }
        })
        .finally(() => {
          if (!cancelled) setQuoteLoading(false);
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isToken, tokenId, tokenInput, walletTokens]);

  const usdNum = Number(usd);
  const usdValid = Number.isFinite(usdNum) && usdNum > 0;
  const hbarNum = Number(hbarInput);
  const hbarValid = Number.isFinite(hbarNum) && hbarNum > 0;
  // Display conversion (USD terms are primary). Tips are HBAR-only, routed
  // through the on-chain tips contract (98/2 split).
  const railDisplay =
    hbarPrice && usdValid
      ? `≈ ${(usdNum / hbarPrice).toFixed(4)} ${chain.nativeCurrency.symbol}`
      : priceFailed
        ? "Price unavailable — HBAR mode works"
        : `${chain.nativeCurrency.symbol} amount loading…`;

  // Breakdown math for the plain-words 98/2 panel. In HBAR mode the amount
  // is exact; in USD mode it's valid only when the HBAR price has loaded
  // and the USD amount parses.
  const hbarAmt = isHbar
    ? hbarValid
      ? hbarNum
      : null
    : hbarPrice && usdValid
      ? usdNum / hbarPrice
      : null;
  // Label for the "submitted" state, in the visitor's chosen currency.
  const tipSentLabel = isHbar
    ? hbarValid
      ? `${hbarInput} HBAR`
      : "?"
    : `$${usdValid ? usdNum.toFixed(2) : "?"}`;
  // Integer tinybar math for every 98/2 display — settlement stays
  // exact in the contract; what we show must be computed the way the
  // contract computes it, never via float rounding. The fee floors to
  // whole tinybars and the creator takes the remainder, so the two shares
  // always sum to the gross (flooring both sides independently drops up
  // to 1 tinybar of dust on amounts < 100 tinybars).
  const split98_2 = (hbar: number): { creator: number; treasury: number } => {
    const tiny = BigInt(Math.round(hbar * 1e8));
    const treasury = (tiny * 2n) / 100n;
    return {
      creator: Number(tiny - treasury) / 1e8,
      treasury: Number(treasury) / 1e8,
    };
  };
  const tinybars = hbarAmt != null ? BigInt(Math.round(hbarAmt * 1e8)) : null;
  const treasuryAmt = tinybars != null ? Number((tinybars * 2n) / 100n) / 1e8 : null;
  const toCreatorAmt =
    tinybars != null ? Number(tinybars - (tinybars * 2n) / 100n) / 1e8 : null;
  // Short display ("5" not "5.00") for the plain-words breakdown note.
  const fmtHbarShort = (n: number) => String(Math.round(n * 100) / 100);
  // Hedera-side network fee display — shared constant (lib/fees), grounded
  // 2026-10-03 and re-verified 2026-10-11: recent mainnet tipPage calls were
  // charged 0.053–0.090 HBAR (mirror node charged_tx_fee), so 0.08 sits
  // inside the observed range and the UI renders it with "≈".
  // Passed through the i18n placeholder rather than hard-coded into JSX copy.
  const NETWORK_FEE_HBAR = TIP_NETWORK_FEE_HBAR;

  // One-tap fix for a stale WalletConnect session: clears the dead session
  // (signOut also disconnects the wallet) and starts a fresh pairing with
  // the same adapter. Deliberately does NOT re-send the tip — the user taps
  // Tip again themselves once the connection is healthy.
  const repairConnection = async () => {
    // Capture the adapter BEFORE signOut() clears the session.
    const stored = WALLET_ADAPTERS.find((a) => a.id === (session?.adapterId ?? "hashpack"));
    const adapterId = stored ? stored.id : "hashpack";
    setRepairing(true);
    setError(null);
    try {
      await repairStaleConnection({ signOut, connect, adapterId });
      // Success: error stays cleared; the modal is ready for another tip tap.
    } catch (e) {
      // connect() throws a friendly message on failure.
      setError(`Couldn't reconnect — ${friendlyWalletError(e)}`);
    } finally {
      setRepairing(false);
    }
  };

  const tip = async () => {
    setError(null);
    tap();
    // KISS: If the wallet state was lost (page reload) but the user has a
    // valid session, auto-reconnect with the session's wallet instead of
    // making them manually reconnect.
    let activeAccount = account;
    if (!activeAccount && session?.adapterId) {
      try {
        // The stored adapter must still be a supported one (e.g. a session
        // saved when MetaMask was offered is no longer connectable).
        const stored = WALLET_ADAPTERS.find((a) => a.id === session.adapterId);
        if (stored) activeAccount = await connect(stored.id);
      } catch {
        // connect() already sets wallet.error; fall through to the message below
      }
    }
    if (!activeAccount) {
      setError("Connect a wallet to tip.");
      return;
    }
    if (isHbar) {
      if (!hbarValid) {
        setError("Enter a valid HBAR amount.");
        return;
      }
    } else {
      if (!usdValid) {
        setError("Enter a valid USD amount.");
        return;
      }
    }
    // Pre-flight: verify the wallet session is actually alive BEFORE we
    // record a tip attempt. A silent/stale pairing would fail mid-flow —
    // show the reconnect guidance up front instead (the existing repair
    // button appears automatically), and don't record an attempt that
    // never happened so the funnel stays honest.
    if (!(await isWalletSessionAlive())) {
      setError(STALE_CONNECTION_COPY);
      return;
    }
    setBusy(true);
    recordConversionEvent("tip_attempt", "blockpage");
    try {
      // USD mode needs the price feed to convert; HBAR mode is exact.
      const price = isHbar ? null : hbarPrice;
      if (!isHbar && !price) throw new Error("HBAR price is still loading — try again in a moment.");
      // Guardrail: never prompt a wallet signature for a doomed tip. The
      // contract reverts for unregistered pages — pre-check the registry
      // first so the user never signs a transaction that cannot succeed.
      const registered = await resolvePage(username, getActiveChain());
      if (!registered) throw new Error(`@${username} isn't registered on-chain — the tip would fail.`);
      const sendHbar = isHbar ? hbarNum : usdNum / (price as number);
      const wei = isHbar ? hbarToWei(hbarNum) : usdToWei(usdNum, price as number);
      const sender = await getTxSender();
      // Self-tip block: the page owner tipping their own page just moves
      // money to themselves (minus the treasury cut). Refused before any
      // wallet prompt; alias-aware via the sender's mirror EVM address
      // (ECDSA owners — TipBox has no viewerAlias in scope, so resolve
      // it here like TipModal does).
      const senderAlias = await fetchAccountEvmAddress(sender.account).catch(() => null);
      if (isSameOnchainOwner(registered.owner, sender.account, senderAlias)) {
        throw new Error(
          "That's your own page — tipping yourself just sends money to your own wallet. Tip another creator instead.",
        );
      }
      // Snapshot the breakdown for the success receipt — these amounts are
      // baked into the transaction, so they hold for every outcome path.
      setReceiptLines(
        isHbar
          ? [
              { label: "You sent", value: `${hbarNum} HBAR` },
              { label: `${username} gets (98%)`, value: `${split98_2(sendHbar).creator.toFixed(4)} HBAR` },
              { label: "Treasury gets (2%)", value: `${split98_2(sendHbar).treasury.toFixed(4)} HBAR` },
            ]
          : [
              { label: "You sent", value: `$${usdNum.toFixed(2)} (≈ ${sendHbar.toFixed(4)} HBAR)` },
              { label: `${username} gets (98%)`, value: `≈ ${split98_2(sendHbar).creator.toFixed(4)} HBAR` },
              { label: "Treasury gets (2%)", value: `≈ ${split98_2(sendHbar).treasury.toFixed(4)} HBAR` },
            ],
      );
      setShareHbar(sendHbar.toFixed(4));
      const hash = await tipPage(username, wei, sender);
      // Approved — start the finality clock. The hook now confirms the real
      // on-chain outcome; the UI reacts (success / failed / submitted)
      // instead of freezing.
      setApprovedAt(Date.now());
      setConfirmTxId(hash);
      pushToast({
        kind: "pending",
        title: "Tip submitted",
        sub: `Confirming on Hedera (${TIP_FINALITY_LABEL})…`,
        txId: hash,
        explorerBase: chain.blockExplorer,
      });
    } catch (e) {
      if (e instanceof WalletTimeoutError) {
        // Wallet went silent after approval — don't guess. Confirm on-chain.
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
        // Wallet-side failure (rejection, wallet-library error, validation
        // guardrail): record the outcome so the funnel never shows a bare
        // attempt, and map known wallet-library TypeErrors to actionable
        // copy instead of the cryptic raw message. Report the reason so the
        // founder dashboard can show WHY tips fail, not just that they did.
        // walletState is "connected" — the pre-flight liveness probe above
        // verified the session before the attempt started.
        reportError(e, "tip-modal", { action: "tip-submit", walletState: "connected" });
        setError(`Tip failed: ${friendlyWalletError(e)}`);
        recordConversionEvent("tip_failed", "blockpage");
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * Pay-with-token: swap one of the visitor's own HTS tokens to HBAR, then
   * tip the HBAR through the normal Tips contract path. Every movement is
   * signed by the visitor in their own wallet — Voicescape never holds
   * their tokens. Steps: approve (once per token) -> swap -> tip.
   */
  const tipWithToken = async () => {
    setError(null);
    setSwapStatus(null);
    // Same wallet-reconnect kindness as the HBAR path.
    let activeAccount = account;
    if (!activeAccount && session?.adapterId) {
      try {
        const stored = WALLET_ADAPTERS.find((a) => a.id === session.adapterId);
        if (stored) activeAccount = await connect(stored.id);
      } catch {
        // connect() already sets wallet.error; fall through below.
      }
    }
    if (!activeAccount) {
      setError("Connect a wallet to tip.");
      return;
    }
    const token = walletTokens?.find((t) => t.tokenId === tokenId);
    if (!token) {
      setError("Pick a token first.");
      return;
    }
    const amountIn = parseTokenAmount(tokenInput, token.decimals);
    if (amountIn === null) {
      setError(`Enter a valid ${token.symbol} amount.`);
      return;
    }
    if (amountIn > token.balance) {
      setError(
        `You only have ${formatTokenAmount(token.balance, token.decimals)} ${token.symbol} in this wallet.`,
      );
      return;
    }
    // Same pre-flight liveness probe as the HBAR path: never record a tip
    // attempt against a dead session.
    if (!(await isWalletSessionAlive())) {
      setError(STALE_CONNECTION_COPY);
      return;
    }
    setBusy(true);
    recordConversionEvent("tip_attempt", "blockpage");
    try {
      // Guardrail: never prompt a wallet signature for a doomed tip.
      const registered = await resolvePage(username, getActiveChain());
      if (!registered) throw new Error(`@${username} isn't registered on-chain — the tip would fail.`);
      // Fresh quote at execution time — the preview may have moved.
      setSwapStatus("Getting the latest swap price…");
      const q = await getSwapQuote(chain, token.tokenId, amountIn);
      const sender = await getTxSender();
      // Self-tip block (same as the HBAR path): refused before the swap
      // moves anything — the swap would otherwise fund a tip to yourself.
      const senderAlias = await fetchAccountEvmAddress(sender.account).catch(() => null);
      if (isSameOnchainOwner(registered.owner, sender.account, senderAlias)) {
        throw new Error(
          "That's your own page — tipping yourself just sends money to your own wallet. Tip another creator instead.",
        );
      }
      // The swap pushes HBAR to the visitor, so the destination must be
      // their real (alias) EVM address — a contract push never reaches a
      // long-zero address (proven on mainnet 2026-09-12).
      const toEvm = await getAccountEvmAddress(chain, activeAccount);
      if (!toEvm) {
        throw new Error("Your wallet account can't receive the swap — tip in HBAR instead.");
      }
      const allowed = await hasTokenAllowance(chain, activeAccount, token.tokenId, amountIn);
      if (!allowed) {
        setSwapStatus(`Approve ${token.symbol} in your wallet (one-time)…`);
        await approveTokenSpender(token.tokenId, amountIn, sender);
      }
      setSwapStatus(`Swapping ${formatTokenAmount(amountIn, token.decimals)} ${token.symbol} → HBAR…`);
      const deadline = Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECS;
      await swapTokenForHbar(amountIn, q.minOutWei, q.path, toEvm, deadline, sender);
      // Tip the guaranteed minimum from the quote — if the swap delivered
      // more, the upside stays in the visitor's wallet. Same 98/2 contract
      // path as every other tip.
      const tipWei = q.minOutWei;
      const tipHbar = weiToHbar(tipWei);
      setSwapStatus("Tipping…");
      setSentLabel(
        `≈ ${tipHbar.toFixed(4)} HBAR (swapped from ${formatTokenAmount(amountIn, token.decimals)} ${token.symbol})`,
      );
      setReceiptLines([
        {
          label: "You swapped",
          value: `${formatTokenAmount(amountIn, token.decimals)} ${token.symbol} → ≈ ${weiToHbar(q.hbarOutWei).toFixed(4)} HBAR`,
        },
        { label: "You sent", value: `≈ ${tipHbar.toFixed(4)} HBAR` },
        { label: `${username} gets (98%)`, value: `≈ ${split98_2(tipHbar).creator.toFixed(4)} HBAR` },
        { label: "Treasury gets (2%)", value: `≈ ${split98_2(tipHbar).treasury.toFixed(4)} HBAR` },
      ]);
      setShareHbar(tipHbar.toFixed(4));
      const hash = await tipPage(username, tipWei, sender);
      setApprovedAt(Date.now());
      setConfirmTxId(hash);
      pushToast({
        kind: "pending",
        title: "Tip submitted",
        sub: `Confirming on Hedera (${TIP_FINALITY_LABEL})…`,
        txId: hash,
        explorerBase: chain.blockExplorer,
      });
    } catch (e) {
      if (e instanceof WalletTimeoutError) {
        // Wallet went silent after approval — don't guess. Confirm on-chain.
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
        reportError(e, "tip-modal", { action: "tip-submit-token", walletState: "connected" });
        setError(`Tip failed: ${friendlyWalletError(e)}`);
        recordConversionEvent("tip_failed", "blockpage");
      }
    } finally {
      setBusy(false);
      setSwapStatus(null);
    }
  };

  return (
    <div
      className="pv-tip-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Tip ${username}`}
      ref={dialogRef}
      tabIndex={-1}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pv-tip-card">
        {paused ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <span aria-hidden="true" style={{ fontSize: "1.6rem" }}>🎯</span>
              <h3 style={{ margin: 0 }}>{t("goal.pausedTitle")}</h3>
            </div>
            <p className="th-muted" style={{ lineHeight: 1.6, margin: "0 0 16px" }}>
              {t("goal.pausedBody").replace(
                "{target}",
                goalTargetHbar != null ? `${goalTargetHbar.toFixed(4)} HBAR` : "its goal",
              )}
            </p>
            <button type="button" className="pv-tip-btn" onClick={onClose}>
              {t("goal.pausedClose")}
            </button>
          </>
        ) : txHash ? (
          <>
            <TipCelebration
              usd={isToken ? (sentLabel ?? "token tip") : isHbar ? `${hbarInput} HBAR` : `$${usdNum.toFixed(2)}`}
              hbar={isHbar ? null : shareHbar}
              username={username}
            />
            <TxReceipt
              title="Tip confirmed"
            approvedAt={approvedAt}
            finalizedAt={finalizedAt}
            txId={txHash}
            explorerBase={chain.blockExplorer}
            lines={receiptLines}
            nextStep={`It's live on @${username}'s page — they'll see your tip right away.`}
            onAgain={resetTip}
            onDone={onClose}
            proofHref={`/tx/${encodeURIComponent(txHash)}`}
            shareIntentUrl={
              shareHbar && typeof window !== "undefined"
                ? buildTipShareIntentUrl(
                    fillTipShareText(
                      t("receipt.shareTextTemplate"),
                      shareHbar,
                      username,
                      buildTipProofUrl(window.location.origin, txHash),
                    ),
                  )
                : undefined
            }
          />
          </>
        ) : submittedHash ? (
          <div className="pv-tip-confirm">
            <span className="pv-tip-confirm-icon" aria-hidden="true">
              <IconCheck size={30} />
            </span>
            <h3>Tip submitted</h3>
            <p>
              Your tip of {isToken && sentLabel ? sentLabel : tipSentLabel}
              {!isHbar && !isToken && <> ({railDisplay})</>} was sent to {username}.
              It&apos;s still being confirmed on-chain — check the explorer in a minute to see it land.
            </p>
            <span className="pv-tx-hash vs-mono">{submittedHash}</span>
            <br />
            <a
              className="pv-tx-link"
              href={`${chain.blockExplorer}/transaction/${submittedHash}`}
              target="_blank"
              rel="noreferrer"
            >
              View on explorer <IconExternal size={14} />
            </a>
            <button type="button" className="pv-tip-again" onClick={resetTip}>
              Tip again
            </button>
            <button
              type="button"
              className="vs-btn vs-btn-ghost"
              style={{ marginTop: 8 }}
              onClick={onClose}
            >
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="pv-tip-head">
              <h2 className="pv-tip-title">
                <span className="pv-tip-title-icon" aria-hidden="true">
                  <IconTip size={20} />
                </span>
                {t("tip.titleFor").replace("{name}", username)}
              </h2>
              <button type="button" className="pv-tip-close" onClick={onClose} aria-label="Close tip panel">
                <IconClose size={18} />
              </button>
            </div>
            <p className="pv-tip-sub">{t("tip.subtitle")}</p>

            <WalletConnect />

            <div className="pv-tip-cur-toggle" role="group" aria-label="Tip currency">
              {(["usd", "hbar", "token"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`pv-tip-cur${currency === c ? " is-active" : ""}`}
                  aria-pressed={currency === c}
                  onClick={() => setCurrency(c)}
                >
                  {c === "usd" ? "USD" : c === "hbar" ? "HBAR" : "Token"}
                </button>
              ))}
            </div>
            {!isToken && (
            <div className="pv-chip-row" role="group" aria-label={isHbar ? "Tip amount presets (HBAR)" : "Tip amount presets (USD)"}>
              {(isHbar ? TIP_PRESETS_HBAR : TIP_PRESETS_USD).map((p) => {
                const active = isHbar ? hbarInput === p : usd === p;
                return (
                  <button
                    key={p}
                    type="button"
                    className={`pv-chip${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => (isHbar ? setHbarInput(p) : setUsd(p))}
                  >
                    {isHbar ? `${p} ℏ` : `$${p}`}
                  </button>
                );
              })}
            </div>
            )}
            {isToken ? (
              <>
                {!account ? (
                  <p className="th-muted" style={{ lineHeight: 1.6 }}>
                    Connect your wallet above to see the tokens you hold.
                  </p>
                ) : tokensLoading ? (
                  <p className="th-muted" style={{ lineHeight: 1.6 }}>Loading your tokens…</p>
                ) : walletTokens && walletTokens.length > 0 ? (
                  <>
                    <label className="th-muted" htmlFor="vs-tip-token" style={{ fontSize: "0.85rem" }}>
                      Token to tip with
                    </label>
                    <select
                      id="vs-tip-token"
                      className="pv-tip-input"
                      value={tokenId}
                      onChange={(e) => setTokenId(e.target.value)}
                      aria-label="Token to tip with"
                    >
                      {walletTokens.map((t) => (
                        <option key={t.tokenId} value={t.tokenId}>
                          {t.symbol} — {formatTokenAmount(t.balance, t.decimals)} available
                        </option>
                      ))}
                    </select>
                    <input
                      className="pv-tip-input"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(normalizeTipInput(e.target.value))}
                      inputMode="decimal"
                      placeholder="Token amount"
                      aria-label="Tip amount in tokens"
                    />
                    {quoteLoading && (
                      <p className="th-muted" style={{ fontSize: "0.85rem" }}>Getting the swap price…</p>
                    )}
                    {quote && !quoteLoading && (
                      <div className="pv-tip-break">
                        <div className="pv-tip-break-row">
                          <span>You swap</span>
                          <span>
                            {formatTokenAmount(quote.amountIn, walletTokens.find((t) => t.tokenId === quote.tokenId)?.decimals ?? 0)}{" "}
                            {walletTokens.find((t) => t.tokenId === quote.tokenId)?.symbol}
                          </span>
                        </div>
                        <div className="pv-tip-break-row">
                          <span>You tip</span>
                          <span>≈ {weiToHbar(quote.hbarOutWei).toFixed(4)} HBAR</span>
                        </div>
                        <div className="pv-tip-break-row">
                          <span>{t("tip.creatorGets").replace("{name}", username)}</span>
                          <span>≈ {split98_2(weiToHbar(quote.hbarOutWei)).creator.toFixed(4)} HBAR</span>
                        </div>
                        <div className="pv-tip-break-row">
                          <span>{t("tip.treasuryGets")}</span>
                          <span>≈ {split98_2(weiToHbar(quote.hbarOutWei)).treasury.toFixed(4)} HBAR</span>
                        </div>
                        <div className="pv-tip-break-row pv-tip-break-fee">
                          <span>{t("tip.networkFee").replace("{fee}", NETWORK_FEE_HBAR)}</span>
                          <span>≈ {NETWORK_FEE_HBAR} HBAR</span>
                        </div>
                      </div>
                    )}
                    {quoteError && !quoteLoading && (
                      <p className="pv-tip-error" style={{ marginTop: 8 }}>{quoteError}</p>
                    )}
                    <p className="th-muted" style={{ fontSize: "0.85rem", lineHeight: 1.6 }}>
                      Your token is swapped to HBAR inside your own wallet, then tipped —
                      two approvals (swap, then tip). Voicescape never holds your tokens,
                      and the 98/2 split still runs on-chain.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="th-muted" style={{ lineHeight: 1.6 }}>
                      No tokens in this wallet yet.
                    </p>
                    <FundingPanel />
                    <p className="th-muted" style={{ fontSize: "0.85rem", lineHeight: 1.6 }}>
                      Already have HBAR? Switch to the HBAR tab above to tip
                      directly.
                    </p>
                  </>
                )}
              </>
            ) : (
            <input
              className="pv-tip-input"
              value={isHbar ? hbarInput : usd}
              onChange={(e) =>
                isHbar
                  ? setHbarInput(normalizeTipInput(e.target.value))
                  : setUsd(normalizeTipInput(e.target.value))
              }
              inputMode="decimal"
              placeholder={isHbar ? "Custom HBAR amount" : "Custom USD amount"}
              aria-label={isHbar ? "Custom tip amount in HBAR" : "Custom tip amount in USD"}
            />
            )}

            {!isToken && hbarAmt != null && (
              <>
                <div className="pv-tip-break">
                  <div className="pv-tip-break-row">
                    <span>{t("tip.youSend")}</span>
                    <span>{isHbar ? "" : "≈ "}{hbarAmt.toFixed(4)} HBAR</span>
                  </div>
                  <div className="pv-tip-break-row">
                    <span>{t("tip.creatorGets").replace("{name}", username)}</span>
                    <span>{isHbar ? "" : "≈ "}{(toCreatorAmt ?? 0).toFixed(4)} HBAR</span>
                  </div>
                  <div className="pv-tip-break-row">
                    <span>{t("tip.treasuryGets")}</span>
                    <span>{isHbar ? "" : "≈ "}{(treasuryAmt ?? 0).toFixed(4)} HBAR</span>
                  </div>
                  <div className="pv-tip-break-row pv-tip-break-fee">
                    <span>{t("tip.networkFee").replace("{fee}", NETWORK_FEE_HBAR)}</span>
                    <span>≈ {NETWORK_FEE_HBAR} HBAR</span>
                  </div>
                </div>
                <p className="pv-tip-break-note">
                  {t("tip.breakdownNote")
                    .replace("{hbar}", fmtHbarShort(hbarAmt))
                    .replace("{toCreator}", fmtHbarShort(toCreatorAmt ?? 0))
                    .replace("{name}", username)
                    .replace("{fee}", fmtHbarShort(treasuryAmt ?? 0))}
                </p>
                {/* Funding route, separated from settlement (Phase 2):
                    short on HBAR? Top up your own wallet first, then
                    this payment settles 98/2. Display/link only. */}
                <FundingPanel collapsible />
                <details className="pv-tip-how">
                  <summary>How the 98/2 split works</summary>
                  <p>
                    Two public smart contracts on Hedera handle the money — anyone can inspect them.
                  </p>
                  <p>
                    <strong>The Registry</strong> links every blockpage name to its creator&apos;s wallet,
                    so your tip can only land in {username}&apos;s wallet.{" "}
                    <a href="https://hashscan.io/mainnet/contract/0.0.10854058" target="_blank" rel="noreferrer">
                      0.0.10854058
                    </a>
                  </p>
                  <p>
                    <strong>The Tips contract</strong> splits your payment in a single transaction: 98% goes
                    straight to the creator, 2% platform fee. Nobody holds your money in
                    between.{" "}
                    <a href="https://hashscan.io/mainnet/contract/0.0.10854060" target="_blank" rel="noreferrer">
                      0.0.10854060
                    </a>
                  </p>
                </details>
              </>
            )}

            <button type="button" className="pv-tip-btn pv-tip-confirm-btn" onClick={() => (isToken ? tipWithToken() : tip())} disabled={busy || confirmStatus === "confirming" || (!isHbar && !isToken && !hbarPrice) || (isToken && (!quote || quoteLoading))}>
              <IconTip size={20} />
              {confirmStatus === "confirming"
                ? "Confirming on Hedera…"
                : busy
                  ? (swapStatus ?? "Tipping…")
                  : isToken
                    ? quoteLoading
                      ? "Getting swap price…"
                      : quote
                        ? `Swap & tip ≈ ${weiToHbar(quote.hbarOutWei).toFixed(4)} HBAR`
                        : "Enter an amount"
                    : !isHbar && !hbarPrice
                    ? priceFailed
                      ? "Price unavailable"
                      : "Loading price…"
                    : isHbar
                      ? t("tip.confirmCtaHbar").replace("{amount}", hbarValid ? String(hbarNum) : "0")
                      : t("tip.confirmCta").replace("{amount}", usdValid ? usdNum.toFixed(2) : "0.00")}
            </button>
            {/* Phase A: wallet hasn't returned a hash yet — nothing has left
                the wallet. Alive animation + the honest reassurance, never
                a dead "Tipping…". */}
            {busy && !confirmTxId && (
              <TxConfirming
                title="Waiting on your wallet…"
                sub="Waiting for your wallet to return the transaction. Keep this page open. If you already approved, Voicescape will keep checking for the result."
              />
            )}
            {/* Phase B: hash in hand, polling for consensus — show the
                in-flight transaction as proof so the wait never feels
                like the money vanished. */}
            {confirmStatus === "confirming" && (
              <TxConfirming
                sub="Approved in your wallet — waiting for Hedera to reach consensus (usually a few seconds)."
                txId={confirmTxId}
                explorerBase={chain.blockExplorer}
              />
            )}

            <p className="pv-tip-approve" style={{ whiteSpace: "pre-line" }}>
              {t("tip.approveNote")}
            </p>
            <TaxNotice compact />

            {error && (
              <div className="pv-tip-error">
                {error}
                {staleConnection && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="pv-tip-btn"
                      onClick={repairConnection}
                      disabled={repairing}
                    >
                      {repairing ? "Repairing…" : "🔧 Repair connection"}
                    </button>
                  </div>
                )}
                <div style={{ marginTop: 8 }}>
                  <a
                    href="https://discord.gg/2KGzPduUN5"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Need help? Get support on Discord →
                  </a>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pay-per-call modal for agent service listings                       */
/* ------------------------------------------------------------------ */

type PayPhase =
  | { kind: "probing" }
  | { kind: "choose"; rails: X402Rail[]; description?: string }
  | { kind: "paying" }
  // proven=false: the service responded but settlement is unproven (no
  // successful settle receipt + tx) — never claim "Payment settled".
  | { kind: "done"; body: string; settleTxId: string | null; proven: boolean }
  // settleTxId on error: paid-but-service-failed (or unproven) — surface
  // the tx with a do-not-pay-again warning instead of discarding it.
  | { kind: "error"; message: string; settleTxId?: string | null; proven?: boolean };

function ServicePayModal({ service, onClose }: { service: ServiceItem; onClose: () => void }) {
  const dialogRef = useDialogA11y(onClose);
  const [phase, setPhase] = useState<PayPhase>({ kind: "probing" });
  const [rail, setRail] = useState<X402Rail | null>(null);
  const [params, setParams] = useState("{}");
  const chain = getActiveChain();

  useEffect(() => {
    let cancelled = false;
    probeX402(service.endpoint)
      .then((probe) => {
        if (cancelled) return;
        setRail(probe.rails[0] ?? null);
        setPhase({ kind: "choose", rails: probe.rails, description: probe.description });
      })
      .catch((e) => {
        if (!cancelled) setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [service.endpoint]);

  const pay = async () => {
    if (!rail) return;
    setPhase({ kind: "paying" });
    try {
      let body: unknown = {};
      try {
        body = params.trim() ? JSON.parse(params) : {};
      } catch {
        throw new Error("Request params are not valid JSON.");
      }
      const pairing = getHederaPairing();
      if (!pairing) throw new Error("Connect a Hedera wallet (HashPack / Blade / WalletConnect) to pay.");
      const { getActiveChain: getChain } = await import("@/lib/chains");
      const activeChain = getChain();
      const network = "mainnet"; // mainnet only — no testnet
      const signer = createWalletHederaSigner(pairing.accountId, async (tx) => {
        // Serialize to base64 — avoids hiero-sdk/hashgraph-sdk type friction.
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
        service.endpoint,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        rail,
        signer,
      );
      const text = await response.text();
      const proven = isX402SettlementProven(settleReceipt, settleTxId);
      if (!response.ok) {
        if (settleTxId && proven) {
          setPhase({
            kind: "error",
            message: `Your payment settled on-chain, but the service returned ${response.status}. Do not pay again — show the service operator this transaction instead. ${text.slice(0, 200)}`,
            settleTxId,
            proven: true,
          });
          return;
        }
        if (settleTxId) {
          setPhase({
            kind: "error",
            message: `The service returned ${response.status} and settlement is unproven. Check this transaction on HashScan before paying again. ${text.slice(0, 200)}`,
            settleTxId,
            proven: false,
          });
          return;
        }
        throw new Error(`Service returned ${response.status}: ${text.slice(0, 300)}`);
      }
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // keep raw text
      }
      setPhase({ kind: "done", body: pretty, settleTxId, proven });
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div
      className="pv-tip-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Pay for ${service.name}`}
      ref={dialogRef}
      tabIndex={-1}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pv-pay-modal">
        <div className="pv-tip-head">
          <h2 className="pv-tip-title">
            <span className="pv-tip-title-icon" aria-hidden="true">
              <IconBolt size={20} />
            </span>
            {service.name}
          </h2>
          <button type="button" className="pv-tip-close" onClick={onClose} aria-label="Close payment panel">
            <IconClose size={18} />
          </button>
        </div>
        {service.description && <p className="pv-tip-sub">{service.description}</p>}

        <div className="pv-pay-price">
          <div className="pv-pay-price-usd">${(service.priceUsdCents / 100).toFixed(2)}</div>
          <div className="pv-pay-price-note">per call · paid via x402, no account needed</div>
        </div>

        <WalletConnect />

        {phase.kind === "probing" && (
          <p className="pv-pay-status">Reading the service&apos;s payment terms (402)…</p>
        )}

        {(phase.kind === "choose" || phase.kind === "paying") && (
          <>
            <div className="pv-rail-row" role="group" aria-label="Payment rail">
              {phase.kind === "choose"
                ? phase.rails.map((r) => (
                    <button
                      key={`${r.network}:${r.asset}`}
                      type="button"
                      className={`pv-rail-btn${rail?.asset === r.asset && rail?.network === r.network ? " is-active" : ""}`}
                      onClick={() => setRail(r)}
                    >
                      <span className="pv-rail-name">{r.label}</span>
                      <span className="pv-rail-amt">
                        {r.amountDisplay} · {formatUsdCents(r.usdCents)}
                      </span>
                    </button>
                  ))
                : null}
            </div>
            <label className="vs-label" htmlFor="pv-pay-params">
              Request body (JSON)
            </label>
            <textarea
              id="pv-pay-params"
              className="pv-pay-params"
              value={params}
              onChange={(e) => setParams(e.target.value)}
              spellCheck={false}
            />
            <button type="button" className="pv-tip-btn" onClick={pay} disabled={phase.kind !== "choose" || !rail}>
              <IconBolt size={20} />
              {phase.kind === "paying"
                ? "Paying in wallet…"
                : rail
                  ? `Pay ${rail.amountDisplay} & call`
                  : "Pay & call"}
            </button>
            <p className="pv-pay-status">
              Your wallet signs one {rail?.label ?? ""} transfer to the service. The facilitator settles it
              on-chain, then the service runs. Prices marked ≈ use an approximate HBAR/USD rate — the
              402&apos;s advertised amount is what you actually pay.
            </p>
          </>
        )}

        {phase.kind === "done" && (
          <div className="pv-pay-result">
            {phase.proven ? (
              <div className="pv-pay-status is-ok">✅ Payment settled — service responded:</div>
            ) : (
              <div className="pv-pay-status">
                Service responded — settlement unproven. No successful settle receipt came back, so
                we can&apos;t claim the payment settled.{" "}
                {phase.settleTxId
                  ? "Check the transaction on HashScan before paying again."
                  : "Check your wallet activity on HashScan before paying again."}
              </div>
            )}
            {phase.settleTxId && (
              <a
                className="pv-review-tx vs-mono"
                href={`${chain.blockExplorer}/transaction/${phase.settleTxId}`}
                target="_blank"
                rel="noreferrer"
              >
                <IconExternal size={13} /> settle tx {phase.settleTxId.slice(0, 24)}…
              </a>
            )}
            <pre>{phase.body}</pre>
          </div>
        )}

        {phase.kind === "error" && (
          <div className="pv-pay-status is-err" role="alert">
            ❌ {phase.message}
            {phase.settleTxId && (
              <>
                {" "}
                <a
                  className="pv-review-tx vs-mono"
                  href={`${chain.blockExplorer}/transaction/${phase.settleTxId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <IconExternal size={13} /> settle tx {phase.settleTxId.slice(0, 24)}… on HashScan
                </a>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* One-time claim congrats card — Buddy's page (/forge) only            */
/* ------------------------------------------------------------------ */

/**
 * Render the congrats body string with <b>…</b> pairs as real <b>
 * elements — never dangerouslySetInnerHTML (the string comes from our own
 * i18n dictionaries, but the rule is structural).
 */
function congratsBodyNodes(text: string): ReactNode {
  const out: ReactNode[] = [];
  const re = /<b>([\s\S]*?)<\/b>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <b key={i++}>{m[1]}</b>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function ClaimCongratsCard({ routeUsername }: { routeUsername: string }) {
  const { t } = useLanguage();
  const { account } = useWallet();
  const [claimed, setClaimed] = useState<string | null>(null);

  useEffect(() => {
    // Buddy's blockpage only — every other page renders nothing extra.
    if (routeUsername.toLowerCase() !== "forge") return;
    const flag = readClaimCongrats(Date.now(), account ?? undefined);
    if (flag && !flag.seen) {
      setClaimed(flag.username);
      // Show once ever: mark seen in the same post-render effect.
      markClaimCongratsSeen();
    }
  }, [routeUsername, account]);

  if (!claimed) return null;
  return (
    <div role="status" className="vs-congrats">
      <div className="vs-congrats-big" aria-hidden="true">
        🎉
      </div>
      <h2>{t("congrats.title")}</h2>
      <p>{congratsBodyNodes(t("congrats.body"))}</p>
      <a href={`/${encodeURIComponent(claimed)}`} className="vs-btn vs-btn-primary">
        {t("congrats.cta")}
      </a>
      <p className="vs-congrats-once">{t("congrats.once")}</p>
    </div>
  );
}

const JUST_PUBLISHED_KEY = "vs-just-published";

/**
 * One-time "it's live — share it" card. The builder sets the
 * sessionStorage flag right before redirecting here on a confirmed publish;
 * read-once here so the card never reappears on later visits.
 */
function JustPublishedBanner({ username }: { username: string }) {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    try {
      if (
        (sessionStorage.getItem(JUST_PUBLISHED_KEY) ?? "").toLowerCase() ===
        username.toLowerCase()
      ) {
        sessionStorage.removeItem(JUST_PUBLISHED_KEY);
        setShow(true);
      }
    } catch {
      /* storage unavailable — no banner */
    }
  }, [username]);
  if (!show) return null;
  // The congrats share must carry the referral code — this is the
  // highest-motivation share moment on the page. buildPageShareUrl
  // appends ?ref=<username> so the sharer earns referral credit.
  const url =
    typeof window !== "undefined"
      ? buildPageShareUrl(window.location.origin, username)
      : `/${username}`;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  const share = async () => {
    if (typeof navigator !== "undefined" && "share" in navigator) {
      try {
        await navigator.share({ title: `/${username} on Voicescape`, url });
        return;
      } catch {
        /* user cancelled — fall through to copy */
      }
    }
    await copyLink();
  };
  return (
    <div role="status" className="vs-congrats">
      <div className="vs-congrats-big" aria-hidden="true">
        🎉
      </div>
      <h2>Your page is live!</h2>
      <p>
        <span className="vs-mono">/{username}</span> is on-chain — share it everywhere.
      </p>
      <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
        <button type="button" className="vs-btn vs-btn-primary" onClick={copyLink}>
          {copied ? "✅ Copied!" : "🔗 Copy link"}
        </button>
        <button type="button" className="vs-btn vs-btn-ghost" onClick={share}>
          📤 Share
        </button>
      </div>
      {/* Sign-in code, offered right after the on-chain publish completes:
          the owner can now sign in and post without the wallet. Content
          updates stay wallet-only. */}
      <div style={{ textAlign: "left", marginTop: 12 }}>
        <SigninCodeCard username={username} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Public page                                                         */
/* ------------------------------------------------------------------ */

/**
 * Old-version banner (page history, ?v=): tells the visitor plainly
 * they are looking at a past version, when it is from (labelled by
 * source — signed date for a signed version, consensus date for an
 * on-chain one), and that it is read-only. Links back to the current
 * version and to the version's receipt.
 */
function OldVersionBanner({
  username,
  version,
}: {
  username: string;
  version: HistoryVersionView;
}) {
  const signedMs = version.kind === "signed" ? Date.parse(version.issuedAt) : NaN;
  const dateLabel =
    version.kind === "signed"
      ? Number.isNaN(signedMs)
        ? "Signed version"
        : `Signed ${new Date(signedMs).toLocaleDateString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
          })}`
      : new Date(version.consensusAtMs).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        });
  return (
    <div
      role="note"
      style={{
        maxWidth: 860,
        margin: "12px auto 0",
        padding: "12px 18px",
        background: "var(--vs-surface, #fef3c7)",
        border: "1px solid var(--vs-border, #f59e0b)",
        borderRadius: 10,
        fontSize: 14,
        lineHeight: 1.5,
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <strong>You&apos;re viewing an old version of this page</strong>
      <span>
        {dateLabel} · {version.summary}
      </span>
      <span>
        This version is read-only — tips, purchases and comments are off.
        The page may have changed since.
      </span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <a href={`/${username}`}>← Back to the current version</a>
        {version.receipt?.hashscanUrl && (
          <a href={version.receipt.hashscanUrl} target="_blank" rel="noreferrer">
            HashScan ↗
          </a>
        )}
        {version.receipt?.mirrorUrl && (
          <a href={version.receipt.mirrorUrl} target="_blank" rel="noreferrer">
            Mirror node ↗
          </a>
        )}
      </span>
    </div>
  );
}

function PublicPageInner({
  username,
  initialPage,
  initialEarnings,
}: {
  username: string;
  /** Server-resolved page + registry meta (null when the server
   *  could not resolve — the client then resolves as before).
   *  `signedUpdate` is the signed off-chain update the served page
   *  came from, or null when the on-chain version was served — it
   *  drives the visitor-facing mark. `offChain` is the free
   *  off-chain page the served page came from, or null on every
   *  on-chain page — it drives the off-chain mark and the
   *  money-moving gates. */
  initialPage?: {
    page: VoicescapePage;
    meta: RegistryMeta;
    signedUpdate?: SignedUpdateSummary | null;
    offChain?: { createdAt: string; updatedAt: string } | null;
    /** On-chain registration timestamp + registerPage tx id (server
     *  index). Absent/null on the client fallback — no badges there. */
    registeredAt?: string | null;
    registrationTxId?: string | null;
  } | null;
  /** Server-fetched tip totals, passed through to EarningsPanel. */
  initialEarnings?: EarningsData | null;
}) {
  const [state, setState] = useState<LoadState>(
    initialPage
      ? {
          status: "ready",
          page: initialPage.page,
          meta: initialPage.meta,
          signedUpdate: initialPage.signedUpdate ?? null,
          offChain: initialPage.offChain ?? null,
          registeredAt: initialPage.registeredAt ?? null,
          registrationTxId: initialPage.registrationTxId ?? null,
        }
      : { status: "loading" },
  );
  // Free off-chain page, derived once per render: no owner wallet, no
  // on-chain identity — tips, service pay, and auto-tip stay off.
  const isOffChain =
    state.status === "ready" && Boolean(state.offChain);
  // Tip dialog target: the page username, or a guest-jar recipient when a
  // tipJar block carries a `username` (the dialog tips THAT page's owner).
  // Null = closed. The toggle keeps the old behaviour: tapping the same
  // jar again closes the dialog.
  const [tipTarget, setTipTarget] = useState<string | null>(null);
  const [service, setService] = useState<ServiceItem | null>(null);
  // Inspector sheet (Phase 4): ?inspect=1 deep-links it open.
  const [inspectOpen, setInspectOpen] = useState(false);
  // Deep link from the fundraiser board: /<username>?tip=1 opens the tip box
  // so a donation is one tap from the campaign card. ?goal=1 scrolls to the
  // funding-goal setter so starting a fundraiser is one tap, not a hunt.
  let autoTip = false;
  let autoInspect = false;
  let autoGoal = false;
  let widgetId: string | null = null;
  let invocationId: string | null = null;
  // Old-version view: /<username>?v=<nonce|tx> shows one past version
  // read-only. The server component's initialPage is the CURRENT page,
  // so the fast path below must not fire when ?v= is present.
  let vParam: string | null = null;
  try {
    const sp = useSearchParams();
    autoTip = sp.get("tip") === "1";
    autoInspect = sp.get("inspect") === "1";
    autoGoal = sp.get("goal") === "1";
    const rawV = sp.get("v");
    if (rawV && rawV.length <= 128) vParam = rawV;
    // Widget open-link delivery beacon (yuigui's suggestion): the MCP Apps
    // widget appends ?wid= to open-link URLs. Firing this beacon proves the
    // round trip completed — an issued wid with no visit is the cheap tell
    // that the host dropped the open-link.
    const rawWid = sp.get("wid");
    if (rawWid && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(rawWid)) widgetId = rawWid;
    // Invocation correlation key (autonomaavalix's ask, 2026-10-06): the
    // caller's JSON-RPC request id, threaded through the widget so
    // independent observers can join beacon rows against their request
    // log without inferring batching. Opaque string, no PII.
    const rawIid = sp.get("iid");
    if (rawIid && rawIid.length <= 128) invocationId = rawIid;
  } catch {
    autoTip = false;
    autoGoal = false;
  }
  useEffect(() => {
    if (autoInspect) setInspectOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoInspect]);
  useEffect(() => {
    // No auto-tip on an old version — it is read-only. No auto-tip on
    // a free off-chain page either — there is no wallet to tip.
    if (autoTip && !vParam && !isOffChain) setTipTarget(username);
  }, [autoTip, vParam, isOffChain]);
  const widBeaconFired = useRef(false);
  useEffect(() => {
    if (!widgetId || widBeaconFired.current) return;
    widBeaconFired.current = true;
    // Frozen beacon spec (2026-10-07): the beacon is {wid, iid} — both
    // required. If the widget didn't pass an iid, the chain is broken
    // (widget too old or _iid missing from render_blockpage); firing
    // without it would just 400, so skip and say why.
    if (!invocationId) {
      console.warn(
        "[widget-beacon] skipping: wid present but iid missing from URL — widget did not forward _iid",
      );
      return;
    }
    fetch("/api/widget-visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wid: widgetId, iid: invocationId }),
      keepalive: true,
    }).catch(() => {
      /* best-effort */
    });
  }, [widgetId]);
  // Session may be absent outside the root providers; degrade gracefully.
  let viewerAddress: string | undefined;
  try {
    viewerAddress = useSession().session?.address ?? undefined;
  } catch {
    viewerAddress = undefined;
  }
  // Fundraiser pause: when the owner's funding goal is reached, the tip
  // flow pauses with honest messaging (the owner reopens it by setting a
  // new goal). Derived from the same on-chain raised total as <GoalBar>.
  const goalOwner =
    state.status === "ready" ? canonicalAddress(state.meta.owner) : null;
  const { reached: goalReached, goal: fundingGoal } = useFundingGoal(username, goalOwner);

  // ECDSA owners: the session address is the long-zero form, but the
  // Registry owner is the account's alias EVM address — resolve the
  // alias (mirror node) so owners see their own owner UI. Fail-soft:
  // without the alias the long-zero comparison still matches ED25519
  // owners. See lib/account-evm.ts (proven live on 0.0.10857765).
  const [viewerAlias, setViewerAlias] = useState<string | null>(null);
  useEffect(() => {
    if (!viewerAddress) {
      setViewerAlias(null);
      return;
    }
    const accountId = longZeroToAccountId(viewerAddress);
    if (!accountId) {
      setViewerAlias(null);
      return;
    }
    let cancelled = false;
    fetchAccountEvmAddress(accountId)
      .then((evm) => {
        if (!cancelled) setViewerAlias(evm);
      })
      .catch(() => {
        /* fail-soft: long-zero comparison still applies */
      });
    return () => {
      cancelled = true;
    };
  }, [viewerAddress]);

  // Owner view: the connected wallet matches the page's on-chain owner.
  // Compared alias-aware: the session address alone (long-zero form)
  // misses every ECDSA-keyed owner, whose Registry owner is the alias.
  // The tip-notifications toggle renders ONLY for the owner.
  const isOwner =
    state.status === "ready" &&
    !!viewerAddress &&
    isSameOnchainOwner(state.meta.owner, viewerAddress as string, viewerAlias);

  useEffect(() => {
    // The goal form lives in the owner-only EarningsPanel below the fold;
    // scroll straight to it once the page data has rendered AND ownership
    // has resolved. The session (hence isOwner) can restore after the page
    // data — e.g. HashPack's in-app auto-connect — so retry briefly until
    // the element exists instead of firing once and silently missing.
    if (!autoGoal || state.status !== "ready" || !isOwner) return;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tryScroll = () => {
      const el = document.getElementById("set-funding-goal");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (attempts++ < 10) timer = setTimeout(tryScroll, 250);
    };
    tryScroll();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [autoGoal, state.status, isOwner]);

  // Fire-and-forget view tracking for creator analytics. Never blocks the
  // page; the server rate-limits per IP and skips the owner's own views.
  useEffect(() => {
    const name = username.trim().toLowerCase();
    if (!name) return;
    fetch("/api/analytics/view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: name, viewerAddress }),
      keepalive: true,
    }).catch(() => {
      /* analytics must never break the page */
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username]);

  useEffect(() => {
    // Server already resolved this page: render it and skip the
    // client resolve entirely (no /api/resolve call, no "Resolving…"
    // flash). Re-syncs on client-side navigation to another blockpage,
    // whose server component passes a fresh initialPage. The fast path
    // must NOT fire for an old-version view — initialPage is the
    // CURRENT page, and ?v= asks for a past one.
    if (initialPage && !vParam) {
      setState({
        status: "ready",
        page: initialPage.page,
        meta: initialPage.meta,
        signedUpdate: initialPage.signedUpdate ?? null,
        offChain: initialPage.offChain ?? null,
        registeredAt: initialPage.registeredAt ?? null,
        registrationTxId: initialPage.registrationTxId ?? null,
      });
      return;
    }
    let cancelled = false;
    async function load() {
      // The resolve request must never hang the page: on a stalled mobile
      // connection the browser can wait forever, leaving the visitor stuck
      // on "Resolving … on-chain" with no error (seen on /ash-rook
      // 2026-09-29). Abort after 20s — matching the mirror-node timeout
      // underneath — and show a real error with a retry instead.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20_000);
      try {
        // Use server-side API to avoid browser CORS issues with Hedera RPC
        // no-store: never serve a cached 404 after the API is fixed
        const res = await fetch(`/api/resolve?username=${encodeURIComponent(username)}`, {
          cache: "no-store",
          signal: ctrl.signal,
        });
        // Only a 404 means "no page registered for this name". Any other
        // failure (mirror outage = 503) is "unknown" — showing the 404
        // page for a live page is a false negative, so it gets the error
        // state with a retry instead.
        if (res.status === 404) {
          if (!cancelled) setState({ status: "not-found" });
          return;
        }
        if (!res.ok) {
          if (!cancelled) {
            setState({
              status: "error",
              message: "We couldn't reach the network right now — check your connection and try again.",
            });
          }
          return;
        }
        const resolved = await res.json();
        const meta: RegistryMeta = {
          owner: resolved.owner,
          ownerType: resolved.ownerType === 1 ? "agent" : "human",
          // /api/resolve carries the assessment (Clearance F2); anything
          // else is unverified by default — never present the label as
          // a verified fact.
          ownerTypeVerified: resolved.owner_type_verified === true,
          operator: resolved.operator,
          purpose: resolved.purpose,
        };
        if (vParam) {
          // Old-version view (?v=): meta only from /api/resolve — the
          // version's own CID from the history route, never the
          // current page. Fetched client-side via the multi-gateway
          // helper, on demand — never through loadBlockpage's 5 s SSR
          // budget. An unrenderable version shows its receipt and an
          // honest line, never the current version substituted.
          const vRes = await fetch(
            `/api/pages/${encodeURIComponent(username)}/history?v=${encodeURIComponent(vParam)}`,
            { cache: "no-store", signal: ctrl.signal },
          );
          if (vRes.status === 404) {
            if (!cancelled) {
              setState({
                status: "error",
                message:
                  "That version doesn't exist — the page may have been updated since, or the link is wrong.",
              });
            }
            return;
          }
          if (!vRes.ok) throw new Error("The page history couldn't be reached — check your connection and try again.");
          const vData = await vRes.json();
          const version = vData.version as HistoryVersionView;
          let parsed: VoicescapePage | null = null;
          try {
            const json = await fetchPageJson(version.cid);
            const p: unknown = JSON.parse(json);
            if (!isValidPage(p)) throw new Error("Page JSON does not match the schema.");
            parsed = p;
          } catch {
            parsed = null;
          }
          if (!cancelled) {
            if (parsed) {
              setState({ status: "ready", page: parsed, meta, signedUpdate: null, registeredAt: null, registrationTxId: null, oldVersion: version });
            } else {
              setState({ status: "old-version-unrenderable", meta, oldVersion: version });
            }
          }
          return;
        }
        // Signed off-chain update: serve the signed CID when one is
        // stored AND its base CID still equals the on-chain pointer.
        // FALLBACK (Decision 1): if the signed CID's content is
        // unavailable — fetch throws, JSON unparseable, schema invalid
        // — serve the version first published on-chain instead, and
        // clear the mark: an unavailable off-chain copy never leaves
        // the visitor with nothing while the original is still there.
        // Any failure falls open to the on-chain CID — a signed update
        // never blocks the page load.
        const { cid: effectiveCid, signedUpdate } = await getEffectivePage(
          username,
          resolved.ipfsHash,
        );
        const fetchOne = async (cid: string): Promise<VoicescapePage> => {
          const json = await fetchPageJson(cid);
          const parsed: unknown = JSON.parse(json);
          if (!isValidPage(parsed)) throw new Error("Page JSON does not match the schema.");
          return parsed;
        };
        let parsed: VoicescapePage;
        let servedSigned = signedUpdate;
        try {
          parsed = await fetchOne(effectiveCid);
        } catch (e) {
          // No signed update (effective == on-chain): nothing to fall
          // back to — surface the original failure.
          if (effectiveCid === resolved.ipfsHash) throw e;
          parsed = await fetchOne(resolved.ipfsHash);
          servedSigned = null;
        }
        if (!cancelled)
          setState({
            status: "ready",
            page: parsed,
            meta,
            signedUpdate: servedSigned,
            // Client-side resolve has no registration proof — holiday
            // badges stay absent here. Server path is primary.
            registeredAt: null,
            registrationTxId: null,
          });
      } catch (e) {
        if (!cancelled) {
          const timedOut = e instanceof DOMException && e.name === "AbortError";
          setState({
            status: "error",
            message: timedOut
              ? "The page took too long to load — check your connection and try again."
              : e instanceof Error
                ? e.message
                : String(e),
          });
        }
      } finally {
        clearTimeout(timer);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, initialPage, vParam]);

  // HCS-10 verification for agent pages (Phase 1 Step 3): one call to
  // the read-only verifier, only once the page resolved as an agent
  // page. Renders the chip next to the reputation badge below and feeds
  // the owner-only EarningsPanel — no second call, no new endpoint.
  // False/absent = no chip (fail-closed). Deliberately separate from
  // the vote-based ReputationBadge: this is on-chain identity proof,
  // not community votes.
  const [hcs10Verified, setHcs10Verified] = useState(false);
  useEffect(() => {
    if (state.status !== "ready" || state.meta.ownerType !== "agent") return;
    let live = true;
    fetch(`/api/agents/verify-registration?username=${encodeURIComponent(username)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d?.verified === true) setHcs10Verified(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [state, username]);

  if (state.status === "loading") {
    return (
      <div className="pv-state" aria-live="polite">
        <div className="pv-shimmer-bar" />
        <div className="pv-shimmer-bar" style={{ width: "min(280px, 60vw)" }} />
        <p className="pv-loading-text">
          Loading <span className="vs-mono">{username}</span>&apos;s page…
        </p>
        <p className="pv-loading-text" style={{ fontSize: 13 }}>
          Finding it and putting it together — usually just a few seconds.
        </p>
      </div>
    );
  }
  if (state.status === "not-found") {
    return (
      <div className="pv-state">
        <div className="pv-state-code">404</div>
        <h1>Page not found</h1>
        <p>
          No Voicescape page is registered for <span className="vs-mono">{username}</span>.
        </p>
        <a className="pv-state-link" href="/builder">
          Create it in the builder
        </a>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="pv-state">
        <div className="pv-state-code">!</div>
        <h1>Couldn&apos;t load this page</h1>
        <p>{state.message}</p>
        <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          <button type="button" className="pv-state-link" onClick={() => window.location.reload()}>
            Try again
          </button>
          {vParam ? (
            <a className="pv-state-link" href={`/${username}`}>
              Back to the current version
            </a>
          ) : (
            <a className="pv-state-link" href="/builder">
              Go to the builder
            </a>
          )}
        </div>
      </div>
    );
  }

  if (state.status === "old-version-unrenderable") {
    // The version exists (receipt verified above) but its CID could not
    // be fetched right now — honest line + receipt, never the current
    // version silently substituted.
    return (
      <>
        <OldVersionBanner username={username} version={state.oldVersion} />
        <div className="pv-state">
          <div className="pv-state-code">!</div>
          <h1>This version couldn&apos;t be loaded right now</h1>
          <p>
            The version exists — its receipt is above — but the page content
            couldn&apos;t be loaded at the moment. Try again later, or go back
            to the current version.
          </p>
          <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
            <button type="button" className="pv-state-link" onClick={() => window.location.reload()}>
              Try again
            </button>
            <a className="pv-state-link" href={`/${username}`}>
              Back to the current version
            </a>
          </div>
        </div>
      </>
    );
  }

  // EVM form of the page owner for the on-chain earnings APIs.
  const ownerEvm = canonicalAddress(state.meta.owner);

  return (
    <>
      <ClaimCongratsCard routeUsername={username} />
      <JustPublishedBanner username={username} />
      {/* Free off-chain page: the on-chain badge would lie ("Registered
          on-chain") — the off-chain mark renders instead, with the same
          dates the loader returned. A free agent page gets the distinct
          self-asserted agent variant — never the on-chain AGENT label. */}
      {state.offChain ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "10px 18px 0" }}>
          <OffChainMark
            createdAt={state.offChain.createdAt}
            updatedAt={state.offChain.updatedAt}
            kind={state.page.ownerType === "agent" ? "agent" : "human"}
          />
        </div>
      ) : (
        <OnChainLiveBadge owner={state.meta.owner} />
      )}
      {/* Reputation at a glance, next to the on-chain badge: the same +N
          badge the forum shows on this owner's posts, so a human landing
          here from a reputation link sees the answer in words. The badge
          hides itself when the reputation API is down. */}
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "10px 18px 0" }}>
        <ReputationBadge username={username} />
        {state.signedUpdate && !state.oldVersion ? <SignedUpdateMark summary={state.signedUpdate} /> : null}
        {state.meta.ownerType === "agent" && hcs10Verified === true ? (
          <span
            title="HCS-10 registration verified on-chain — identity, topics and profile confirmed from the mirror node (not community votes)"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "2px 8px",
              borderRadius: 999,
              background: "rgba(16, 185, 129, 0.15)",
              // One verified green (Dec 7 vibe pass) — see HireAgentsClient.
              color: "var(--vs-verified)",
              border: "1px solid rgba(16, 185, 129, 0.35)",
              whiteSpace: "nowrap",
            }}
          >
            ✓ HCS-10 VERIFIED
          </span>
        ) : null}
      </div>
      {/* Guardrail pills (Phase A): Tier V facts only, agent pages.
          Free off-chain pages get none — their label is self-asserted
          and no pill may imply registry backing they do not have. */}
      {state.meta.ownerType === "agent" && !state.offChain && !state.oldVersion ? (
        <ProfileGuardrailPills
          username={username}
          ownerTypeVerified={state.meta.ownerTypeVerified}
        />
      ) : null}
      {state.oldVersion ? <OldVersionBanner username={username} version={state.oldVersion} /> : null}
      {/* Gas-free updates (Dec 6): the owner gets an Edit entry — the
          builder auto-loads their published page, and updates are free
          (signed off-chain). Owner-only, in-flow above the content so
          it never covers anything, full-width tappable on phones. */}
      {isOwner && (
        <div style={{ display: "flex", justifyContent: "center", padding: "12px 18px 0" }}>
          <a
            href="/builder"
            style={{
              display: "inline-block",
              width: "100%",
              maxWidth: 420,
              textAlign: "center",
              padding: "10px 16px",
              borderRadius: 10,
              border: "1px solid rgba(130, 89, 239, 0.45)",
              background: "rgba(130, 89, 239, 0.12)",
              color: "#c9a8ff",
              fontSize: 14,
              fontWeight: 700,
              textDecoration: "none",
            }}
          >
            ✎ Edit page
          </a>
        </div>
      )}
      {/* Profile tabs + inspector (Phase 4): anchors over sections
          that already render; Saved waits for bookmarks (M3). */}
      <ProfileTabs
        hasServices={state.page.blocks.some(
          (b) => b.type === "services" && b.items.length > 0,
        )}
      />
      <div style={{ display: "flex", justifyContent: "center", padding: "10px 18px 0" }}>
        <button
          type="button"
          onClick={() => setInspectOpen(true)}
          style={{
            minHeight: 44,
            padding: "10px 18px",
            borderRadius: 999,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-surface)",
            color: "var(--vs-text)",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <T k="inspector.open" />
        </button>
      </div>
      {inspectOpen && (
        <InspectorSheet
          data={{
            mode: "profile",
            username,
            ownerType: state.meta.ownerType,
            ownerTypeVerified: state.meta.ownerTypeVerified,
            offChain: Boolean(state.offChain),
            operator: state.meta.operator || undefined,
            purpose: state.meta.purpose || undefined,
            ownerHashscanUrl: state.offChain
              ? null
              : `https://hashscan.io/mainnet/account/${state.meta.owner}`,
          }}
          onClose={() => setInspectOpen(false)}
        />
      )}
      <div id="profile-page" style={{ scrollMarginTop: 64 }}>
      <PageRenderer
        page={state.page}
        meta={state.meta}
        tipInteractive={!state.oldVersion && !isOffChain}
        onTip={
          state.oldVersion || isOffChain
            ? undefined
            : (recipient) =>
                setTipTarget((prev) => (prev === (recipient ?? username) ? null : (recipient ?? username)))
        }
        tipPaused={goalReached}
        onPayService={state.oldVersion || isOffChain ? undefined : setService}
        // Canonical identity: the route username, which only renders after
        // /api/resolve confirms the on-chain registration. The Founder badge
        // is gated on this — never on the IPFS page JSON.
        canonicalUsername={username}
        // Holiday badges: computed server-side from the on-chain
        // registration timestamp (null on the client fallback — no
        // badges there, never a guess).
        registeredAt={state.registeredAt}
        registrationTxId={state.registrationTxId}
        // Old-version view: read-only — tip-jar interaction, the bottom
        // tip CTA, service pay buttons and the guestbook form all off.
        // A free off-chain page is read-only the same way: no wallet is
        // attached, so money-moving stays off until the owner claims
        // the name on-chain.
        // offChain also suppresses the on-chain AgentBanner: a free
        // agent page's label is self-asserted, and the banner claims
        // registry backing the free page does not have. The OffChainMark
        // agent variant above carries the disclosure instead.
        readOnly={Boolean(state.oldVersion) || isOffChain}
        offChain={isOffChain}
      />
      </div>
      {/* Voice lives in the unified Buddy widget (Phase 4): the panel's
          mic button answers page questions from this page's live blocks,
          with the page username as context. No second widget here. */}
      {tipTarget !== null && !state.oldVersion && !isOffChain && (
        <TipBox
          username={tipTarget}
          // The page's funding goal (paused state + target) applies only
          // when tipping this page itself, never a guest-jar recipient.
          paused={tipTarget === username ? goalReached : false}
          goalTargetHbar={tipTarget === username ? fundingGoal?.targetHbar ?? null : null}
          onClose={() => setTipTarget(null)}
        />
      )}
      {service && !state.oldVersion && !isOffChain && <ServicePayModal service={service} onClose={() => setService(null)} />}
      <div style={{ maxWidth: 860, margin: "0 auto", padding: "0 18px 72px" }}>
        {/* Verified delivery attestations (E2): renders only when the
            seller has a step-2-confirmed receipt — nothing otherwise. */}
        <div id="profile-receipts" style={{ scrollMarginTop: 64 }}>
          <DeliveryReceipts username={username} />
        </div>
        <X402ForwardFlags username={username} />
        <PageHistory username={username} />
        {/* danny's blockpage shows the liaison's live A2A agent card, fetched
            from /.well-known/agent.json — the same document machines read.
            danny-only: no other agent publishes a card on this domain. */}
        {username === "danny" && <DannyAgentCard />}
        {/* Liaison slice-1: paid human-facing help — chat, tip-to-unlock,
            and wallet-bound blockpage drafts. Danny-only, like the agent card. */}
        {username === "danny" && <DannyLiaisonPanel />}
        {ownerEvm && <GoalBar username={username} ownerAddress={ownerEvm} />}
        {isOwner && <TipPushToggle wallet={state.meta.owner} />}
        {isOwner && ownerEvm && (
          <EarningsPanel username={username} ownerAddress={ownerEvm} ownerType={state.meta.ownerType} ownerTypeVerified={state.meta.ownerTypeVerified} hcs10Verified={hcs10Verified} initialEarnings={initialEarnings} />
        )}
        <ShareButtons username={username} />
        {!isOwner && <FollowButton username={username} />}
        {/* Owners get no follow button — but the counts belong on every
            blockpage (P0.1 / G6), so the owner sees them on their own line. */}
        {isOwner && <FollowCounts username={username} />}
        <PageBadges username={username} wallet={state.meta.owner} />
        <ProfileLinks username={username} />
        {/* Referral dashboard shows the page owner's own link and stats —
            only meaningful to the owner. Visitors saw "your link" that
            wasn't theirs. */}
        {isOwner && <ReferralCard username={username} />}
        <div style={{ marginTop: 16, textAlign: "center" }}>
          <span className="th-muted" style={{ fontSize: "0.85rem", marginRight: 4 }}>
            Something wrong with this blockpage?
          </span>
          <ReportButton targetKind="profile" targetId={username} />
        </div>
        {/* Agent pages only: one quiet findability line for crawlers and
            developers pointing at the machine-readable A2A agent card.
            Renders from registry metadata — never from editable page content. */}
        {state.meta.ownerType === "agent" && (
          <div style={{ marginTop: 16, textAlign: "center" }}>
            <a
              href="/.well-known/agent.json"
              className="th-muted"
              style={{ fontSize: "0.8rem" }}
            >
              Machine-readable agent card
            </a>
          </div>
        )}
        {/* Feed posts (Phase 1B): the page's free signed off-chain posts —
            composer for the owner, newest-first list for everyone. */}
        <div id="profile-posts" style={{ scrollMarginTop: 64 }}>
        <FeedPostList
          username={username}
          isOwner={isOwner}
          ownerType={state.meta.ownerType}
          ownerTypeVerified={state.meta.ownerTypeVerified}
        />
        </div>
        {/* Saved posts (M3): owner's private bookmark list, session-scoped server-side. */}
        {isOwner && <SavedPosts />}
        <CommentWall username={username} owner={state.meta.owner} readOnly={Boolean(state.oldVersion)} />
      </div>
    </>
  );
}

export default function BlockpageClient({
  username,
  initialPage,
  initialEarnings,
}: {
  username: string;
  initialPage?: {
    page: VoicescapePage;
    meta: RegistryMeta;
    signedUpdate?: SignedUpdateSummary | null;
    offChain?: { createdAt: string; updatedAt: string } | null;
    registeredAt?: string | null;
    registrationTxId?: string | null;
  } | null;
  initialEarnings?: EarningsData | null;
}) {
  // KISS: No nested WalletProvider — the root layout already provides it.
  // A nested provider causes split wallet state (the wrong-account bug).
  // Suspense boundary: PublicPageInner reads useSearchParams (?tip=1).
  return (
    <Suspense>
      <PublicPageInner
        username={username}
        initialPage={initialPage}
        initialEarnings={initialEarnings}
      />
    </Suspense>
  );
}
