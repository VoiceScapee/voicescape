"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Block } from "@/lib/schema";
import {
  hbarLegOf,
  readWantNext,
  tradeFeeTinybars,
  tradeScheduleMemo,
  validateTradeLeg,
  type TradeLeg,
} from "@/lib/trade";
import {
  associateToken,
  buildTradeTransfer,
  createTradeSchedule,
  isTokenAssociated,
  signTradeSchedule,
  waitForScheduleExecution,
} from "@/lib/trade-settlement";
import { formatTokenAmount, getTokenMeta, getWalletTokens, parseTokenAmount, type WalletToken } from "@/lib/swap";
import { getActiveChain } from "@/lib/chains";
import { getHederaPairing, useWallet } from "@/lib/wallet";
import { useSession } from "@/lib/session";
import type { TradeAccept } from "@/lib/server/trade-accepts";

type WantNextBlockT = Extract<Block, { type: "want-next" }>;

/** The four fields, rendered as plain labeled rows — the field is a note, not a form. */
function FieldRows({ block }: { block: WantNextBlockT }) {
  const read = readWantNext([block]);
  if (read.status === "unknown") {
    return (
      <p className="pv-trade-note">
        This page has no live &ldquo;What I want next&rdquo; right now — ask the owner what
        they&rsquo;re after.
      </p>
    );
  }
  const field = read.field;
  const notWantStated =
    read.status === "current" ? read.notWantStated : field.notWant.trim() !== "";
  return (
    <div className="pv-trade-fields">
      <div className="pv-trade-field">
        <span className="pv-trade-label">Wants</span>
        <span>{field.want}</span>
      </div>
      <div className="pv-trade-field">
        <span className="pv-trade-label">Offers in return</span>
        <span>{field.offer}</span>
      </div>
      <div className="pv-trade-field">
        <span className="pv-trade-label">Good until</span>
        <span>{field.validUntil}</span>
      </div>
      <div className="pv-trade-field">
        <span className="pv-trade-label">Doesn&rsquo;t want</span>
        <span>{notWantStated ? field.notWant : "No exclusions stated."}</span>
      </div>
      {read.status === "stale" && (
        <p className="pv-trade-note pv-trade-stale">
          This offer expired on {read.expiredOn} — ask the owner what they want now.
          Expired offers can&rsquo;t be traded.
        </p>
      )}
    </div>
  );
}

function legLabel(leg: TradeLeg, symbols: Record<string, string>): string {
  if (leg.asset.kind === "hbar") return `${formatTokenAmount(BigInt(leg.amount), 8)} HBAR`;
  const symbol = symbols[leg.asset.tokenId] ?? leg.asset.tokenId;
  return `${leg.amount} ${symbol}`;
}

function hashscanTx(txId: string): string {
  return `${getActiveChain().blockExplorer}/transaction/${txId}`;
}

function hashscanSchedule(scheduleId: string): string {
  return `${getActiveChain().blockExplorer}/schedule/${scheduleId}`;
}

/**
 * The "What I want next" block on a blockpage: the four fields, a
 * "Propose a trade" fill flow for visitors, and the maker's pending
 * trades with a Sign button.
 *
 * Settlement is one scheduled transaction carrying both legs (+ the
 * 2% HBAR-leg fee to the treasury in the same tx). Nothing moves
 * until BOTH sides sign in their own wallets — the dapp never holds
 * funds, never sees keys. Cancel is free: an unsigned schedule
 * simply never executes.
 */
