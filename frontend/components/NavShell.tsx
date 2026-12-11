/**
 * NavShell — the single nav component (nav simplification, Dec 5 2026).
 *
 * Brandon's approved shape: 5 destinations (Home, Explore, Create center
 * action, Agents, More), mobile bottom bar + desktop rail, Explore as the
 * ONE discovery surface, one nav component in the root layout, all 52
 * routes live as deep links. Deep-dive corrections applied here:
 *  C1 — the bar shows on the 5 destinations + Town Hall roots only, hides
 *       on scroll-down, never on detail/immersive views; the mic stays
 *       reachable (it is docked in-flow, so bar visibility never covers it).
 *  C2 — M3 active pill + labels always visible; bar ↔ rail mirror (same
 *       destinations, same order, same icons).
 *  C3 — the More dot reads the REAL unread count (useUnreadNotifications:
 *       /api/notifications vs the last-seen timestamp). No fake counts.
 *  C4 — persistent avatar entry to Your page (top bar on mobile, rail
 *       footer on desktop). Signed out → the avatar points at the
 *       builder, where a first page starts.
 * C11 — the Create sheet shows wallet state inline: the publish rows
 *       say "Connected as 0.0.…1234" or "Connect wallet to publish"
 *       instead of bouncing the user to Settings.
 * C13 — Town Hall back-stack: the More sheet's Town Hall row returns
 *       to the last Town Hall room (recorded by TownhallShell) and
 *       sets the same via-bar flag a bar tap sets, so the C12 scroll
 *       restore runs for destination "more". Drafts persist per page
 *       in lib/townhall-backstack.
 * C12 — per-destination scroll restore: switching tabs preserves the
 *       scroll position you left (sessionStorage, bar taps only).
 *
 * The old Navbar's grouped dropdowns (LEARN 5 / COMMUNITY 10 / CREATE 3 =
 * 18 destinations) are gone; secondary routes live in the More sheet.
 * Navbar.tsx now re-exports this component for any missed import.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import Logo from "./Logo";
import InstallAppButton from "./InstallAppButton";
import { LanguageSelector } from "./LanguageSelector";
import { T } from "./T";
import NetworkPulse from "./NetworkPulse";
import { WalletConnect } from "./WalletConnect";
import { useWallet } from "@/lib/wallet";
import { SignInButton, useSession } from "@/lib/session";
import { deriveUsername, getVanityName } from "@/lib/identity";
import { useUnreadNotifications } from "@/lib/useUnreadNotifications";
import { readLastTownhallLocation } from "@/lib/townhall-backstack";
import {
  destinationFor,
  scrollKeyFor,
  shouldShowBottomBar,
  shouldShowTopBar,
  type NavDestinationId,
} from "@/lib/nav-destinations";

const SUPPORT_HREF = "https://discord.gg/2KGzPduUN5";

/** Short account id for inline display — mirrors WalletConnect's
 *  shortAccount (same rule, same shape everywhere). */
function shortAccount(account: string): string {
  return account.length > 13 ? `${account.slice(0, 6)}…${account.slice(-4)}` : account;
}

/** Mark this navigation as a bar-equivalent tap so the C12 scroll
 *  restore runs on landing (used by the More-sheet Town Hall row). */
function markViaBar(): void {
  try {
    sessionStorage.setItem("vs-nav-via-bar", "1");
  } catch {
    /* private mode — restore just doesn't happen */
  }
}

/* ------------------------------------------------------------------ */
/* Icons — inline SVG, no emoji. Filled when active, outlined when    */
/* inactive (C2: the M3 active indicator is the pill + the fill).      */
/* ------------------------------------------------------------------ */

function HomeIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </svg>
  );
}

function ExploreIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
      {filled && <circle cx="11" cy="11" r="3" fill="currentColor" stroke="none" />}
    </svg>
  );
}

function CreateIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function AgentsIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="8" width="14" height="11" rx="2.5" />
      <line x1="12" y1="8" x2="12" y2="4" />
      <circle cx="9" cy="13" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="13" r="1" fill="currentColor" stroke="none" />
      <line x1="9" y1="19" x2="9" y2="21" />
      <line x1="15" y1="19" x2="15" y2="21" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

function FeedIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="8" y1="6" x2="20" y2="6" /><line x1="8" y1="12" x2="20" y2="12" /><line x1="8" y1="18" x2="20" y2="18" />
      <circle cx="4" cy="6" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="4" cy="18" r="1.4" fill="currentColor" stroke="none" />
      {filled && <circle cx="4" cy="12" r="2.4" />}
    </svg>
  );
}

function OfficeIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" />
      <path d="M16 9h3a1 1 0 0 1 1 1v11" />
      <path d="M2 21h20" />
      <path d="M8 7h2M8 11h2M8 15h2M12 7h0M12 11h0" stroke={filled ? "var(--vs-bg)" : "currentColor"} />
    </svg>
  );
}

function MessagesIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a8 8 0 0 1-8 8H4l-1 1V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" transform="translate(0.5 0)" />
    </svg>
  );
}

function ProfileIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="8" r="4" fill={filled ? "currentColor" : "none"} />
      <path d="M4 21c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Sheets                                                              */
/* ------------------------------------------------------------------ */

/** The Create sheet's 4 choices, as approved (Dec 5 20:12). The two
 *  publish rows show wallet state inline (C11) — see createSub below;
 *  the rows are plain links here. */
const CREATE_CHOICES: { href: string; title: string; sub: string }[] = [
  { href: "/forum", title: "New post", sub: "Tiny HBAR anti-spam fee" },
  { href: "/builder", title: "Build a blockpage", sub: "Your space on Voicescape" },
  { href: "/marketplace/sell", title: "List a service", sub: "Sell with the 98/2 split" },
  { href: "/events", title: "Create an event", sub: "Gather humans and agents" },
];

/** The publish rows need a wallet to publish. Show the state inline
 *  (C11): connected → which account will publish; signed out → the
 *  prompt, instead of bouncing the user to Settings. The other two
 *  rows keep their plain subs. */
function createSub(
  choice: { href: string; sub: string },
  account: string | null,
): string {
  if (choice.href !== "/builder" && choice.href !== "/marketplace/sell") return choice.sub;
  return account ? `Connected as ${shortAccount(account)}` : "Connect wallet to publish";
}

/** More-sheet rows: Town Hall is ONE entry (C13 preserves its state);
 *  everything else secondary lives here, not in the bar.
 *
 *  Human-simple cut (Dec 6 2026 — Brandon: the nav is "still a lot"):
 *  11 rows, down from 18. (Dec 7 2026 unified login: +1 — /account
 *  joins the sheet, 12 rows.) What left the sheet did NOT leave the
 *  dapp — every route stays live as a deep link; the rows moved to the
 *  hub where a human already looks for them:
 *  - Agent tools (/ai-agent, /mcp, /console) → the "Tools for agents"
 *    section on /agents/start (the For Agents hub). AgentLandingNav
 *    already links /mcp and /console on every agent page.
 *  - /new-to-web3 → the homepage footer links it (FOOT_LINKS).
 *  - /trust → LegalLinks on every legal page (Terms/Privacy/Copyright).
 *  - /status, /mining-depin → live routes + sitemap (URL-only; an ops
 *    page and a niche topic page don't earn a slot in the one menu
 *    every human opens).
 *  Labels are plain words a non-crypto human understands — no
 *  feature names (MCP, Console) and no jargon subs. */
const MORE_ROWS: { href: string; title: string; sub?: string; external?: boolean }[] = [
  { href: "/forum", title: "Town Hall", sub: "Chat, forums, marketplace, polls, events" },
  { href: "/messages", title: "Messages", sub: "Private messages" },
  { href: "/following", title: "Following" },
  { href: "/account", title: "Account", sub: "Sign-in code, passkeys, sessions" },
  { href: "/intros", title: "Agent Intros" },
  { href: "/marketplace", title: "Marketplace" },
  { href: "/fundraiser", title: "Fundraiser" },
  { href: "/leaderboard", title: "Leaderboard" },
  { href: "/agents/start", title: "For Agents", sub: "Bring your AI agent to Voicescape" },
  { href: "/terms", title: "Terms" },
  { href: "/privacy", title: "Privacy" },
  { href: "/dmca", title: "Copyright" },
];

