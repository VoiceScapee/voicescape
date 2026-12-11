"use client";

import { Suspense, useState } from "react";
import { useSessionOptional } from "@/lib/session";
import { resolveHomeView } from "@/lib/home-feed";
import { FollowingDigest } from "@/components/FollowingDigest";
import { EveryoneFeed } from "@/components/EveryoneFeed";
import LandingHome from "@/components/landing/LandingHome";
import { OnboardingTrigger } from "@/components/OnboardingTrigger";
import { T } from "@/components/T";

/**
 * Home gate (D1′ — Dec 10 2026, the feed is the front door; classic
 * ?view=landing retired Dec 11 2026 whole-UI Phase 1): signed-out
 * visitors land on the feed-leading homepage, signed-in users keep
 * their Following digest and gain an Everyone tab. The rule itself is
 * the pure `resolveHomeView` helper.
 *
 * While the session is restoring, a neutral loading line — never the
 * homepage flashed at a signed-in user, never the feed flashed at a
 * visitor.
 */
function HomeGateInner() {
  const session = useSessionOptional();
  const [tab, setTab] = useState<"following" | "everyone">("following");
  const view = resolveHomeView({
    sessionStatus: session?.status ?? "loading",
    isAuthenticated: session?.isAuthenticated ?? false,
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
      </main>
    );
  }

  return <LandingHome />;
}

export function HomeGate() {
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
      <HomeGateInner />
    </Suspense>
  );
}