export default function WantNextBlock({
  block,
  pageUsername,
  preview,
}: {
  block: WantNextBlockT;
  pageUsername: string;
  preview?: boolean;
}) {
  const read = readWantNext([block]);
  const live = read.status === "current";
  const { authHeader, account, isAuthenticated, signIn } = useSession();
  const { account: walletAccount } = useWallet();

  const [ownerAccount, setOwnerAccount] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [heldTokens, setHeldTokens] = useState<WalletToken[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);

  // Fill form: "you send" is what the taker gives (the maker receives
  // it), "you receive" is what the maker gives (the taker receives it).
  const [sendAsset, setSendAsset] = useState<string>("hbar");
  const [sendAmount, setSendAmount] = useState("");
  const [recvAsset, setRecvAsset] = useState<string>("hbar");
  const [recvTokenId, setRecvTokenId] = useState("");
  const [recvMeta, setRecvMeta] = useState<{ symbol: string; decimals: number } | null>(null);
  const [recvAmount, setRecvAmount] = useState("");

  const [step, setStep] = useState<
    "idle" | "associating" | "creating" | "scheduling" | "waiting" | "done" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [accept, setAccept] = useState<TradeAccept | null>(null);
  const [executedTxId, setExecutedTxId] = useState<string | null>(null);

  // Maker's pending trades.
  const [pending, setPending] = useState<TradeAccept[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [signingId, setSigningId] = useState<string | null>(null);
  const [signedReceipts, setSignedReceipts] = useState<Record<string, string>>({});

  const chain = getActiveChain();
  const symbols = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of heldTokens) map[t.tokenId] = t.symbol;
    if (recvMeta) map[recvTokenId] = recvMeta.symbol;
    return map;
  }, [heldTokens, recvMeta, recvTokenId]);

  // The owner's account id (public info) — decides maker vs visitor.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/trades/owner?username=${encodeURIComponent(pageUsername)}`);
        if (!res.ok) return;
        const json = (await res.json()) as { owner_account?: string | null };
        if (!cancelled && typeof json.owner_account === "string") {
          setOwnerAccount(json.owner_account);
        }
      } catch {
        /* owner unknown — visitor flow only */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pageUsername]);

  useEffect(() => {
    const mine = account ?? walletAccount;
    setIsOwner(!!ownerAccount && !!mine && mine.toLowerCase() === ownerAccount.toLowerCase());
  }, [ownerAccount, account, walletAccount]);

  // Pending trades for the maker, refreshed when the owner view opens.
  // The route takes the page USERNAME (?maker=<username>) — the
  // owner's account id is not a page and does not resolve (503).
  const refreshPending = useCallback(async () => {
    if (!pageUsername) return;
    setPendingLoading(true);
    try {
      const res = await fetch(
        `/api/trades/accept?maker=${encodeURIComponent(pageUsername)}`,
        { headers: authHeader(), cache: "no-store" },
      );
      if (!res.ok) return;
      const json = (await res.json()) as { accepts?: TradeAccept[] };
      setPending(Array.isArray(json.accepts) ? json.accepts : []);
    } catch {
      /* pending list is best-effort — the page still renders */
    } finally {
      setPendingLoading(false);
    }
  }, [pageUsername, authHeader]);

  useEffect(() => {
    if (isOwner) void refreshPending();
  }, [isOwner, refreshPending]);

  // Token decimals for the receive leg (a token the visitor may not hold).
  useEffect(() => {
    if (recvAsset !== "token" || !/^0\.0\.\d+$/.test(recvTokenId.trim())) {
      setRecvMeta(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const meta = await getTokenMeta(chain, recvTokenId.trim());
      if (!cancelled) setRecvMeta(meta);
    })();
    return () => {
      cancelled = true;
    };
  }, [recvAsset, recvTokenId, chain]);

  const openForm = useCallback(async () => {
    if (!isAuthenticated) {
      try {
        await signIn();
      } catch {
        setError("Sign in first — the trade is signed in your wallet.");
        return;
      }
    }
    setShowForm(true);
    const mine = account ?? walletAccount;
    if (mine && heldTokens.length === 0) {
      setTokensLoading(true);
      try {
        setHeldTokens(await getWalletTokens(chain, mine));
      } catch {
        /* token list is a convenience — HBAR still works */
      } finally {
        setTokensLoading(false);
      }
    }
  }, [isAuthenticated, signIn, account, walletAccount, heldTokens.length, chain]);

  // Build the two legs from the form. Null when the form is incomplete.
  const legs = useMemo((): { makerLeg: TradeLeg; takerLeg: TradeLeg } | null => {
    // Maker gives "you receive"; taker gives "you send".
    const recvBase =
      recvAsset === "hbar"
        ? parseTokenAmount(recvAmount, 8)
        : recvMeta
          ? parseTokenAmount(recvAmount, recvMeta.decimals)
          : null;
    const sendToken = heldTokens.find((t) => t.tokenId === sendAsset);
    const sendBase =
      sendAsset === "hbar"
        ? parseTokenAmount(sendAmount, 8)
        : sendToken
          ? parseTokenAmount(sendAmount, sendToken.decimals)
          : null;
    if (recvBase === null || sendBase === null) return null;
    const makerLeg: TradeLeg = {
      asset: recvAsset === "hbar" ? { kind: "hbar" } : { kind: "token", tokenId: recvTokenId.trim() },
      amount: recvBase.toString(),
    };
    const takerLeg: TradeLeg = {
      asset: sendAsset === "hbar" ? { kind: "hbar" } : { kind: "token", tokenId: sendAsset },
      amount: sendBase.toString(),
    };
    if (validateTradeLeg(makerLeg) || validateTradeLeg(takerLeg)) return null;
    return { makerLeg, takerLeg };
  }, [recvAsset, recvAmount, recvMeta, recvTokenId, sendAsset, sendAmount, heldTokens]);

  const feeTinybars = useMemo(() => {
    if (!legs) return null;
    const hbar = hbarLegOf(legs.makerLeg, legs.takerLeg);
    return hbar ? tradeFeeTinybars(hbar.amountTinybars) : 0n;
  }, [legs]);

  const proposeTrade = useCallback(async () => {
    if (!legs || feeTinybars === null) return;
    setError(null);
    const mine = account ?? walletAccount;
    if (!mine) {
      setError("Connect your wallet first.");
      return;
    }
    const pairing = getHederaPairing();
    if (!pairing) {
      try {
        await signIn();
      } catch {
        setError("Connect your wallet first — the trade is signed there.");
        return;
      }
    }
    const connector = getHederaPairing()?.hc;
    if (!connector) {
      setError("Could not reach your wallet — try connecting again.");
      return;
    }
    // The taker must be associated with any token they RECEIVE.
    const recvToken = legs.makerLeg.asset.kind === "token" ? legs.makerLeg.asset.tokenId : null;
    if (recvToken) {
      setStep("associating");
      let associated = false;
      try {
        associated = await isTokenAssociated(mine, recvToken);
      } catch {
        associated = false;
      }
      if (!associated) {
        try {
          await associateToken(connector, mine, recvToken);
        } catch (e) {
          setError(
            e instanceof Error
              ? `Could not associate ${recvToken} in your wallet: ${e.message}`
              : `Could not associate ${recvToken} in your wallet.`,
          );
          setStep("error");
          return;
        }
      }
    }

    setStep("creating");
    let created: TradeAccept;
    try {
      const res = await fetch("/api/trades/accept", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeader() },
        body: JSON.stringify({
          offerUsername: pageUsername,
          takerAccount: mine,
          takerUsername: null,
          makerLeg: legs.makerLeg,
          takerLeg: legs.takerLeg,
          feeTinybars: feeTinybars.toString(),
        }),
      });
      const json = (await res.json().catch(() => null)) as { accept?: TradeAccept; error?: string } | null;
      if (!res.ok || !json?.accept) {
        throw new Error(typeof json?.error === "string" ? json.error : "The trade could not be created.");
      }
      created = json.accept;
      setAccept(created);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The trade could not be created.");
      setStep("error");
      return;
    }

    // The taker creates the schedule and signs it in their wallet. The
    // maker signs later — nothing moves until both have signed.
    setStep("scheduling");
    try {
      const transfer = buildTradeTransfer(
        {
          makerAccount: created.makerAccount,
          takerAccount: created.takerAccount,
          makerLeg: created.makerLeg,
          takerLeg: created.takerLeg,
        },
        tradeScheduleMemo(created.id),
      );
      const { scheduleCreateTxId, scheduleId } = await createTradeSchedule(
        connector,
        created.takerAccount,
        transfer,
        created.id,
      );
      const res = await fetch(`/api/trades/accept/${encodeURIComponent(created.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...authHeader() },
        body: JSON.stringify({ scheduleId, scheduleCreateTxId }),
      });
      const json = (await res.json().catch(() => null)) as { accept?: TradeAccept } | null;
      const withSchedule: TradeAccept = json?.accept ?? {
        ...created,
        scheduleId,
        scheduleCreateTxId,
      };
      setAccept(withSchedule);
      setStep("waiting");
      // Watch for the maker's signature: once executed, record the
      // private receipt (either party may — the receipt names no
      // counterparty publicly).
      const txId = await waitForScheduleExecution(scheduleId).catch(() => null);
      if (txId) {
        setExecutedTxId(txId);
        try {
          await fetch("/api/trades/receipt", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeader() },
            body: JSON.stringify({ acceptId: created.id, executedTxId: txId }),
          });
        } catch {
          /* receipt is best-effort — the executed tx is the proof */
        }
        setStep("done");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The schedule could not be created in your wallet.");
      setStep("error");
    }
  }, [legs, feeTinybars, account, walletAccount, signIn, authHeader, pageUsername]);

  const signAccept = useCallback(
    async (a: TradeAccept) => {
      if (!a.scheduleId) return;
      setSigningId(a.id);
      setError(null);
      const pairing = getHederaPairing();
      if (!pairing) {
        setError("Connect your wallet first — the trade is signed there.");
        setSigningId(null);
        return;
      }
      // The maker must be associated with any token they RECEIVE.
      const recvToken = a.takerLeg.asset.kind === "token" ? a.takerLeg.asset.tokenId : null;
      const mine = account ?? walletAccount;
      if (recvToken && mine) {
        let associated = false;
        try {
          associated = await isTokenAssociated(mine, recvToken);
        } catch {
          associated = false;
        }
        if (!associated) {
          try {
            await associateToken(pairing.hc, mine, recvToken);
          } catch (e) {
            setError(
              e instanceof Error
                ? `Could not associate ${recvToken} in your wallet: ${e.message}`
                : `Could not associate ${recvToken} in your wallet.`,
            );
            setSigningId(null);
            return;
          }
        }
      }
      try {
        await signTradeSchedule(pairing.hc, mine ?? a.makerAccount, a.scheduleId);
        const txId = await waitForScheduleExecution(a.scheduleId);
        setSignedReceipts((prev) => ({ ...prev, [a.id]: txId }));
        try {
          await fetch("/api/trades/receipt", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeader() },
            body: JSON.stringify({ acceptId: a.id, executedTxId: txId }),
          });
        } catch {
          /* receipt is best-effort — the executed tx is the proof */
        }
        await refreshPending();
      } catch (e) {
        setError(e instanceof Error ? e.message : "The trade could not be signed.");
      } finally {
        setSigningId(null);
      }
    },
    [account, walletAccount, authHeader, refreshPending],
  );

  const cancelAccept = useCallback(
    async (a: TradeAccept) => {
      try {
        await fetch(`/api/trades/accept/${encodeURIComponent(a.id)}`, {
          method: "DELETE",
          headers: authHeader(),
        });
        await refreshPending();
      } catch {
        /* cancel is best-effort — an unsigned schedule never executes */
      }
    },
    [authHeader, refreshPending],
  );

  if (preview) {
    return (
      <section className="pv-block pv-trade">
        <h2 className="pv-block-title">What I want next</h2>
        <FieldRows block={block} />
      </section>
    );
  }

  return (
    <section className="pv-block pv-trade">
      <h2 className="pv-block-title">What I want next</h2>
      <FieldRows block={block} />

      {isOwner ? (
        <div className="pv-trade-maker">
          <p className="pv-trade-note">This is your offer. Trades proposed on it show up here.</p>
          {pendingLoading ? (
            <p className="pv-trade-note">Loading proposed trades…</p>
          ) : pending.length === 0 ? (
            <p className="pv-trade-note">No proposed trades yet.</p>
          ) : (
            <ul className="pv-trade-pending">
              {pending.map((a) => (
                <li key={a.id} className="pv-trade-pending-item">
                  <div>
                    <div>
                      You send {legLabel(a.makerLeg, symbols)} · you receive{" "}
                      {legLabel(a.takerLeg, symbols)}
                    </div>
                    <div className="pv-trade-note">
                      From {a.takerAccount}
                      {a.feeTinybars !== "0" &&
                        ` · fee ${formatTokenAmount(BigInt(a.feeTinybars), 8)} HBAR to the treasury`}
                      {a.scheduleId ? ` · schedule ${a.scheduleId}` : " · no schedule yet"}
                    </div>
                  </div>
                  <div className="pv-trade-actions">
                    {a.scheduleId && (
                      <button
                        type="button"
                        className="pv-btn pv-btn-primary"
                        disabled={signingId === a.id}
                        onClick={() => void signAccept(a)}
                      >
                        {signingId === a.id ? "Signing…" : "Sign & complete"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="pv-btn"
                      onClick={() => void cancelAccept(a)}
                    >
                      Decline
                    </button>
                  </div>
                  {signedReceipts[a.id] && (
                    <p className="pv-trade-note">
                      Completed —{" "}
                      <a href={hashscanTx(signedReceipts[a.id])} target="_blank" rel="noreferrer">
                        view the executed trade on HashScan
                      </a>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        live && (
          <div className="pv-trade-visitor">
            {!showForm && step !== "waiting" && step !== "done" && (
              <button type="button" className="pv-btn pv-btn-primary" onClick={() => void openForm()}>
                Propose a trade
              </button>
            )}
            {showForm && step !== "waiting" && step !== "done" && (
              <div className="pv-trade-form">
                <p className="pv-trade-note">
                  You name the exact numbers — both sides check them in their own wallet
                  before signing. Nothing moves until both of you have signed.
                </p>
                <label className="pv-trade-row">
                  <span>You send</span>
                  <select
                    value={sendAsset}
                    onChange={(e) => setSendAsset(e.target.value)}
                    aria-label="Asset you send"
                  >
                    <option value="hbar">HBAR</option>
                    {heldTokens.map((t) => (
                      <option key={t.tokenId} value={t.tokenId}>
                        {t.symbol} ({t.tokenId})
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={sendAmount}
                    onChange={(e) => setSendAmount(e.target.value)}
                    placeholder="Amount"
                    aria-label="Amount you send"
                  />
                </label>
                {tokensLoading && <p className="pv-trade-note">Loading your tokens…</p>}
                <label className="pv-trade-row">
                  <span>You receive</span>
                  <select
                    value={recvAsset}
                    onChange={(e) => setRecvAsset(e.target.value)}
                    aria-label="Asset you receive"
                  >
                    <option value="hbar">HBAR</option>
                    <option value="token">Token</option>
                  </select>
                  {recvAsset === "token" && (
                    <input
                      type="text"
                      value={recvTokenId}
                      onChange={(e) => setRecvTokenId(e.target.value)}
                      placeholder="Token id, e.g. 0.0.123456"
                      aria-label="Token id you receive"
                    />
                  )}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={recvAmount}
                    onChange={(e) => setRecvAmount(e.target.value)}
                    placeholder="Amount"
                    aria-label="Amount you receive"
                  />
                </label>
                {recvAsset === "token" && recvTokenId && !recvMeta && (
                  <p className="pv-trade-note">That token id isn&rsquo;t known — check it and try again.</p>
                )}
                {recvAsset === "token" && recvMeta && (
                  <p className="pv-trade-note">
                    {recvMeta.symbol} · {recvMeta.decimals} decimals
                  </p>
                )}
                {legs && feeTinybars !== null && (
                  <p className="pv-trade-note">
                    Fee:{" "}
                    {feeTinybars === 0n
                      ? "none — token-for-token trades are free"
                      : `${formatTokenAmount(feeTinybars, 8)} HBAR (2% of the HBAR leg) to the treasury`}
                  </p>
                )}
                <div className="pv-trade-actions">
                  <button
                    type="button"
                    className="pv-btn pv-btn-primary"
                    disabled={!legs || step === "creating" || step === "scheduling" || step === "associating"}
                    onClick={() => void proposeTrade()}
                  >
                    {step === "associating"
                      ? "Associating token…"
                      : step === "creating"
                        ? "Creating trade…"
                        : step === "scheduling"
                          ? "Sign in your wallet…"
                          : "Create trade & sign"}
                  </button>
                  <button type="button" className="pv-btn" onClick={() => setShowForm(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {step === "waiting" && accept && (
              <div className="pv-trade-waiting">
                <p>
                  Trade created — waiting for {pageUsername} to sign. Nothing has moved yet.
                </p>
                {accept.scheduleCreateTxId && (
                  <p className="pv-trade-note">
                    <a href={hashscanTx(accept.scheduleCreateTxId)} target="_blank" rel="noreferrer">
                      View the schedule on HashScan
                    </a>
                    {accept.scheduleId && (
                      <>
                        {" · "}
                        <a href={hashscanSchedule(accept.scheduleId)} target="_blank" rel="noreferrer">
                          schedule {accept.scheduleId}
                        </a>
                      </>
                    )}
                  </p>
                )}
                <p className="pv-trade-note">
                  If they don&rsquo;t sign within 24 hours the schedule expires and you can
                  propose again in one tap.
                </p>
              </div>
            )}
            {step === "done" && executedTxId && (
              <div className="pv-trade-done">
                <p>
                  Trade complete —{" "}
                  <a href={hashscanTx(executedTxId)} target="_blank" rel="noreferrer">
                    view the executed trade on HashScan
                  </a>
                </p>
              </div>
            )}
            {step === "error" && error && (
              <p className="pv-trade-note pv-trade-error" role="alert">
                {error}
              </p>
            )}
          </div>
        )
      )}
      {step === "error" && error && !live && (
        <p className="pv-trade-note pv-trade-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
