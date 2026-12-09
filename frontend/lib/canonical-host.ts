/**
 * Canonical-host redirect (Dec 9 2026, Brandon's phone): the sign-in
 * prompt in HashPack showed https://voicescape.vercel.app even though
 * the page was voicescape.app. The wallet shows the origin a pairing
 * was created on, and voicescape.vercel.app is a live alias serving
 * the same app — so a visitor who lands on the alias pairs there, and
 * the alias sticks to every later sign request.
 *
 * Page navigations on the alias bounce to the canonical host so new
 * pairings are created on voicescape.app. API routes and .well-known
 * are carved out: machine clients (MCP, agents, the AI catalog) address
 * the alias directly and must not be bounced.
 *
 * Pure decision function (host + path + search in, target URL or null
 * out) so the rule is unit-tested without a Next.js request object.
 * The middleware applies it; a failure anywhere fails open to the
 * normal response.
 */
export const CANONICAL_ORIGIN = "https://voicescape.app";
export const LEGACY_ALIAS_HOST = "voicescape.vercel.app";

export function canonicalRedirectTarget(
  host: string,
  pathname: string,
  search: string,
): string | null {
  if (host.toLowerCase() !== LEGACY_ALIAS_HOST) return null;
  if (pathname.startsWith("/api/") || pathname.startsWith("/.well-known/")) return null;
  return `${CANONICAL_ORIGIN}${pathname}${search}`;
}
