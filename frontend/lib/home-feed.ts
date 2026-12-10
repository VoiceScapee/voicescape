/**
 * Home routing (D1′ — Dec 10 2026, the feed is the front door):
 * the homepage IS the landing now — the public feed leads the
 * intelligent UI, and the classic landing lives behind ?view=landing.
 * Signed-in users keep their Following digest and gain an Everyone
 * tab (the same public feed component either way).
 *
 * Pure resolver so the rule is unit-testable without a browser: the
 * client gate (`components/landing/HomeGate.tsx`) just calls this.
 */

export type HomeView = "feed" | "home" | "landing" | "loading";

/**
 * - `?view=landing` always shows the classic landing — the escape
 *   hatch back to the welcome page (the nav logo points at "/").
 * - While the session is still restoring, "loading": never flash the
 *   feed at a visitor, and never flash the homepage at a signed-in
 *   user.
 * - Signed in → feed. Anything else → the feed-leading homepage.
 */
export function resolveHomeView(args: {
  sessionStatus: string;
  isAuthenticated: boolean;
  viewParam: string | null;
}): HomeView {
  if (args.viewParam === "landing") return "landing";
  if (args.sessionStatus === "loading" || args.sessionStatus === "signing") return "loading";
  return args.isAuthenticated ? "feed" : "home";
}
