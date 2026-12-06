"use client";

/**
 * Town Hall chrome: sticky nav (Forum / Chat / Events / Polls /
 * Marketplace), wallet connect, and the posting-identity bar.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWriteGate } from "./useTownhall";
import RestrictionBanner from "./RestrictionBanner";
import ActivityTicker from "./ActivityTicker";
import { getAuthHeaders } from "@/lib/auth-client";
import { recordTownhallLocation } from "@/lib/townhall-backstack";

const NAV: { href: string; label: string }[] = [
  { href: "/forum", label: "Forum" },
  { href: "/chat", label: "Chat" },
  { href: "/events", label: "Events" },
  { href: "/polls", label: "Polls" },
  { href: "/marketplace", label: "Marketplace" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/agents.md", label: "🤖 For AI Agents" },
];

function IdentityBar() {
  const { username, loaded, setUsername, isAuthenticated, sessionReady } = useWriteGate();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);

  if (!loaded || !sessionReady) return null;

  const save = () => {
    if (draft.trim()) setUsername(draft);
    setEditing(false);
    setDraft("");
  };

  return (
    <div className="th-identity" aria-live="polite">
      {!isAuthenticated ? (
        <span>
          Sign in with your wallet (top right) to post in the Town Hall.
        </span>
      ) : username ? (
        <>
          <span>
            Posting as{" "}
            <Link href={`/${username}`} className="th-identity-name">
              @{username}
            </Link>
          </span>
          <button
            type="button"
            className="th-identity-link"
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "cancel" : "switch"}
          </button>
        </>
      ) : (
        <span>
          Set your page username to post —{" "}
          <Link href="/builder" className="th-identity-link">
            no page yet? build one
          </Link>
        </span>
      )}
      {isAuthenticated && (!username || editing) && (
        <span className="th-identity-form">
          <input
            className="vs-input th-identity-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="your page username"
            aria-label="Your page username"
            autoCapitalize="none"
            autoCorrect="off"
          />
          <button type="button" className="vs-btn vs-btn-primary th-btn-sm" onClick={save}>
            Save
          </button>
        </span>
      )}
    </div>
  );
}

export default function TownhallShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // C13 back-stack: remember the last Town Hall room so the More
  // sheet's Town Hall row returns here instead of always /forum.
  useEffect(() => {
    if (pathname) recordTownhallLocation(sessionStorage, pathname);
  }, [pathname]);
  return (
    <div className="th-shell">
      {/* Nav simplification (Dec 5 2026): the global NavShell (root
          layout) now owns the top bar + wallet. The Town Hall section
          nav stays here as its own row under it — same links, same
          active state, no second header. */}
      <nav className="th-nav" aria-label="Town Hall">
        {NAV.map((n) => {
          const active =
            pathname === n.href || pathname.startsWith(`${n.href}/`);
          return (
            <Link
              key={n.href}
              href={n.href}
              className={`th-nav-link${active ? " is-active" : ""}`}
              aria-current={active ? "page" : undefined}
            >
              {n.label}
            </Link>
          );
        })}
        <AnalyticsNavLink pathname={pathname} />
        <ModNavLink pathname={pathname} />
      </nav>
      <RestrictionBanner />
      <IdentityBar />
      <ActivityTicker />
      <main className="th-main">{children}</main>
    </div>
  );
}

/** "Analytics" nav link — only rendered once the wallet session is live. */
function AnalyticsNavLink({ pathname }: { pathname: string }) {
  const { isAuthenticated, sessionReady } = useWriteGate();
  if (!sessionReady || !isAuthenticated) return null;
  const active = pathname === "/analytics";
  return (
    <Link
      href="/analytics"
      className={`th-nav-link${active ? " is-active" : ""}`}
      aria-current={active ? "page" : undefined}
    >
      📊 Analytics
    </Link>
  );
}

/** "Mod" nav link — only rendered when the signed-in wallet is a moderator. */
function ModNavLink({ pathname }: { pathname: string }) {
  const { isAuthenticated, sessionReady } = useWriteGate();
  const [isMod, setIsMod] = useState(false);
  useEffect(() => {
    if (!sessionReady || !isAuthenticated) {
      setIsMod(false);
      return;
    }
    let live = true;
    fetch("/api/townhall/mod-status", { headers: { ...getAuthHeaders() } })
      .then(async (res) => {
        if (!live || !res.ok) return;
        const body = (await res.json().catch(() => null)) as { isMod?: boolean } | null;
        if (live) setIsMod(!!body?.isMod);
      })
      .catch(() => {
        // Fail-closed for the link: hide it when the status check fails.
        if (live) setIsMod(false);
      });
    return () => {
      live = false;
    };
  }, [sessionReady, isAuthenticated]);
  if (!isMod) return null;
  const active = pathname === "/mod";
  const errorsActive = pathname === "/admin/errors";
  const usageActive = pathname === "/admin/usage";
  return (
    <>
      <Link
        href="/mod"
        className={`th-nav-link${active ? " is-active" : ""}`}
        aria-current={active ? "page" : undefined}
      >
        🛡️ Mod
      </Link>
      <Link
        href="/admin/errors"
        className={`th-nav-link${errorsActive ? " is-active" : ""}`}
        aria-current={errorsActive ? "page" : undefined}
      >
        🐛 Errors
      </Link>
      <Link
        href="/admin/usage"
        className={`th-nav-link${usageActive ? " is-active" : ""}`}
        aria-current={usageActive ? "page" : undefined}
      >
        📊 Usage
      </Link>
    </>
  );
}
