/**
 * Server-side trade-offer reads: the "What I want next" field for one
 * page, and the MCP/directory shape for it.
 *
 * The field is read from the page's own content (signed off-chain update
 * first, then the on-chain IPFS copy) through loadBlockpage — the same
 * load path the page renderer uses. No inference: the read returns the
 * four words verbatim, or unknown. Callers that need a live answer for
 * an agent (MCP, the directory) wrap this with a short timeout and treat
 * a timeout as unknown, never as "wants nothing".
 */
import { loadBlockpage } from "./blockpage-load";
import { readWantNext, type WantNextRead } from "../trade";
import { canonicalJson, sha256Hex, type CanonicalValue } from "./aer1-canonical";

/** The MCP/directory wire shape for a current offer. */
export interface WantNextWire {
  want: string;
  offer: string;
  valid_until: string;
  not_want: string;
}

/** What an outside agent gets back for a page: the field, or why it is unknown. */
export type PageWantNext =
  | {
      status: "current";
      field: WantNextWire;
      /**
       * Commitment to the field as read: SHA-256 hex of the canonical
       * JSON of the four wire members (sorted keys, no whitespace,
       * §7.1 escaping). A verifier re-reads the page, extracts the
       * field, canonicalizes it the same way, and compares — the hash
       * binds what the desk actually said, not the whole page JSON.
       */
      fieldSha256: string;
    }
  | {
      status: "stale";
      expired_on: string;
      field: WantNextWire;
      fieldSha256: string;
    }
  | {
      status: "unknown";
      reason:
        | "missing"
        | "incomplete"
        | "invalid-date"
        | "load-failed"
        | "not-registered";
    };

/**
 * How long the WantNext read may wait for the page load. The load
 * budget is 10 s (resolve ~1 s + a cold IPFS fetch ~6 s via
 * pinata-first, measured live 2026-12-09) and the desk timeout below
 * is 12 s — the timeout must exceed the load budget, or a cold load
 * can never win the race. Warm reads hit the KV cache and return in
 * ~1 s.
 */
const WANT_NEXT_LOAD_BUDGET_MS = 10_000;

function wireOf(read: WantNextRead): PageWantNext {
  if (read.status === "current") {
    const field: WantNextWire = {
      want: read.field.want,
      offer: read.field.offer,
      valid_until: read.field.validUntil,
      not_want: read.field.notWant,
    };
    return {
      status: "current",
      field,
      fieldSha256: sha256Hex(canonicalJson(field as unknown as CanonicalValue)),
    };
  }
  if (read.status === "stale") {
    const field: WantNextWire = {
      want: read.field.want,
      offer: read.field.offer,
      valid_until: read.field.validUntil,
      not_want: read.field.notWant,
    };
    return {
      status: "stale",
      expired_on: read.expiredOn,
      field,
      fieldSha256: sha256Hex(canonicalJson(field as unknown as CanonicalValue)),
    };
  }
  return { status: "unknown", reason: read.reason };
}

/**
 * Read the "What I want next" field for a page username.
 * Best-effort: any load failure is unknown/load-failed, never a guess.
 * A page that is not registered is unknown/not-registered — its own
 * reason, distinct from unknown/missing (the page loaded but carries
 * no WantNext field). A page whose JSON could not be read is
 * unknown/load-failed (the field might exist).
 */
export async function getPageWantNext(
  username: string,
  opts: { fresh?: boolean } = {},
): Promise<PageWantNext> {
  try {
    // Longer budget than the render default: a cold IPFS fetch (~6 s
    // via pinata-first, measured live) cannot complete inside the 5 s
    // render budget.
    const loaded = await loadBlockpage(username, {
      totalBudgetMs: WANT_NEXT_LOAD_BUDGET_MS,
      fresh: opts.fresh ?? false,
    });
    if (loaded.status === "not-registered") return { status: "unknown", reason: "not-registered" };
    if (loaded.status === "unavailable") return { status: "unknown", reason: "load-failed" };
    // Free off-chain pages carry a WantNext field, but the desk/MCP
    // read stays on-chain-only: the desk reads a dated WantNext from
    // an on-chain-verified identity, and a free page is self-asserted.
    // The free owner is told to claim on-chain; until then the desk
    // reads "unknown — go ask", never a free-page value.
    if (loaded.status === "offchain") return { status: "unknown", reason: "not-registered" };
    if (!loaded.page) return { status: "unknown", reason: "load-failed" };
    return wireOf(readWantNext(loaded.page.blocks));
  } catch {
    return { status: "unknown", reason: "load-failed" };
  }
}

/**
 * Same read with a hard timeout — for MCP, which must answer promptly,
 * and for the desk, which must not hang a caller.
 *
 * Default timeout 12 s: it must exceed the 10 s load budget, or a cold
 * IPFS fetch can never win the race (that is why the desk's WantNext
 * read failed on every live page at a 3 s default, 2026-12-09). The
 * desk route has no maxDuration set (Vercel Pro default 15 s), so 12 s
 * stays under it. The MCP caller passes its own 10 s explicitly — the
 * load budget — and is unaffected by the default.
 */
export async function getPageWantNextTimed(
  username: string,
  timeoutMs = 12_000,
  opts: { fresh?: boolean } = {},
): Promise<PageWantNext> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<PageWantNext>((resolve) => {
      timer = setTimeout(() => resolve({ status: "unknown", reason: "load-failed" }), timeoutMs);
    });
    return await Promise.race([getPageWantNext(username, opts), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
