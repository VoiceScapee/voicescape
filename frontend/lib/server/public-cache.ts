/**
 * public-cache — Cache-Control for hot PUBLIC, non-personalized GET
 * reads (Vercel cost diet, Dec 11 2026).
 *
 * `max-age=0` keeps browsers revalidating (a poll never serves its
 * own stale copy), while `s-maxage` lets Vercel's CDN absorb repeat
 * reads for the window and `stale-while-revalidate` serves the last
 * copy while one background refresh runs — N viewers/crawlers stop
 * meaning N function invocations.
 *
 * ONLY for responses that are identical for every caller: no auth,
 * no cookies, no per-user or money state. Anything personalized,
 * authed, or a write stays no-store (the vercel.json global).
 *
 * Note: vercel.json's global `/:path*` entry sets Cache-Control
 * no-store, and vercel.json headers win over route-handler headers
 * for the same key (see vercel-headers.test.ts). Every route using
 * this helper therefore ALSO needs its matching carve-out entry in
 * vercel.json, after the global entry, or the header never surfaces
 * live. vercel-headers.test.ts pins the two lists together.
 */
export function publicCacheControl(
  sMaxAgeSeconds: number,
  staleWhileRevalidateSeconds: number,
): string {
  return `public, max-age=0, s-maxage=${sMaxAgeSeconds}, stale-while-revalidate=${staleWhileRevalidateSeconds}`;
}

export function publicCacheHeaders(
  sMaxAgeSeconds: number,
  staleWhileRevalidateSeconds: number,
): { "Cache-Control": string } {
  return {
    "Cache-Control": publicCacheControl(
      sMaxAgeSeconds,
      staleWhileRevalidateSeconds,
    ),
  };
}
