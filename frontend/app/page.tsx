import { HomeGate } from "@/components/landing/HomeGate";

/**
 * "/" — the homepage IS the landing (D1′, Brandon Dec 10 2026):
 * signed-out visitors land on the feed-leading homepage (the public
 * feed first, the intelligent UI below it); signed-in users keep
 * their Following digest and gain an Everyone tab. The classic
 * ?view=landing welcome page retired Dec 11 2026 (whole-UI Phase 1).
 * The landing itself lives in components/landing/LandingHome.tsx;
 * the gate lives in components/landing/HomeGate.tsx.
 */
export default function HomePage() {
  return <HomeGate />;
}
