import { HomeGate } from "@/components/landing/HomeGate";
import { HomeFirstScreen } from "@/components/landing/HomeFirstScreen";
import { readChainStats } from "@/lib/server/chain-stats-read";

/**
 * "/" — feed-leading homepage; classic ?view=landing retired Dec 11.
 * SSR first screen (G3) shown while session restores; ISR 900s.
 */
export const revalidate = 900;

export default async function HomePage() {
  const stats = await readChainStats();
  return <HomeGate firstScreen={<HomeFirstScreen stats={stats} />} />;
}
