/**
 * Signed-in home routing (Phase 1A / D1, Brandon Dec 9 2026): the
 * signed-in home IS the Following feed; signed-out visitors keep the
 * landing exactly as it is.
 *
 * Pure resolver so the rule is unit-testable without a browser: the
 * client gate (`components/landing/HomeGate.tsx`) just calls this.
 */

export type HomeView = "feed" | "landing" | "loading";

/**
 * - `?view=landing` always shows the landing — the escape hatch back to
 *   the welcome page for signed-in users (the nav logo points at "/").
 * - While the session is still restoring, "loading": never flash the
 *   landing at a signed-in user, and never flash the feed at a visitor.
 * - Signed in → feed. Anything else → landing.
 */
export function resolveHomeView(args: {
  sessionStatus: string;
  isAuthenticated: boolean;
  viewParam: string | null;
}): HomeView {
  if (args.viewParam === "landing") return "landing";
  if (args.sessionStatus === "loading" || args.sessionStatus === "signing") return "loading";
  return args.isAuthenticated ? "feed" : "landing";
}
