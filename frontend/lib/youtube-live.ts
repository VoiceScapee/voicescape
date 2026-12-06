/**
 * YouTube live-status helpers.
 *
 * Live detection for YouTube channels is done server-side against the
 * channel's public /live page: when the channel is live, YouTube serves HTML
 * whose canonical link points at the live video
 * (<link rel="canonical" href="https://www.youtube.com/watch?v=...">);
 * when offline, the canonical link points back at the channel page itself.
 * No API key, no quota, no client JS bridge — the old approach (watching the
 * live_stream?channel= embed for a PLAYING event through the IFrame API)
 * proved unreliable, so the LIVE badge and chat are driven by this signal
 * instead. Offline-first: any parse or fetch failure means "not live".
 */

export interface YouTubeLiveStatus {
  live: boolean;
  videoId: string | null;
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
// Pre-consented cookie so YouTube serves the real page instead of a consent
// interstitial to server-side fetches. Public, non-secret value.
const CONSENT_COOKIE = "CONSENT=YES+cb.20210328-17-p0.en+FX+119";

/**
 * Server-side live check for one channel: fetch the public /live page and
 * parse it with the same signals as the /api/youtube-live route. Honest
 * unknown: a failed fetch (rate-limit, bot-wall, timeout, non-2xx) returns
 * { ok: false } — NOT "offline". Callers hold their current state on
 * ok:false instead of claiming the stream is down because one scrape
 * flaked. Only a successful parse that affirmatively finds no live video
 * returns { ok: true, live: false }.
 */
export async function fetchYouTubeLiveStatus(
  channel: string,
): Promise<{ ok: boolean } & YouTubeLiveStatus> {
  if (!isYouTubeChannelId(channel)) return { ok: false, live: false, videoId: null };
  try {
    const res = await fetch(`https://www.youtube.com/channel/${channel}/live`, {
      headers: {
        "user-agent": UA,
        "accept-language": "en-US,en;q=0.9",
        cookie: CONSENT_COOKIE,
      },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { ok: false, live: false, videoId: null };
    const html = await res.text();
    const { live, videoId } = parseYouTubeLiveStatus(html);
    return { ok: true, live, videoId };
  } catch {
    return { ok: false, live: false, videoId: null };
  }
}
export function isYouTubeChannelId(value: string): boolean {
  return /^UC[a-zA-Z0-9_-]{22}$/.test(value);
}

/** YouTube video IDs are 11 base64url chars. */
export function isYouTubeVideoId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{11}$/.test(value);
}

/**
 * Parse a youtube.com/channel/<id>/live HTML page. Returns live:true plus
 * the video id only when the page provably resolves to a live video.
 *
 * Two signals, strongest first:
 * 1. Canonical link -> watch?v=<id>. Present on full desktop page variants.
 * 2. Embedded watch data. YouTube serves several HTML variants of /live
 *    (desktop, mobile, degraded/bot-suspect); some carry no usable canonical
 *    link. But when the channel is live, every variant embeds the live
 *    video's watch-page JSON, which contains "isLive":true (exactly once,
 *    for the primary video), and the primary video is the most-referenced
 *    videoId on the page. The "isLive":true gate keeps this honest: without
 *    it we never claim live, no matter how many videoIds appear.
 */
export function parseYouTubeLiveStatus(html: string): YouTubeLiveStatus {
  const canonical = html.match(/<link rel="canonical" href="([^"]*)"/)?.[1] ?? "";
  const fromCanonical = canonical.match(/[?&]v=([a-zA-Z0-9_-]{11})/)?.[1];
  if (fromCanonical && isYouTubeVideoId(fromCanonical)) {
    return { live: true, videoId: fromCanonical };
  }

  if (/"isLive":true/.test(html)) {
    const counts = new Map<string, number>();
    for (const m of html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)) {
      const id = m[1];
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    let best: string | null = null;
    let bestN = 0;
    for (const [id, n] of counts) {
      if (n > bestN) {
        best = id;
        bestN = n;
      }
    }
    // Small margin so a thin/partial page can't crown a related video.
    if (best && isYouTubeVideoId(best) && bestN >= 3) {
      return { live: true, videoId: best };
    }
  }

  return { live: false, videoId: null };
}
