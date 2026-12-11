/**
 * nav-destinations — the 5-destination nav model (nav simplification,
 * Dec 5 2026, Brandon's 6 answers + deep-dive corrections C1–C2/C12).
 *
 * Pure, dependency-free, unit-tested. The component (NavShell) renders
 * from these rules; nothing here touches the DOM, the router, or the
 * chain — so the visibility rules are provable without a browser.
 *
 * Destinations (M3 nav bar: 3–5, bottom, fixed positions, labels always
 * visible, active pill — C2):
 *   Home /  Explore /  Create (center action, opens a sheet) /
 *   Agents /  More (opens a sheet).
 *
 * C1 — the bar is NOT everywhere: it stays persistent on the 5 main
 * destinations only, auto-hides on scroll-down (component-level), and
 * is hidden on immersive detail views (blockpage detail, builder,
 * town-hall thread, marketplace item, short links, embeds, admin).
 * The top bar follows the same no-chrome list, minus the destination
 * restriction: it shows on every dapp surface that isn't immersive.
 */

export type NavDestinationId =
  | "home"
  | "feed"
  | "office"
  | "messages"
  | "profile"
  | "explore"
  | "create"
  | "agents"
  | "more";

/** First path segment of every static route in app/ (Dec 5 2026). A
 *  single-segment path whose first segment is NOT in this set is a
 *  blockpage username (app/[username]) — an immersive detail view. */
export const STATIC_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  "account",
  "ask",
  "agents",
  "ai-agent",
  "alexa-demo",
  "admin",
  "builder",
  "c",
  "console",
  "dmca",
  "embed",
  "events",
  "explore",
  "following",
  "forum",
  "fundraiser",
  "intros",
  "leaderboard",
  "marketplace",
  "mcp",
  "messages",
  "mining-depin",
  "mod",
  "new-to-web3",
  "nfts",
  "p",
  "polls",
  "privacy",
  "privacy-request",
  "status",
  "t",
  "terms",
  "trust",
  "tx",
  "v",
  "chat",
  "analytics",
]);

/** Routes that render no nav chrome at all (immersive, embed, admin,
 *  short-link redirects, the builder). The blockpage itself is the
 *  content — it deserves the full screen (C1). */
const NO_CHROME_PREFIXES = ["/embed", "/admin", "/builder", "/alexa-demo", "/c/", "/v/", "/t/", "/p/"];
const NO_CHROME_EXACT = new Set(["/c", "/v", "/t", "/p"]);

/** Town Hall section roots: the bar stays visible here (live
 *  conversation surfaces), but NOT on their detail children
 *  (/forum/[board], /chat/[room], /marketplace/[id]) — those are
 *  immersive (C1). */
export const TOWNHALL_ROOTS: readonly string[] = [
  "/forum",
  "/chat",
  "/events",
  "/polls",
  "/marketplace",
  "/leaderboard",
];

/** The destinations' root routes — the only routes where the bottom
 *  bar / desktop rail render (plus TOWNHALL_ROOTS, via More).
 *  Phase 3 (Dec 11 2026): bottom bar is Home / Feed / Office /
 *  Messages / Profile (Office middle); Explore/Agents/Create/More stay
 *  reachable from the top bar + rail foot, never stranded. */
const BAR_ROOTS = new Set([
  "/",
  "/explore",
  "/agents",
  "/messages",
  "/account",
  "/following",
  ...TOWNHALL_ROOTS,
]);

function firstSegment(pathname: string): string {
  return pathname.split("/").filter(Boolean)[0] ?? "";
}

/** True when the path is a blockpage: /[username] or /[username]/... */
export function isBlockpageRoute(pathname: string): boolean {
  const seg = firstSegment(pathname);
  return seg !== "" && !STATIC_FIRST_SEGMENTS.has(seg);
}

export function isNoChromeRoute(pathname: string): boolean {
  if (NO_CHROME_EXACT.has(pathname)) return true;
  if (
    NO_CHROME_PREFIXES.some((p) =>
      p.endsWith("/") ? pathname.startsWith(p) : pathname === p || pathname.startsWith(p + "/"),
    )
  )
    return true;
  return isBlockpageRoute(pathname);
}

/** Bottom bar + desktop rail visibility (C1, C2 mirror rule: the rail
 *  shows exactly where the bar shows). */
export function shouldShowBottomBar(pathname: string): boolean {
  if (isNoChromeRoute(pathname)) return false;
  return BAR_ROOTS.has(pathname);
}

export function shouldShowRail(pathname: string): boolean {
  return shouldShowBottomBar(pathname);
}

/** Slim top bar (logo, pulse, wallet, avatar — C4) visibility. */
export function shouldShowTopBar(pathname: string): boolean {
  return !isNoChromeRoute(pathname);
}

/** Which destination is active for a route — drives the M3 active
 *  pill (C2). Secondary routes count as More (Town Hall, Messages,
 *  Following, Learn pages, …); /agents/* counts as Agents. Null only
 *  when no destination owns the route (immersive views — no pill at
 *  all — including /builder, which the Create sheet opens). */
export function destinationFor(pathname: string): NavDestinationId | null {
  if (isNoChromeRoute(pathname)) return null;
  if (pathname === "/") return "home";
  if (pathname === "/following") return "feed";
  if (pathname === "/messages" || pathname.startsWith("/messages/")) return "messages";
  if (pathname === "/account") return "profile";
  if (pathname === "/explore" || pathname.startsWith("/explore/")) return "explore";
  if (pathname === "/agents" || pathname.startsWith("/agents/")) return "agents";
  return "more";
}

/** sessionStorage key holding the scroll position for one destination,
 *  so switching tabs preserves state (C12 per-destination back stack). */
export function scrollKeyFor(destination: NavDestinationId): string {
  return `vs-nav-scroll:${destination}`;
}
