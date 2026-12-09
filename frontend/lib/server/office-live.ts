/**
 * Live office feed — real Hedera mainnet data for the homepage office embed.
 *
 * Reads the official mirror node (same proven path as lib/server/chain-stats):
 * Registry / Tips / Treasury balances + expiries, the latest settled Tips
 * transaction, and the latest message on the delivery-attestation topic.
 *
 * Fail-soft by design: ANY error returns { live: false } — the embed shows
 * "Live data unavailable — last checked HH:MM" and keeps the Dec 5 record.
 * Never invent a balance, a tip, or a timestamp.
 */
import { MIRROR_BASE, REGISTRY_ID, TIPS_ID } from "@/lib/server/chain-stats";

export const TREASURY_ID = "0.0.10424063";
export const DELIVERY_TOPIC_ID = "0.0.10977494";
/**
 * The web-series wallet (Dec 8 2026 office build — blocker auto-clear).
 * Town Hall Ep 2's publish waits on a top-up of this wallet; the Dec 7
 * record has it at ~0.16 HBAR, so the feed carries its live balance and
 * the embed clears the red "?" when the balance rises above that
 * baseline (a top-up landed). One more mirror-node read on the same
 * 60s poll; fail-soft like the rest (null balance = badge stays).
 */
export const SERIES_WALLET_ID = "0.0.10964507";
const FETCH_TIMEOUT_MS = 8_000;

export interface OfficeLiveAccount {
  id: string;
  balanceHbar: number | null;
  expiry: string | null;
}

export interface OfficeLiveTip {
  txId: string;
  timestamp: string;
  amountHbar: number | null;
}

export interface OfficeLivePayload {
  live: boolean;
  /**
   * True when these numbers are the last good read, not this poll's:
   * the refresh failed and the route served its cache (see
   * app/api/office/live/route.ts). A stale payload is NEVER live —
   * live is false whenever stale is true — and the UI renders it
   * labeled stale, never as live. False on every fresh read.
   */
  stale: boolean;
  checkedAt: string;
  registry: OfficeLiveAccount;
  tips: OfficeLiveAccount;
  treasury: OfficeLiveAccount;
  seriesWallet: OfficeLiveAccount;
  latestTip: OfficeLiveTip | null;
  attestationCount: number | null;
  latestAttestation: string | null;
}

export function tinybarToHbar(tinybar: number | null | undefined): number | null {
  if (tinybar == null || !Number.isFinite(tinybar)) return null;
  return tinybar / 100_000_000;
}

export function parseAccount(id: string, body: unknown): OfficeLiveAccount {
  const b = (body ?? {}) as { balance?: { balance?: number }; expiry_timestamp?: string };
  return {
    id,
    balanceHbar: tinybarToHbar(b.balance?.balance),
    expiry: typeof b.expiry_timestamp === "string" ? b.expiry_timestamp : null,
  };
}

/**
 * The mirror node transactions endpoint returns ids with dashes
 * ("0.0.10857765-1796446378-244001771"); HashScan links need the @ form
 * ("0.0.10857765@1796446378.244001771"). Normalize here so every tx id
 * this module emits opens on HashScan.
 */
export function normalizeTxId(txId: string): string {
  return txId.replace(/-(\d+)-(\d+)$/, "@$1.$2");
}

export function parseLatestTip(body: unknown): OfficeLiveTip | null {
  const txs = ((body ?? {}) as { transactions?: unknown[] }).transactions ?? [];
  const tx = txs[0] as
    | { transaction_id?: string; consensus_timestamp?: string; transfers?: { account?: string; amount?: number }[] }
    | undefined;
  if (!tx?.transaction_id || !tx?.consensus_timestamp) return null;
  // The tip amount is what the Tips contract received in this transaction.
  const received = (tx.transfers ?? []).find((t) => t.account === TIPS_ID && (t.amount ?? 0) > 0);
  return {
    txId: normalizeTxId(tx.transaction_id),
    timestamp: tx.consensus_timestamp,
    amountHbar: tinybarToHbar(received?.amount),
  };
}

export function parseTopicMessages(body: unknown): { count: number | null; latest: string | null } {
  const msgs = ((body ?? {}) as { messages?: { consensus_timestamp?: string }[] }).messages ?? [];
  return {
    count: msgs.length > 0 ? msgs.length : null,
    latest: msgs[0]?.consensus_timestamp ?? null,
  };
}

async function fetchJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror node GET ${url}: HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshOfficeLive(fetchFn: typeof fetch): Promise<OfficeLivePayload> {
  const checkedAt = new Date().toISOString();
  const [registry, tips, treasury, seriesWallet, tipTx, topic] = await Promise.all([
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${REGISTRY_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${TIPS_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${TREASURY_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/accounts/${SERIES_WALLET_ID}`),
    fetchJson(fetchFn, `${MIRROR_BASE}/transactions?account.id=${TIPS_ID}&limit=1&order=desc&result=success`),
    fetchJson(fetchFn, `${MIRROR_BASE}/topics/${DELIVERY_TOPIC_ID}/messages?limit=1&order=desc`),
  ]);
  const topicParsed = parseTopicMessages(topic);
  return {
    live: true,
    stale: false,
    checkedAt,
    registry: parseAccount(REGISTRY_ID, registry),
    tips: parseAccount(TIPS_ID, tips),
    treasury: parseAccount(TREASURY_ID, treasury),
    seriesWallet: parseAccount(SERIES_WALLET_ID, seriesWallet),
    latestTip: parseLatestTip(tipTx),
    attestationCount: topicParsed.count,
    latestAttestation: topicParsed.latest,
  };
}

export function unavailableOfficeLive(): OfficeLivePayload {
  return {
    live: false,
    stale: false,
    checkedAt: new Date().toISOString(),
    registry: { id: REGISTRY_ID, balanceHbar: null, expiry: null },
    tips: { id: TIPS_ID, balanceHbar: null, expiry: null },
    treasury: { id: TREASURY_ID, balanceHbar: null, expiry: null },
    seriesWallet: { id: SERIES_WALLET_ID, balanceHbar: null, expiry: null },
    latestTip: null,
    attestationCount: null,
    latestAttestation: null,
  };
}
