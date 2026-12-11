/**
 * Seasonal UI system — the dapp shell wears the season; user blockpages
 * are sovereign and always keep their owner's theme.
 *
 * How it works:
 * - `ACTIVE_SEASON` is the single switch. Changing it to a new season name
 *   (with a matching `app/seasons/<name>.css` imported in the root layout)
 *   re-skins the whole shell. Set to `"none"` to run the default theme.
 * - `SeasonalTheme` (client component in the root layout) writes
 *   `data-season` and `data-season-page` onto `<html>`. All seasonal CSS
 *   is scoped under `html[data-season="<name>"]`, so it inherits through
 *   the DOM only where we want it.
 * - Sovereignty: `PageRenderer`'s root carries `data-sovereign`, and each
 *   season stylesheet re-pins every `--vs-*` token to its default inside
 *   `[data-sovereign]`. Blockpage content styles itself from `--pv-*`
 *   owner-theme vars and inline styles, so a season can never restyle it.
 */

export const ACTIVE_SEASON = "none";

/**
 * Christmas runs from deploy until this date (Brandon's pick, Dec 6
 * 2026: Jan 1, 2027 — the common American off-ramp). After it,
 * seasonForPath() returns "none" and the shell reverts to the default
 * theme automatically — no deploy, no human flip. October had no end
 * date and stayed live ~8 weeks into December; this is the fix for
 * that class of bug. The whole interactive layer reads the same
 * constant, so the intents, chip, starfield and office ornaments die
 * with the skin.
 */
export const SEASON_END = "2027-01-01";

/**
 * Facts the intelligent UI speaks about the season. Single source of
 * truth: the seasonal intents, the greeting chip and the page-voice
 * answers all read this — never a second hardcoded copy. If Brandon
 * changes the stream, one constant changes and every seasonal answer
 * follows. `streamChannel` is the Bublé 24/7 livestream (Christmas
 * blockpage build); the intents check it live before navigating.
 */
export const SEASON_FACTS = {
  name: "christmas",
  endDate: SEASON_END,
  streamPage: "/user-10424063",
  streamChannel: "UCHqQruhGENdmWy_oeH1f8QA",
  officeAnchor: "/#office",
} as const;

/**
 * Is the season live on the given date (visitor's local date; defaults
 * to now)? Active through SEASON_END itself, off the day after. The
 * `now` parameter exists so tests can check both directions without
 * mocking the clock.
 */
export function isSeasonActive(_now: Date = new Date()): boolean {
  // Christmas retired Dec 11 2026 (whole-UI Phase 1, Brandon: Christmas
  // out now, dark identity is the brand). The gate stays as the single
  // switch every seasonal surface reads — office dressing, greeting
  // chip, seasonal voice intents — so they all stay off together. The
  // dormant seasonal code is a separate cleanup; nothing renders or
  // matches while this returns false.
  return false;
}

const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTHS_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** "January 1, 2027" / "1 de enero de 2027" — the date the seasonal
 * answers speak. Deterministic (no ICU/locale variance). */
export function formatSeasonEndDate(lang: string): string {
  const [y, m, d] = SEASON_END.split("-").map(Number);
  if (lang === "es") return `${d} de ${MONTHS_ES[(m ?? 1) - 1]} de ${y}`;
  return `${MONTHS_EN[(m ?? 1) - 1]} ${d}, ${y}`;
}

export type SeasonPage =
  | "home"
  | "discover"
  | "townhall"
  | "marketplace"
  | "voice"
  | "agents"
  | "default"
  | "sovereign";

/**
 * Line-by-line rollout (Brandon 2026-10-10: "slowly line by line").
 * Pages opt in one at a time. 2026-10-10 night Brandon said "wire the
 * rest of it up except demo page" — the full dapp shell now wears
 * October. "sovereign" NEVER rolls out: the Amazon demo page and user
 * blockpages are permanently exempt.
 */
const SEASON_ROLLOUT: SeasonPage[] = [
  "default",
  "discover",
  "townhall",
  "marketplace",
  "voice",
  "agents",
  "home",
];

/** First path segments that belong to the dapp shell (not a /[username]).
 * NOTE: alexa-demo is deliberately NOT here — Brandon's directive
 * 2026-10-10: the Amazon demo page is never re-skinned.
 * Town Hall (Dec 6 2026 round 2): /forum, /chat, /events, /leaderboard,
 * /analytics, /polls, /mod live in the (townhall) route group, which adds
 * NO URL segment — there is no /townhall URL at all, so "townhall" was
 * removed from this set (it mapped a 404 to a motif while the real Town
 * Hall pages mapped to "sovereign" and got no snow or skin). */
const SHELL_ROOTS = new Set([
  "",
  "admin",
  "agents",
  "ai-agent",
  "analytics",
  "builder",
  "chat",
  "console",
  "dmca",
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
  "polls",
  "privacy",
  "privacy-request",
  "status",
  "terms",
  "trust",
  "workshop",
]);

/** Link/claim/preview routes whose pages are user-owned, never shell. */
const SOVEREIGN_PREFIX = /^\/(p|t|c|v|embed)\//;

/**
 * The season to apply for a pathname: the active season when the page is
 * in the rollout list AND the season is still live, otherwise "none"
 * (default theme). Keeps the rollout line-by-line — a page only re-skins
 * after its mockup is approved — and auto-reverts after SEASON_END.
 * The `now` parameter exists so tests can check both directions without
 * mocking the clock. Runs client-side in SeasonalTheme's effect (the
 * visitor's local date); the server renders no season attribute either
 * way, so there is no SSR/hydration issue.
 */
export function seasonForPath(pathname: string, now?: Date): string {
  if (!isSeasonActive(now)) return "none";
  const page = seasonPageForPath(pathname);
  return SEASON_ROLLOUT.includes(page) ? ACTIVE_SEASON : "none";
}

/**
 * Map a pathname to its seasonal page motif. Anything that isn't a known
 * shell route is treated as a sovereign blockpage (`/[username]`).
 */
export function seasonPageForPath(pathname: string): SeasonPage {
  const path = (pathname ?? "/").split("?")[0].split("#")[0] || "/";
  if (SOVEREIGN_PREFIX.test(path)) return "sovereign";
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return "home";
  const [first] = segments;
  // Danny's Vision (Dec 6 2026 round 2): /<username>/godseye is a
  // shell feature page, NOT a user blockpage — but its parent /danny
  // (and /forge) IS a sovereign blockpage. Only the EXACT godseye
  // paths opt in; adding "danny"/"forge" to SHELL_ROOTS would re-skin
  // the blockpages themselves, so this stays an exact match. The
  // vision page draws its own canvas; the skin touches chrome tokens
  // and the snow layer only, and [data-sovereign] never applies here
  // because no PageRenderer is involved.
  if (
    segments.length === 2 &&
    segments[1] === "godseye" &&
    (first === "danny" || first === "forge")
  ) {
    return "default";
  }
  if (!SHELL_ROOTS.has(first)) return "sovereign";
  switch (first) {
    case "explore":
      return "discover";
    case "forum":
    case "chat":
    case "events":
    case "leaderboard":
    case "analytics":
    case "polls":
    case "mod":
      return "townhall";
    case "marketplace":
      return "marketplace";
    case "builder":
      return "voice";
    case "agents":
      return "agents";
    default:
      return "default";
  }
}
