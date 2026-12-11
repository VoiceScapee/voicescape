import { HomeGate } from "@/components/landing/HomeGate";
import { HomeFirstScreen } from "@/components/landing/HomeFirstScreen";
import LandingHome from "@/components/landing/LandingHome";
import { readChainStats } from "@/lib/server/chain-stats-read";

/**
 * "/" — the homepage IS the landing now (D1′, Brandon Dec 10 2026):
 * signed-out visitors land on the feed-leading homepage (the public
 * feed first, the intelligent UI below it); signed-in users keep
 * their Following digest and gain an Everyone tab; ?view=landing
 * shows the classic landing. The landing itself lives in
 * components/landing/LandingHome.tsx; the gate lives in
 * components/landing/HomeGate.tsx.
 *
 * G3 (Dec 10 2026): the first screen is server-rendered. The page
 * reads the live chain stats once (the same read GET /api/chain/stats
 * serves — no new data source) and passes the first-screen shell to
 * the gate, which shows it while the session restores instead of a
 * bare "Loading…" — so a text fetch, a search engine, and a link
 * preview see the intro strip + the 98% line with real numbers.
 * Root-layout metadata (title, description, OG + Twitter tags) was
 * already live; this closes the body half of the gap.
 *
 * ISR revalidate 900s — the same 15-minute cadence as the stats
 * read's own cache, so the numbers are never more than one refresh
 * behind. Fail-soft: a dead mirror node returns null lanes and the
 * shell hides the proof block (the 98% line never stands alone).
 */
export const revalidate = 900;

export default async function HomePage() {
  const stats = await readChainStats();
  return (
    <HomeGate
      landing={<LandingHome variant="classic" />}
      firstScreen={<HomeFirstScreen stats={stats} />}
    />
  );
}
