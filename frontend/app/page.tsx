import { HomeGate } from "@/components/landing/HomeGate";
import LandingHome from "@/components/landing/LandingHome";

/**
 * "/" — the homepage IS the landing now (D1′, Brandon Dec 10 2026):
 * signed-out visitors land on the feed-leading homepage (the public
 * feed first, the intelligent UI below it); signed-in users keep
 * their Following digest and gain an Everyone tab; ?view=landing
 * shows the classic landing. The landing itself lives in
 * components/landing/LandingHome.tsx; the gate lives in
 * components/landing/HomeGate.tsx.
 */
export default function HomePage() {
  return <HomeGate landing={<LandingHome variant="classic" />} />;
}
