/**
 * Re-export shim: the pure voice-intent module moved to
 * lib/voice-intent.ts (Dec 5 2026, Phase 4) so the unified widget can
 * import it client-side without pulling in a lib/server/ path. The
 * route and older imports keep working from here.
 */
export * from "@/lib/voice-intent";
