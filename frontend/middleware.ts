/**
 * AI crawler tracker — server-side observation of AI systems checking
 * Voicescape. The existing analytics is client-side (browsers phone
 * home), so crawlers are invisible to it; this middleware closes that
 * gap at the server, where every request is seen.
 *
 * FAIL-OPEN, ALWAYS. Every tracker step is wrapped so a failure — no
 * env vars, store down, an unexpected runtime — can never break, delay,
 * or alter a visitor's response. Recording runs AFTER the response via
 * Next's after(), so it adds zero latency to the response path; if
 * after() is unavailable in this runtime, the write still fires
 * best-effort without being awaited.
 *
 * Privacy: only the canonical bot name + path + UTC day are recorded.
 * Never IPs, never raw User-Agent strings, never cookies, never human
 * page views (see lib/crawlers.ts for the exact record/skip rules). The
 * per-IP daily gate (audit H5) keys off a SHA-256 hash of the IP in a
 * 24-hour counter — the raw IP is never stored.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { after } from "next/server";
import { clientIpFromHeaders, dayKey, shouldRecord } from "./lib/crawlers";
import { recordCrawlerHit } from "./lib/crawlers-store";
import { canonicalRedirectTarget } from "./lib/canonical-host";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export function middleware(req: NextRequest): NextResponse {
  // Canonical-host redirect (Dec 9 2026): the vercel.app alias serves
  // the same app, but wallet pairings created on it keep showing the
  // alias in the wallet for every sign request. Bounce page navigations
  // to voicescape.app (308, method preserved); API + .well-known stay
  // put. Fail-open: a redirect error falls through to the normal
  // response below.
  try {
    const target = canonicalRedirectTarget(
      req.nextUrl.host,
      req.nextUrl.pathname,
      req.nextUrl.search,
    );
    if (target) return NextResponse.redirect(new URL(target), 308);
  } catch {
    /* fall through — the tracker + response below still run */
  }
  const res = NextResponse.next();
  try {
    const signal = shouldRecord(
      req.headers.get("user-agent"),
      req.nextUrl.pathname,
    );
    if (!signal) return res;
    const day = dayKey();
    // Audit H5: the per-IP daily gate caps one spoofed-bot IP at
    // CRAWLER_GATE_LIMIT_PER_IP_PER_DAY recorded hits/day. The IP is
    // hashed inside recordCrawlerHit and never stored raw.
    const clientIp = clientIpFromHeaders(req.headers);
    const run = async (): Promise<void> => {
      try {
        await recordCrawlerHit(signal, day, clientIp);
      } catch {
        // Fail-open: a lost hit is acceptable; a broken response is not.
      }
    };
    try {
      after(run);
    } catch {
      // after() unavailable here — best-effort floating write instead.
      void run().catch(() => {});
    }
  } catch {
    // Never let tracker work break a visitor's response.
  }
  return res;
}
