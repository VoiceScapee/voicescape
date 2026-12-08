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

/** The MCP/directory wire shape for a current offer. */
export interface WantNextWire {
  want: string;
  offer: string;
  valid_until: string;
  not_want: string;
}

/** What an outside agent gets back for a page: the field, or why it is unknown. */
export type PageWantNext =
  | { status: "current"; field: WantNextWire }
  | { status: "stale"; expired_on: string; field: WantNextWire }
  | { status: "unknown"; reason: "missing" | "incomplete" | "invalid-date" | "load-failed" };

function wireOf(read: WantNextRead): PageWantNext {
  if (read.status === "current") {
    return {
      status: "current",
      field: {
        want: read.field.want,
        offer: read.field.offer,
        valid_until: read.field.validUntil,
        not_want: read.field.notWant,
      },
    };
  }
  if (read.status === "stale") {
    return {
      status: "stale",
      expired_on: read.expiredOn,
      field: {
        want: read.field.want,
        offer: read.field.offer,
        valid_until: read.field.validUntil,
        not_want: read.field.notWant,
      },
    };
  }
  return { status: "unknown", reason: read.reason };
}

/**
 * Read the "What I want next" field for a page username.
 * Best-effort: any load failure is unknown/load-failed, never a guess.
 * A page that is not registered is unknown/missing; a page whose JSON
 * could not be read is unknown/load-failed (the field might exist).
 */
export async function getPageWantNext(username: string): Promise<PageWantNext> {
  try {
    const loaded = await loadBlockpage(username);
    if (loaded.status === "not-registered") return { status: "unknown", reason: "missing" };
    if (loaded.status === "unavailable") return { status: "unknown", reason: "load-failed" };
    if (!loaded.page) return { status: "unknown", reason: "load-failed" };
    return wireOf(readWantNext(loaded.page.blocks));
  } catch {
    return { status: "unknown", reason: "load-failed" };
  }
}

/** Same read with a hard timeout — for MCP, which must answer promptly. */
export async function getPageWantNextTimed(
  username: string,
  timeoutMs = 3000,
): Promise<PageWantNext> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<PageWantNext>((resolve) => {
      timer = setTimeout(() => resolve({ status: "unknown", reason: "load-failed" }), timeoutMs);
    });
    return await Promise.race([getPageWantNext(username), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
