"use client";

import { Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useSessionOptional } from "@/lib/session";
import { resolveHomeView } from "@/lib/home-feed";
import { FollowingDigest } from "@/components/FollowingDigest";

/**
 * Signed-in home gate (Phase 1A / D1): signed-in users get their
 * Following feed at "/"; signed-out visitors keep the landing exactly
 * as it is. The rule itself is the pure `resolveHomeView` helper —
 * this component only reads the session and the `?view=landing`
 * escape hatch.
 *
 * While the session is restoring, a neutral loading line — never the
 * landing flashed at a signed-in user, never the feed flashed at a
 * visitor. Signed-in users can always reach the welcome page via
 * "/?view=landing" (linked under the feed).
 */
function HomeGateInner({ landing }: { landing: ReactNode }) {
  const session = useSessionOptional();
  const searchParams = useSearchParams();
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
        <FollowingDigest />
        <p style={{ textAlign: "center", padding: "0 18px 40px", margin: 0 }}>
          <a href="/?view=landing" style={{ color: "var(--vs-soft-link)", padding: "12px 8px", display: "inline-block", minHeight: 44 }}>
            See the welcome page
          </a>
        </p>
      </main>
    );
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
