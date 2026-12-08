"use client";

/**
 * Signed-in strip for the homepage (Dec 7 2026 vibe pass).
 *
 * Home used to read as a cold landing page whether or not the visitor
 * was signed in. This strip renders only for signed-in users — a short
 * "you're signed in, here's what's new" line with the live places to
 * pick up (fresh pages, the Town Hall, your account). Signed-out
 * visitors see nothing here at all.
 *
 * English-only copy, same precedent as the countdown label and the
 * hero headline: home's headline copy is hardcoded English, not a
 * dictionary key. No feed is built here — the feed is P0 Build 2.
 */
import Link from "next/link";
import { useSessionOptional } from "@/lib/session";

export function SignedInStrip() {
  const session = useSessionOptional();
  if (!session?.isAuthenticated) return null;

  const link = {
    color: "var(--vs-soft-link)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  } as const;

  return (
    <section
      aria-label="Signed in"
      style={{
        maxWidth: "var(--vs-reading)",
        margin: "0 auto",
        padding: "14px 24px 0",
        textAlign: "center",
      }}
    >
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: "var(--vs-text)" }}>
        You&rsquo;re signed in &mdash; here&rsquo;s what&rsquo;s new:{" "}
        <Link href="/explore" style={link}>
          explore fresh blockpages
        </Link>
        {", "}
        <Link href="/forum" style={link}>
          join the Town Hall
        </Link>
        {", or "}
        <Link href="/account" style={link}>
          check your account
        </Link>
        .
      </p>
    </section>
  );
}
