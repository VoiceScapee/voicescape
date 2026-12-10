import { HomeGate } from "@/components/landing/HomeGate";
import LandingHome from "@/components/landing/LandingHome";

/**
 * "/" — signed-in home IS the Following feed; signed-out visitors keep
 * the landing exactly as it is (Phase 1A / D1, Brandon Dec 9 2026).
 * The landing itself lives in components/landing/LandingHome.tsx,
 * untouched; the gate lives in components/landing/HomeGate.tsx.
 */
export default function HomePage() {
  return <HomeGate landing={<LandingHome />} />;
}
