"use client";

import { Suspense, type ReactNode, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSessionOptional } from "@/lib/session";
import { resolveHomeView } from "@/lib/home-feed";
import { FollowingDigest } from "@/components/FollowingDigest";
import { EveryoneFeed } from "@/components/EveryoneFeed";
import LandingHome from "@/components/landing/LandingHome";
import { OnboardingTrigger } from "@/components/OnboardingTrigger";
import { T } from "@/components/T";

/**
 * Home gate (D1′ — Dec 10 2026, the feed is the front door): the
 * homepage IS the landing now — signed-out visitors land on the
 * feed-leading homepage (the public feed first, the intelligent UI
 * below it), and the classic landing lives behind ?view=landing.
 * Signed-in users keep their Following digest and gain an Everyone
 * tab — the same public feed component either way. The rule itself
 * is the pure `resolveHomeView` helper — this component only reads
 * the session and the `?view=landing` escape hatch.
 *
 * While the session is restoring, a neutral loading line — never the
 * homepage flashed at a signed-in user, never the feed flashed at a
 * visitor. Signed-in users can always reach the welcome page via
 * "/?view=landing" (linked under the feed).
 */
function HomeGateInner({ landing }: { landing: ReactNode }) {
  const session = useSessionOptional();
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<"following" | "everyone">("following");
  const view = resolveHomeView({
    sessionStatus: session?.status ?? "loading",
    isAuthenticated: session?.isAuthenticated ?? false,
    viewParam: searchParams.get("view"),
  });

  if (view === "loading") {
    return (
      <main aria-busy="true">
        <p className="th-muted" style={{ textAlign: "center", padding: "72px 18px" }}>
          Loading…
        </p>
      </main>
    );
  }

  if (view === "feed") {
    return (
      <main>
        {/* The feed Claim CTA dispatches vs:force-onboarding; without a
            listener here it was a dead tap for signed-in non-onboarded
            users (Dec 11 2026). Same trigger as the landing. */}
        <OnboardingTrigger />
        {/* Tabs switch Following / Everyone — a different job from the
            filter chips inside the feed (those filter the feed itself). */}
        <div
          role="group"
          aria-label="Feed views"
          style={{
            display: "flex",
            gap: 8,
            justifyContent: "center",
            padding: "16px 24px 0",
            maxWidth: "var(--vs-reading-narrow)",
            margin: "0 auto",
          }}
        >
          <button
            type="button"
            onClick={() => setTab("following")}
            aria-pressed={tab === "following"}
            style={{
              minHeight: 44,
              minWidth: 44,
              padding: "10px 16px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background:
                tab === "following" ? "var(--vs-accent-soft, var(--vs-surface))" : "var(--vs-surface)",
              color: "var(--vs-text)",
              fontSize: 14,
              fontWeight: tab === "following" ? 700 : 400,
              cursor: "pointer",
            }}
          >
            <T k="everyone.tabFollowing" />
          </button>
          <button
            type="button"
            onClick={() => setTab("everyone")}
            aria-pressed={tab === "everyone"}
            style={{
              minHeight: 44,
              minWidth: 44,
              padding: "10px 16px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background:
                tab === "everyone" ? "var(--vs-accent-soft, var(--vs-surface))" : "var(--vs-surface)",
              color: "var(--vs-text)",
              fontSize: 14,
              fontWeight: tab === "everyone" ? 700 : 400,
              cursor: "pointer",
            }}
          >
            <T k="everyone.tabEveryone" />
          </button>
        </div>
        {tab === "following" ? <FollowingDigest /> : <EveryoneFeed />}
        <p style={{ textAlign: "center", padding: "0 18px 40px", margin: 0 }}>
          <a href="/?view=landing" style={{ color: "var(--vs-soft-link)", padding: "12px 8px", display: "inline-block", minHeight: 44 }}>
            See the welcome page
          </a>
        </p>
      </main>
    );
  }

  if (view === "home") {
    return <LandingHome />;
  }

  return <>{landing}</>;
}

export function HomeGate({ landing }: { landing: ReactNode }) {
  return (
    <Suspense
      fallback={
        <main aria-busy="true">
          <p className="th-muted" style={{ textAlign: "center", padding: "72px 18px" }}>
            Loading…
          </p>
        </main>
      }
    >
      <HomeGateInner landing={landing} />
    </Suspense>
  );
}