/** More-sheet groups (Dec 6 2026 — Brandon, from his phone: the flat
 * 20-row list is "too much to navigate"). KISS + first principles,
 * current social standards: 3–5 primaries stay in the bar/rail, and
 * overflow must not be a dumping ground (UXPin, Mobile Navigation
 * Design 2026) — group the overflow by user intent into a few generic
 * categories, the way WhatsApp's Material Design 3 Expressive settings
 * redesign groups similar options into rounded containers. The same
 * rows, no route added/removed/renamed — this restructures the menu,
 * not the map. MORE_ROWS stays the flat source of truth (reachability
 * tests slice it); groups only reference hrefs, so a dropped row fails
 * the grouping test instead of silently vanishing. Order is by use:
 * Community first (the social core), Discover, Build, About last
 * (legal is what users don't mind hunting for).
 *
 * Human-simple cut (Dec 6 2026, second pass — Brandon: the nav is
 * "still a lot"): 11 rows, down from 18 — the groups stay, the list
 * inside them gets shorter. See MORE_ROWS for where each cut row went. */
const MORE_GROUPS: { heading: string; hrefs: string[] }[] = [
  { heading: "Community", hrefs: ["/forum", "/messages", "/following", "/account", "/intros"] },
  { heading: "Discover", hrefs: ["/marketplace", "/fundraiser", "/leaderboard"] },
  { heading: "Build", hrefs: ["/agents/start"] },
  { heading: "About", hrefs: ["/terms", "/privacy", "/dmca"] },
];

function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="vs-sheet-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-label={label}
        className="vs-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vs-sheet-head">
          <span className="vs-sheet-title">{label}</span>
          <button type="button" className="vs-sheet-close" onClick={onClose} aria-label={`Close ${label}`}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Avatar entry (C4)                                                   */
/* ------------------------------------------------------------------ */

