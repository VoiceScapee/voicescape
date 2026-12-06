/**
 * townhall-backstack — Town Hall back-stack preservation (nav
 * simplification Phase 3, Dec 5 2026, C13).
 *
 * When Town Hall is opened from More and the user leaves via the bar,
 * coming back must land where they left off: same room, same scroll,
 * same unsent draft. Three pieces, each reusing an existing mechanism:
 *
 *   room   — the last Town Hall pathname, recorded in sessionStorage
 *            by TownhallShell on every Town Hall navigation; the More
 *            sheet's Town Hall row links there instead of always
 *            /forum. (Rooms are already addressable URLs, so no new
 *            routing is needed — just remembering the last one.)
 *   scroll — Town Hall is destination "more" in nav-destinations, so
 *            the existing C12 per-destination restore already covers
 *            it; the More-sheet Town Hall click only has to set the
 *            same `vs-nav-via-bar` flag a bar tap sets.
 *   draft  — the chat/board composer text, persisted per pathname in
 *            sessionStorage and restored on mount, cleared on send.
 *            sessionStorage (not localStorage): a draft is this
 *            tab's unfinished thought, not a permanent note.
 *
 * Pure helpers (no DOM access in the pure functions) plus thin
 * storage wrappers that fail silently in private mode — a draft that
 * can't persist is lost, never a crash.
 */

import { TOWNHALL_ROOTS } from "@/lib/nav-destinations";

/** sessionStorage key holding the last Town Hall pathname. */
export const TOWNHALL_LAST_KEY = "vs-townhall-last";

/** True when the pathname is inside the Town Hall (a section root or
 *  any of its children: /chat/<room>, /forum/<board>, /marketplace/<id>). */
export function isTownhallPath(pathname: string): boolean {
  return TOWNHALL_ROOTS.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}

/** sessionStorage key holding the unsent composer draft for one Town Hall page. */
export function draftKeyFor(pathname: string): string {
  return `vs-th-draft:${pathname}`;
}

/** Validate a stored Town Hall pathname: it must still be a Town Hall
 *  path, or it is discarded (a stale/foreign value never redirects). */
export function validTownhallLocation(value: string | null): string {
  if (value && isTownhallPath(value)) return value;
  return "/forum";
}

export function readLastTownhallLocation(storage: Pick<Storage, "getItem">): string {
  try {
    return validTownhallLocation(storage.getItem(TOWNHALL_LAST_KEY));
  } catch {
    return "/forum";
  }
}

export function recordTownhallLocation(
  storage: Pick<Storage, "setItem">,
  pathname: string,
): void {
  if (!isTownhallPath(pathname)) return;
  try {
    storage.setItem(TOWNHALL_LAST_KEY, pathname);
  } catch {
    /* private mode — the back-stack just doesn't persist */
  }
}

export function readDraft(storage: Pick<Storage, "getItem">, pathname: string): string {
  try {
    return storage.getItem(draftKeyFor(pathname)) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(
  storage: Pick<Storage, "setItem" | "removeItem">,
  pathname: string,
  text: string,
): void {
  try {
    if (text) storage.setItem(draftKeyFor(pathname), text);
    else storage.removeItem(draftKeyFor(pathname));
  } catch {
    /* private mode — the draft just doesn't persist */
  }
}

export function clearDraft(storage: Pick<Storage, "removeItem">, pathname: string): void {
  try {
    storage.removeItem(draftKeyFor(pathname));
  } catch {
    /* ignore */
  }
}
