/**
 * Trade-route auth: bind a signed wallet session to a Hedera account id.
 *
 * The session (x-vs-session header, verified by the townhall auth port)
 * carries a canonical EVM address. The mirror node is the authority
 * that binds that EVM address to a 0.0.x account — a live lookup, not a
 * client claim. A caller that cannot be resolved to a Hedera account
 * (handle-only sessions, mirror offline) cannot trade: a trade needs a
 * wallet signature from that account anyway.
 */
import type { NextRequest } from "next/server";
import { sessionCredentialFrom } from "./townhall/route-auth";
import { defaultAuthPort } from "./townhall/auth";
import { loadBlockpage } from "./blockpage-load";
import { MIRROR_API } from "./trade-receipts";

export interface TradeCaller {
  /** Hedera account id, 0.0.x — the account that will sign. */
  accountId: string;
  /** Canonical EVM address from the session. */
  evmAddress: string;
  /** The caller's page username, when the session carries one. */
  username: string | null;
}

async function evmAddressToAccountId(
  evmAddress: string,
  fetchFn: typeof fetch,
): Promise<string | null> {
  try {
    const res = await fetchFn(`${MIRROR_API}/accounts/${encodeURIComponent(evmAddress)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { account?: string };
    return typeof data.account === "string" && /^0\.0\.\d+$/.test(data.account) ? data.account : null;
  } catch {
    return null;
  }
}

/**
 * The on-chain owner of a page, as a Hedera account id — via the
 * Registry resolve (EVM owner) + the mirror EVM→account lookup. Null
 * when the page is not registered or the owner cannot be resolved.
 */
export async function resolvePageOwnerAccount(
  username: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const loaded = await loadBlockpage(username);
    if (loaded.status !== "resolved") return null;
    return evmAddressToAccountId(loaded.resolved.owner, fetchFn);
  } catch {
    return null;
  }
}

/**
 * Resolve the caller for a trade route. Returns the caller or a
 * plain-words error (with the HTTP status to send).
 */
export async function resolveTradeCaller(
  req: NextRequest,
  deps: { fetchFn?: typeof fetch } = {},
): Promise<{ ok: true; caller: TradeCaller } | { ok: false; error: string; status: number }> {
  const cred = sessionCredentialFrom(req);
  if (!cred) return { ok: false, error: "Sign in with a Hedera wallet to trade.", status: 401 };
  const res = await defaultAuthPort().verifySession(cred, { allowAgent: true, allowCode: true });
  if (!res.ok) return { ok: false, error: "That sign-in could not be verified. Sign in again.", status: 401 };
  const fetchFn = deps.fetchFn ?? fetch;
  const accountId = await evmAddressToAccountId(res.session.address, fetchFn);
  if (!accountId) {
    return {
      ok: false,
      error: "That sign-in could not be tied to a Hedera account. Connect a Hedera wallet to trade.",
      status: 403,
    };
  }
  return {
    ok: true,
    caller: {
      accountId,
      evmAddress: res.session.address,
      username: res.session.username ?? res.session.agent?.username ?? null,
    },
  };
}