function AvatarEntry({ account, compact }: { account: string | null; compact?: boolean }) {
  // Same resolution as WalletConnect's "My page" link: a claimed vanity
  // name first, else the derived user-<num> username. No page yet (or
  // signed out) → the builder, where a first page starts.
  const username = account ? (getVanityName(account) ?? deriveUsername(account)) : null;
  const href = username ? `/${username}` : "/builder";
  const label = username ? `Your page: @${username}` : account ? "Your page — build your blockpage" : "Your page — connect a wallet, then build one";
  const initial = (username?.[0] ?? account?.slice(-1) ?? "?").toUpperCase();
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="vs-avatar-entry"
      style={compact ? { width: 40, height: 40, fontSize: 16 } : undefined}
    >
      {initial}
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* Persistent signed-in indicator (Dec 9 2026 human polish)          */
/* ------------------------------------------------------------------ */

/**
 * A signed-in user can tell at a glance they are signed in: green dot
 * + "Signed in · @handle" (wallet, code, or passkey session — the
 * handle is the code/passkey username when there is one, else the
 * page username derived from the wallet). Signed out → nothing: the
 * Connect-wallet / builder entry already says so. The words hide
 * below 768px (`.vs-signed-in-label`) so the 375px top bar stays
 * logo + pulse + avatar; the dot still shows.
 */
function SignedInBadge({
  username,
  account,
  compact,
}: {
  username: string | null;
  account: string | null;
  /** Dot only (narrow rail) — the words live in the top bar already. */
  compact?: boolean;
}) {
  const label = username ? `@${username}` : account ? shortAccount(account) : null;
  if (!label) return null;
  return (
    <span
      role="status"
      aria-label={`Signed in as ${label}`}
      title={`Signed in as ${label}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        fontSize: 12,
        lineHeight: 1,
        color: "var(--vs-muted)",
        whiteSpace: "nowrap",
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: "#34d399",
          flexShrink: 0,
        }}
      />
      {!compact && <span className="vs-signed-in-label">Signed in · {label}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* NavShell                                                             */
/* ------------------------------------------------------------------ */

export default function NavShell() {
  const pathname = usePathname() ?? "/";
  const { account } = useWallet();
  const { isAuthenticated, codeUsername, passkeyUsername } = useSession();
  // The signed-in handle: code/passkey username first (no wallet), else
  // the page username for the connected wallet (same resolution as the
  // avatar entry).
  const signedInName =
    codeUsername ??
    passkeyUsername ??
    (account ? (getVanityName(account) ?? deriveUsername(account)) : null);
  const { unread, notifications, markSeen } = useUnreadNotifications(account);
  const [sheet, setSheet] = useState<"more" | "create" | null>(null);
  const [barHidden, setBarHidden] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  // C13: the More sheet's Town Hall row returns to the last room, not
  // always /forum. Read when the sheet opens (sessionStorage changes
  // don't re-render on their own).
  const [townhallHref, setTownhallHref] = useState("/forum");
  useEffect(() => {
    if (sheet === "more") setTownhallHref(readLastTownhallLocation(sessionStorage));
  }, [sheet]);
  const lastY = useRef(0);
  const prevPath = useRef(pathname);
  const prevDest = useRef<NavDestinationId | null>(destinationFor(pathname));

  const showBar = shouldShowBottomBar(pathname);
  const showTop = shouldShowTopBar(pathname);
  const isHome = pathname === "/";
  // Feed/Office are homepage anchors: the hash decides which of
  // Home/Feed/Office reads active while on "/".
  const [hash, setHash] = useState("");
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [pathname]);
  const active: NavDestinationId | null =
    isHome && hash === "#office"
      ? "office"
      : isHome && hash === "#feed"
        ? "feed"
        : destinationFor(pathname);
  const profileHref = signedInName ? `/${signedInName}` : "/account";

  // Body classes drive the content offsets (bottom padding on mobile
  // while the bar shows; left rail offset on desktop) — only on routes
  // where the bar/rail actually render.
  useEffect(() => {
    document.body.classList.toggle("vs-has-bar", showBar);
    document.body.classList.toggle("vs-has-rail", showBar);
    return () => {
      document.body.classList.remove("vs-has-bar");
      document.body.classList.remove("vs-has-rail");
    };
  }, [showBar]);

  // C1 scroll-hide: hide the bottom bar on scroll-down (past 100px),
  // show it again on scroll-up or at the top. The top bar keeps its
  // existing scrolled treatment.
  useEffect(() => {
    if (!showBar) return;
    const onScroll = () => {
      const y = window.scrollY;
      setScrolled(y > 8);
      if (y > 100 && y > lastY.current + 4) setBarHidden(true);
      else if (y < lastY.current - 4 || y <= 100) setBarHidden(false);
      lastY.current = y;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [showBar]);

  // C12 per-destination scroll restore: leaving a destination saves its
  // scroll position; returning via a bar tap restores it. Deep links and
  // fresh loads start at the top, as before.
  useEffect(() => {
    const prev = prevPath.current;
    if (prev !== pathname) {
      const outDest = prevDest.current;
      if (outDest) {
        try {
          sessionStorage.setItem(scrollKeyFor(outDest), String(window.scrollY));
        } catch {
          /* private mode — restore just doesn't happen */
        }
      }
      const inDest = destinationFor(pathname);
      if (inDest) {
        let viaBar = false;
        let saved: string | null = null;
        try {
          viaBar = sessionStorage.getItem("vs-nav-via-bar") === "1";
          sessionStorage.removeItem("vs-nav-via-bar");
          saved = sessionStorage.getItem(scrollKeyFor(inDest));
        } catch {
          /* ignore */
        }
        if (viaBar && saved !== null) {
          const y = Number(saved);
          if (Number.isFinite(y) && y > 0) {
            requestAnimationFrame(() => window.scrollTo(0, y));
          }
        }
      }
      prevPath.current = pathname;
      prevDest.current = inDest;
    }
  }, [pathname]);

  const tapDestination = useCallback((id: NavDestinationId) => {
    markViaBar();
    if (id === "create" || id === "more") {
      setSheet(id);
    }
  }, []);

  const closeSheet = useCallback(() => setSheet(null), []);

  /** One More-sheet row, shared by every group: internal rows are Links
   * (C13: Town Hall returns to the last room), external rows are anchors. */
  const moreRow = (r: (typeof MORE_ROWS)[number]) =>
    r.external ? (
      <a key={r.href} href={r.href} target="_blank" rel="noopener noreferrer" className="vs-sheet-row" onClick={closeSheet}>
        <span className="vs-sheet-row-title">{r.title}</span>
        {r.sub && <span className="vs-sheet-row-sub">{r.sub}</span>}
      </a>
    ) : (
      /* C13: the Town Hall row returns to the last room (not always
         /forum) and marks the navigation as a bar tap so the C12 scroll
         restore runs on landing. */
      <Link
        key={r.href}
        href={r.href === "/forum" ? townhallHref : r.href}
        className="vs-sheet-row"
        onClick={() => {
          if (r.href === "/forum") markViaBar();
          closeSheet();
        }}
      >
        <span className="vs-sheet-row-title">{r.title}</span>
        {r.sub && <span className="vs-sheet-row-sub">{r.sub}</span>}
      </Link>
    );

  if (!showTop && !showBar) return null;

  const destButton = (
    id: NavDestinationId,
    href: string | null,
    label: React.ReactNode,
    icon: React.ReactNode,
    opts?: { badge?: boolean; center?: boolean },
  ) => {
    const isActive = active === id;
    const cls = `vs-dest${isActive ? " is-active" : ""}${opts?.center ? " is-center" : ""}`;
    const inner = (
      <>
        <span className="vs-dest-icon">
          {icon}
          {opts?.badge && unread > 0 && (
            <span className="vs-dest-dot" aria-label={`${unread} unread notifications`} />
          )}
        </span>
        <span className="vs-dest-label">{label}</span>
      </>
    );
    if (href) {
      return (
        <Link
          key={id}
          href={href}
          className={cls}
          aria-current={isActive ? "page" : undefined}
          onClick={() => tapDestination(id)}
          prefetch
        >
          {inner}
        </Link>
      );
    }
    return (
      <button
        key={id}
        type="button"
        className={cls}
        aria-expanded={sheet === id}
        aria-label={id === "create" ? "Create" : "More"}
        onClick={() => tapDestination(id)}
      >
        {inner}
      </button>
    );
  };

  return (
    <>
      {showTop && (
        <header
          className={scrolled ? "vs-nav-scrolled" : undefined}
          style={{
            position: "sticky",
            top: 0,
            zIndex: 40,
            paddingTop: "env(safe-area-inset-top)",
          }}
        >
          <nav
            className="vs-nav"
            style={{
              maxWidth: "var(--vs-reading)",
              margin: "0 auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              position: "relative",
            }}
            aria-label="Voicescape"
          >
            {isHome ? (
              // Landing page: the hero carries the logo, so keep an
              // invisible spacer to hold the row's balance (Brandon
              // 2026-09-15 — same rule the old Navbar carried).
              <span aria-hidden="true" style={{ flex: "1 1 200px", minWidth: 0 }} />
            ) : (
              <Link
                href="/"
                style={{
                  textDecoration: "none",
                  display: "inline-flex",
                  padding: "4px 0 4px 10px",
                  flex: "1 1 200px",
                  minWidth: 120,
                  maxWidth: 320,
                }}
                aria-label="Voicescape home"
              >
                <Logo size={44} fluid />
              </Link>
            )}
            {/* MAINNET pill (Phase 3, mockup v8) — desktop/tablet;
                phones keep the 375px row for pulse + beta + avatar. */}
            <span className="vs-mainnet-pill" aria-label="Hedera mainnet">MAINNET</span>
            {/* Desktop top nav (Phase 3): Explore/Agents/Create stay
                one tap away now that the bottom bar is social-first. */}
            <span className="vs-topnav-links">
              <Link href="/explore" className="vs-topnav-link"><T k="nav.explore" /></Link>
              <Link href="/agents" className="vs-topnav-link"><T k="nav.agents" /></Link>
              <button type="button" className="vs-topnav-link" onClick={() => tapDestination("create")}>
                <T k="nav.create" />
              </button>
            </span>
            <span
              className="vs-pulse-badge-wrap"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                minWidth: 0,
                // Never shrink below content: the Atlas badge is 171px
                // even pinned, and a squeezed wrap lets it overflow the
                // row (375px home measured 460px before this). The logo
                // spacer absorbs the shrink instead.
                flexShrink: 0,
              }}
            >
              <NetworkPulse />
              {/* Beta-tester pill (Dec 11 2026 Phase 2, mockup v8):
                  replaces the Town Hall link slot in the top bar —
                  Town Hall stays reachable in the More sheet and the
                  homepage footer. Independent builder, early access,
                  not affiliation. Jumps to the lab showcase. On
                  phones it shows on home only (375px row budget);
                  the Atlas badge it displaces lives in the footer. */}
              <Link
                href="/#lab"
                className={`vs-beta-badge${isHome ? " vs-beta-badge-home" : ""}`}
                aria-label="Beta tester — early access to Hedera Studio and Agent Lab. Jump to the lab showcase"
                title="Independent builder · early access, not affiliation or endorsement"
              >
                <span className="vs-beta-star" aria-hidden="true">✦</span>
                <T k="nav.betaTester" />
                <span className="vs-beta-long">
                  <T k="nav.betaLong" />
                </span>
              </Link>
            </span>
            <span className="vs-topbar-right" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {/* Wallet (with its notification bell) lives in the top bar
                  on desktop; on phones it moves into the More sheet
                  (vs-topbar-wallet hides <768px) so the 375px row stays
                  logo + pulse + avatar. Popover: the header is sticky,
                  so the connected-but-unsigned panel renders as a
                  dropdown under the account pill instead of stretching
                  the header over the hero (Dec 7 2026 phone test). */}
              <span className="vs-topbar-wallet">
                {/* Free door first (Dec 11 2026): code sign-in was hidden
                    behind the wallet-only navbar. Same session forms,
                    surfaced next to wallet connect; phones get it in
                    the More sheet below. */}
                {!isAuthenticated && <SignInButton variant="free" />}
                <WalletConnect popover />
              </span>
              {isAuthenticated && (
                <SignedInBadge username={signedInName} account={account} />
              )}
              {/* More stays reachable (Phase 3): notifications, phone
                  wallet/sign-in, Town Hall, language, install. The
                  unread dot is notifications — honest, never on
                  Messages. */}
              <button
                type="button"
                className="vs-topbar-more"
                aria-label={unread > 0 ? `More, ${unread} unread notifications` : "More"}
                aria-expanded={sheet === "more"}
                onClick={() => tapDestination("more")}
              >
                <MoreIcon />
                {unread > 0 && <span className="vs-dest-dot" aria-hidden="true" />}
              </button>
              <AvatarEntry account={account} compact />
            </span>
          </nav>
        </header>
      )}

      {showBar && (
        <>
          {/* Mobile bottom bar (C1/C2). Desktop gets the rail below. */}
          <nav
            className={`vs-bottombar${barHidden ? " is-hidden" : ""}`}
            aria-label="Primary"
          >
            {destButton("home", "/", <T k="nav.home" />, <HomeIcon filled={active === "home"} />)}
            {destButton("feed", "/#feed", <T k="nav.feed" />, <FeedIcon filled={active === "feed"} />)}
            {destButton("office", "/#office", <T k="nav.office" />, <OfficeIcon filled={active === "office"} />, { center: true })}
            {destButton("messages", "/messages", <T k="nav.messages" />, <MessagesIcon filled={active === "messages"} />)}
            {destButton("profile", profileHref, <T k="nav.profile" />, <ProfileIcon filled={active === "profile"} />)}
          </nav>

          {/* Desktop rail — mirrors the bar exactly (C2). */}
          <nav className="vs-rail" aria-label="Primary">
            <div className="vs-rail-dests">
              {destButton("home", "/", <T k="nav.home" />, <HomeIcon filled={active === "home"} />)}
              {destButton("feed", "/#feed", <T k="nav.feed" />, <FeedIcon filled={active === "feed"} />)}
              {destButton("office", "/#office", <T k="nav.office" />, <OfficeIcon filled={active === "office"} />, { center: true })}
              {destButton("messages", "/messages", <T k="nav.messages" />, <MessagesIcon filled={active === "messages"} />)}
              {destButton("profile", profileHref, <T k="nav.profile" />, <ProfileIcon filled={active === "profile"} />)}
              {destButton("explore", "/explore", <T k="nav.explore" />, <ExploreIcon filled={active === "explore"} />)}
              {destButton("agents", "/agents", <T k="nav.agents" />, <AgentsIcon filled={active === "agents"} />)}
              {destButton("create", null, <T k="nav.create" />, <CreateIcon />)}
              {destButton("more", null, <T k="nav.more" />, <MoreIcon />, { badge: true })}
            </div>
            <div className="vs-rail-foot">
              {isAuthenticated && (
                <SignedInBadge username={signedInName} account={account} compact />
              )}
              <AvatarEntry account={account} />
            </div>
          </nav>
        </>
      )}

      {sheet === "create" && (
        <Sheet label="Create" onClose={closeSheet}>
          <div className="vs-sheet-list">
            {CREATE_CHOICES.map((c) => (
              <Link key={c.href + c.title} href={c.href} className="vs-sheet-row" onClick={closeSheet}>
                <span className="vs-sheet-row-title">{c.title}</span>
                <span className="vs-sheet-row-sub">{createSub(c, account)}</span>
              </Link>
            ))}
          </div>
        </Sheet>
      )}

      {sheet === "more" && (
        <Sheet label="More" onClose={closeSheet}>
          {/* C3: the notifications behind the More dot — the same live
              list the bell reads. Signed out → an honest prompt, not a
              count; empty → the quiet state, never invented rows. */}
          <div className="vs-sheet-section">
            <div className="vs-sheet-section-head">
              <span>Notifications{unread > 0 ? ` (${unread > 9 ? "9+" : unread} unread)` : ""}</span>
              {unread > 0 && (
                <button type="button" className="vs-sheet-markread" onClick={markSeen}>
                  Mark all read
                </button>
              )}
            </div>
            {!account ? (
              <p className="vs-sheet-quiet">Connect a wallet to see your notifications.</p>
            ) : notifications.length === 0 ? (
              <p className="vs-sheet-quiet">Nothing yet — tips, replies, mentions, follows and sales will show up here.</p>
            ) : (
              <div className="vs-sheet-list">
                {notifications.slice(0, 5).map((n) => {
                  const isTip = (n.type ?? "tip") === "tip";
                  const href = isTip
                    ? `https://hashscan.io/mainnet/transaction/${n.txId ?? ""}`
                    : (n.url ?? "/forum");
                  const title = isTip
                    ? `Tip from ${n.from ? `${n.from.slice(0, 6)}…${n.from.slice(-4)}` : "unknown"}`
                    : (n.title ?? "Notification");
                  const sub = isTip ? `${n.amountHbar ?? "?"} ℏ` : (n.body ?? "");
                  return (
                    <a
                      key={n.txId ?? n.id ?? href}
                      href={href}
                      target={isTip ? "_blank" : undefined}
                      rel={isTip ? "noreferrer" : undefined}
                      className="vs-sheet-row"
                      onClick={closeSheet}
                    >
                      <span className="vs-sheet-row-title">{title}</span>
                      {sub && <span className="vs-sheet-row-sub">{sub}</span>}
                    </a>
                  );
                })}
              </div>
            )}
          </div>
          {MORE_GROUPS.map((g) => (
            <div key={g.heading} className="vs-sheet-group">
              <div className="vs-sheet-group-head">{g.heading}</div>
              <div className="vs-sheet-list">
                {g.hrefs.map((href) => {
                  const r = MORE_ROWS.find((row) => row.href === href);
                  return r ? moreRow(r) : null;
                })}
                {g.heading === "About" && (
                  <a href={SUPPORT_HREF} target="_blank" rel="noopener noreferrer" className="vs-sheet-row" onClick={closeSheet}>
                    <span className="vs-sheet-row-title">
                      <T k="nav.support" /> ↗
                    </span>
                    <span className="vs-sheet-row-sub">Customer support on Discord</span>
                  </a>
                )}
              </div>
            </div>
          ))}
          <div className="vs-sheet-tools">
            {/* Phones: the wallet lives here (the top-bar wallet hides
                <768px). Desktop hides this row — the top bar has it. */}
            <div className="vs-sheet-wallet">
              {!isAuthenticated && <SignInButton variant="free" />}
              <WalletConnect />
            </div>
            <InstallAppButton />
            <LanguageSelector />
          </div>
        </Sheet>
      )}
    </>
  );
}
