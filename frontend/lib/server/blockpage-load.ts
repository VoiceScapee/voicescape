/**
 * Server-side blockpage loader — shared by the [username] layout (metadata
 * + JSON-LD) and the [username] page (server-rendered content).
 *
 * One resolve per request: the loader is React-cached, so generateMetadata,
 * the layout, and the page share a single on-chain resolve + IPFS fetch.
 *
 * Tiered, under one 5s total budget (the previous combined cap, kept so
 * slow networks can never push the render past it):
 *  - resolve succeeds + page JSON arrives in budget → full page data
 *    (hero, bio, services, capabilities, operator block, links).
 *  - resolve succeeds but the page JSON is slow or bad → the resolved
 *    record with page: null; callers still get the on-chain identity core.
 *  - resolve fails → "unavailable"; callers fail open to the client
 *    resolver. A timeout or transport failure is "couldn't ask", never
 *    "not registered": only a definitive contract revert 404s.
 *
 * Real 404s: the loader is four-state — "resolved" / "offchain" /
 * "not-registered" / "unavailable" — so callers can tell a definitive
 * Registry revert (UsernameInvalid: the name has no blockpage) from a
 * slow or unreachable mirror node. "offchain" is a free page published
 * from a code/passkey session with no on-chain registration: it serves
 * with the honest off-chain mark instead of 404ing.
 *
 * Page JSON is read through the cached server-side IPFS fetch
 * (lib/server/ipfs-fetch.ts: KV by CID, 7-day TTL) — never the
 * gateway-only client fetch (lib/ipfs.ts), which paid the cold-gateway
 * price on every call (ipfs.io 403s, pinata ~6 s) and made the desk's
 * WantNext read fail on every live page (2026-12-09).
 *
 * Pinata first: the default gateway order is now pinata-first in the
 * shared helper itself (audit G2, Dec 9 2026 — the Boardy desk fix
 * generalized: ipfs.io 403s, cloudflare connection-fails on every cold
 * read of our pages, pinata serves in ~5–6 s). loadBlockpage still
 * passes pinata as the caller-supplied firstGateway (a designed option
 * of the shared helper): the helper dedupes it, so the order is
 * unchanged, and the fallback order is unchanged — if pinata fails,
 * the other gateways are still tried.
 *
 * Total budget: the 5 s default is the blockpage render budget. Callers
 * that need a cold IPFS fetch to complete — the desk's WantNext read —
 * pass a longer totalBudgetMs; the resolve race stays capped at
 * FETCH_TIMEOUT_MS either way, and the 1 s registration-promise cap
 * stays. A cold first call primes the KV cache in the background even
 * when it races out, so a retry then hits KV.
 */
import { cache } from "react";
import { getActiveChain } from "@/lib/chains";
import {
  getRegistryAddress,
  resolvePage,
  type ResolveResult,
} from "@/lib/contracts";
import { fetchPageJsonFromIpfs } from "./ipfs-fetch";
import { isValidPage, type VoicescapePage } from "@/lib/schema";
import {
  resolveEffectivePage,
  type SignedPageUpdateRecord,
} from "./signed-page-updates";
import { getHolidayRegistration } from "./holiday-registration-index";
import { getOffchainPage, toPublicOffchainPage } from "./offchain-pages";

const FETCH_TIMEOUT_MS = 5000;

/**
 * First gateway for page-JSON reads: pinata serves our pages in ~5–6 s
 * while the default first two (ipfs.io, cloudflare) fail on every cold
 * read — see the module doc. Passed as the shared helper's designed
 * firstGateway option; the fallback order is unchanged.
 */
const PINATA_GATEWAY = "https://gateway.pinata.cloud/ipfs/";

export type BlockpageLoad =
  | {
      status: "resolved";
      resolved: ResolveResult;
      /** Null when the page JSON was slow, unreachable, or invalid — the
       *  caller still gets the on-chain identity core from `resolved`. */
      page: VoicescapePage | null;
      /**
       * The signed off-chain update the served page came from, or null
       * when the on-chain version was served. Set only when the signed
       * CID's content actually rendered — a fallback to the on-chain
       * CID clears it, so the mark never claims a signed version the
       * visitor didn't see.
       */
      signedUpdate: SignedPageUpdateRecord | null;
      /**
       * On-chain registration timestamp + registerPage tx id, from the
       * holiday-registration index (KV, refreshed on the directory
       * schedule). Both null when the index has no record for this
       * username — the renderer then shows no holiday badges, never a
       * guess. The badges are computed from `registeredAt` server-side
       * (lib/holiday-badges.ts), never from page JSON.
       */
      registeredAt: string | null;
      registrationTxId: string | null;
    }
  | {
      /**
       * Free off-chain page (dual-path, Dec 9 2026): the name never
       * registered on-chain, but the owner published a free page from
       * a code/passkey session. Served with the honest off-chain mark
       * instead of 404ing — on-chain pages never take this branch
       * (it only runs after a definitive Registry revert). No
       * Registry record exists, so there is no owner wallet, no
       * registration timestamp, and no tx id — callers must not
       * invent them. Money-moving stays off for this status.
       */
      status: "offchain";
      page: VoicescapePage;
      createdAt: string;
      updatedAt: string;
    }
  | { status: "not-registered" }
  | { status: "unavailable" };

export const loadBlockpage = cache(
  async (
    username: string,
    opts?: { totalBudgetMs?: number; fresh?: boolean },
  ): Promise<BlockpageLoad> => {
    const started = Date.now();
    // Total budget for resolve + page-JSON fetch. Default 5 s is the
    // render budget; the desk's WantNext read passes 10 s so a cold
    // CID can complete (resolve ~1 s + cold gateways ~8 s).
    const totalBudgetMs = opts?.totalBudgetMs ?? FETCH_TIMEOUT_MS;
    // No registry configured: cannot tell registered from unregistered —
    // fail open instead of 404ing every blockpage.
    if (!getRegistryAddress()) return { status: "unavailable" };
    // Holiday badges: the registration timestamp + tx id come from the
    // KV index, read in parallel with the resolve and capped at 1 s —
    // a slow or missing index must never eat the 5 s render budget.
    // The race is settled long before either resolved return below,
    // so awaiting it there costs nothing. Nulls mean "no proof".
    const registrationPromise = Promise.race([
      getHolidayRegistration(username).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
    ]);
    // A timed-out or failed resolve is "couldn't ask", never "not
    // registered": only a definitive contract revert 404s. The timeout
    // races against a sentinel so it cannot be confused with a revert
    // (resolvePage returns null on revert).
    const TIMEOUT = Symbol("resolve-timeout");
    let resolved: ResolveResult | null;
    try {
      const raced = await Promise.race([
        resolvePage(username, getActiveChain()),
        new Promise<typeof TIMEOUT>((resolve) =>
          setTimeout(() => resolve(TIMEOUT), FETCH_TIMEOUT_MS),
        ),
      ]);
      if (raced === TIMEOUT) return { status: "unavailable" };
      resolved = raced;
    } catch {
      return { status: "unavailable" };
    }
    // resolvePage returns null exactly when the Registry reverts
    // (UsernameInvalid) — the name is not registered. Before calling
    // it "not-registered", check the free off-chain store: a free page
    // serves here with the off-chain mark instead of 404ing. Bounded
    // at 1 s like the registration-index race — a slow or missing
    // store must never eat the render budget, and a store failure
    // reads as "no free page", so this never blocks the render.
    if (!resolved?.ipfsHash) {
      const offchain = await Promise.race([
        getOffchainPage(username).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      if (offchain) {
        const pub = toPublicOffchainPage(offchain);
        return {
          status: "offchain",
          page: pub.page,
          createdAt: pub.createdAt,
          updatedAt: pub.updatedAt,
        };
      }
      return { status: "not-registered" };
    }
    const remaining = totalBudgetMs - (Date.now() - started);
    if (remaining <= 0) {
      const registration = await registrationPromise;
      return {
        status: "resolved",
        resolved,
        page: null,
        signedUpdate: null,
        registeredAt: registration?.registeredAt ?? null,
        registrationTxId: registration?.txId ?? null,
      };
    }
    const loaded = await Promise.race([
      (async (): Promise<{
        page: VoicescapePage | null;
        signedUpdate: SignedPageUpdateRecord | null;
      }> => {
        // Signed off-chain update: serve the signed CID when one is
        // stored AND its base CID still equals the on-chain pointer.
        // FALLBACK (Decision 1): if the signed CID's content is
        // unavailable — fetch throws, JSON unparseable, schema invalid
        // — serve the version first published on-chain instead. An
        // unavailable off-chain copy never leaves the visitor with
        // nothing while the original is still there. A store failure
        // reads as no signed update, so this never blocks the render.
        const { cid: effectiveCid, signedUpdate } = await resolveEffectivePage(
          username,
          resolved.ipfsHash,
        );
        const fetchOne = async (cid: string): Promise<VoicescapePage | null> => {
          try {
            // Cached server-side fetch (KV by CID): the first read of a
            // CID pays the slow multi-gateway fetch once and primes the
            // cache; later reads are KV hits. Pinata first (see the
            // module doc): it is the gateway that actually serves our
            // pages, and going to it first keeps a cold load inside
            // the caller's budget. A fresh read (opts.fresh, the desk's
            // ?fresh=1) skips the KV lookup entirely — the caller asked
            // for live gateway truth, not a hit — and still writes the
            // fresh result back so the cache stays warm.
            const { data } = await fetchPageJsonFromIpfs(cid, {
              firstGateway: PINATA_GATEWAY,
              skipCache: opts?.fresh ?? false,
            });
            return isValidPage(data) ? (data as VoicescapePage) : null;
          } catch {
            return null;
          }
        };
        const signed = await fetchOne(effectiveCid);
        if (signed) return { page: signed, signedUpdate };
        if (effectiveCid !== resolved.ipfsHash) {
          const onChain = await fetchOne(resolved.ipfsHash);
          if (onChain) return { page: onChain, signedUpdate: null };
        }
        return { page: null, signedUpdate: null };
      })(),
      new Promise<{ page: null; signedUpdate: null }>((resolve) =>
        setTimeout(() => resolve({ page: null, signedUpdate: null }), remaining),
      ),
    ]);
    const registration = await registrationPromise;
    return {
      status: "resolved",
      resolved,
      page: loaded.page,
      signedUpdate: loaded.signedUpdate,
      registeredAt: registration?.registeredAt ?? null,
      registrationTxId: registration?.txId ?? null,
    };
  },
);
