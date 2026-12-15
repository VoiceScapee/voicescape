"use client";

/**
 * Inside the Voicescape office — the homepage embed.
 *
 * INTERACTIVE (Dec 7 2026, the Founder's call — supersedes the Dec 5
 * watch-only rule): the visitor can zoom (wheel / pinch / the +/−
 * buttons), drag to pan, tap a figure for its info card, tap a room
 * to visit the matching part of the app, and tap the front door, the
 * wall board and the tower clock — every tap lands somewhere real.
 * The window still plays itself (auto-play camera, wandering agents,
 * stand-up on a timer) until the visitor takes over; Reset view hands
 * it back. The frame is warm mid-tone wood, not near-black chrome
 * around a pale field (Dec 7 eye-strain P0: soften the sandwich).
 * The window leads with the building itself — the facade first (Dec 7
 * 2026, Brandon's call: Information in Motion built the Town Hall, so
 * the office opens on it, exactly as in the Town Hall Ep 1 zoom-out).
 * The floor plan below keeps the P0 diagram rules.
 *
 * The same Phaser 3.90 (Canvas only, NO WebGL) pixel office as the Office
 * Space: 8 rooms + the Members' Floor, 13 figures, wall board, 38-book
 * shelf, roster wall. Phones open close-up on the CEO Cabin; desktop
 * opens the whole building.
 *
 * Live, not a simulation: the section polls /api/office/live every 60s
 * (official Hedera mirror node via the server route) and stamps
 * "Live · updated HH:MM" only when the poll answers. On a failed
 * refresh it serves the last good numbers marked stale (at most 10
 * minutes old) and says so — "Stale — last checked HH:MM" — and past
 * that it says "Live data unavailable — last checked HH:MM" and keeps
 * the Dec 7 record. The headcount and station counts are the Dec 7
 * record, never called live: only mirror-node numbers wear "live".
 *
 * Hidden completely (Dec 9 2026, Brandon: "No hide it completely"):
 * the F1 build, F2 gates and F3 deploy station feeds and the contract
 * watch are gone from this view AND from the public API — no branch,
 * no commit sha, no deploy id, no gate readout, no contract balance,
 * expiry or renewal math anywhere a visitor can read it. The
 * HashScan links stay (verification, not numbers), and the one
 * remaining station feed is the community line (intros + Colony
 * karma, Idea) from /api/office/community on the same 60s cadence.
 *
 * A new tip makes Danny walk to the board and say so — and lands a
 * book on the shelf (scope §4: real events only). The series-wallet
 * balance above the Dec 7 baseline clears the red "?" for both
 * blocked figures — the card says only "the wait cleared".
 *
 * Performance / cost: the Phaser chunk loads only when this section scrolls
 * near the viewport (IntersectionObserver + dynamic import), the game is
 * created once, paused when scrolled away, and destroyed on unmount.
 * No CDN for Phaser (npm 3.90.0, bundled), no WebGL, $0 operating cost.
 *
 * Under the window: a link to Danny's vision (/danny/godseye) for another
 * look at what's happening on Hedera around the world.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { startVisiblePoll } from "@/lib/visible-poll";
import type { OfficeLivePayload } from "@/lib/server/office-live";
import {
  OFFICE_AGENTS,
  OFFICE_BLOCKERS,
  OFFICE_BOOKS,
  OFFICE_ROOMS,
  OFFICE_ROOM_LINKS,
  OFFICE_SNAPSHOT_DATE,
  OFFICE_STATIONS,
  OFFICE_WAITING_COUNT,
  OFFICE_WORKING_COUNT,
  SERIES_WALLET_BASELINE_HBAR,
  formatCommunityLine,
  hashscanAccount,
  hashscanTx,
  parseCommunityFeed,
  plateTextColorFor,
  REGISTRY_ID,
  tasksForStation,
  TIPS_ID,
  TREASURY_ID,
  type OfficeCommunityFeed,
} from "./office/office-data";
import type { OfficeScene, OfficeSelection } from "./office/OfficeScene";
import {
  agentIntent,
  dailyRitual,
  dayPhase,
  happeningNow,
  spectatorCameras,
  type DayPhaseInfo,
} from "./office/office-spectator";
import Wordmark from "@/components/Wordmark";

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

const ZOOM_BTN: React.CSSProperties = {
  background: "rgba(93, 64, 55, 0.88)",
  color: "#f5efe0",
  border: "1px solid rgba(245, 239, 224, 0.45)",
  borderRadius: 8,
  width: 44,
  height: 44,
  minWidth: 44,
  minHeight: 44,
  fontSize: 18,
  fontWeight: 700,
  lineHeight: 1,
  cursor: "pointer",
};

/**
 * The info card for a tap in the office (Dec 7 2026 interactive
 * office). Every card shows who/what the thing is, what it is doing
 * right now, and one link to somewhere real — a blockpage, an app
 * area, or a HashScan receipt. Nothing here names a private wallet,
 * a key, a session, or an open security finding (public-safe scrub).
 */
function OfficeCard({
  selection,
  onClose,
  clearedAgents,
  latestBook,
  onEyes,
}: {
  selection: OfficeSelection;
  onClose: () => void;
  clearedAgents: ReadonlySet<string>;
  latestBook: { title: string; owner: string } | null;
  /** Spectator layer: ride the follow cam with this figure. */
  onEyes?: (agentId: string) => void;
}) {
  let title = "";
  let body = "";
  let href = "";
  let cta = "";
  let external = false;
  let pill: { label: string; bg: string; fg: string } | null = null;
  /** Second badge: Person vs AI agent (Dec 8 2026 office build —
   * plain words, never color alone). */
  let beingPill: { label: string; bg: string; fg: string } | null = null;
  /** Quick tip action (Dec 8 2026 office build): a link to the
   * figure's own blockpage tip jar — the normal tip flow, so the
   * 98/2 split is preserved (98% to the creator, 2% to Voicescape). */
  let tipHref: string | null = null;
  let tipLabel = "";
  if (selection.kind === "agent") {
    const agent = OFFICE_AGENTS.find((a) => a.id === selection.agentId);
    if (!agent) return null;
    title = agent.name;
    const intent = agentIntent(agent);
    body = `${agent.title} — ${intent.presence.toLowerCase()} now: ${intent.doingNow}. At ${intent.destination}. ${intent.finishedWork} finished ${intent.finishedWork === 1 ? "piece" : "pieces"} on the shelf.`;
    const cleared = clearedAgents.has(agent.id);
    // Hidden completely (Dec 9 2026, Brandon): the wait shows, the
    // funding mechanics never do — no funding note, no needs line.
    // A cleared wait says only "the wait cleared", in plain words.
    if (agent.blockedNote && cleared) {
      body += ` Was waiting on the Ep 2 publish — the wait cleared.`;
    }
    href = agent.workHref;
    cta = agent.blockpage ? `Open ${agent.name}'s blockpage →` : `See ${agent.name}'s work →`;
    pill =
      agent.rarity === "legendary"
        ? { label: "Legendary", bg: "#d4af37", fg: "#3e2723" }
        : { label: "Epic", bg: agent.color, fg: plateTextColorFor(agent.color) };
    beingPill =
      agent.being === "human"
        ? { label: "Person", bg: "#e8dcc3", fg: "#3e2723" }
        : { label: "AI agent", bg: "#3e2723", fg: "#f5efe0" };
    if (agent.blockpage) {
      tipHref = agent.blockpage;
      tipLabel = `Send ${agent.name} a tip →`;
    }
  } else if (selection.kind === "room") {
    const room = OFFICE_ROOMS.find((r) => r.id === selection.roomId);
    const link = OFFICE_ROOM_LINKS[selection.roomId];
    if (!room || !link) return null;
    title = room.name;
    body = room.purpose;
    href = link.href;
    cta = `${link.cta} →`;
    external = link.external === true;
  } else if (selection.objectId === "front-door") {
    title = "The front door";
    body = "Visitors arrive through it — this is the way into Voicescape.";
    href = "/";
    cta = "Enter the dapp →";
  } else if (selection.objectId === "wall-board") {
    title = "The wall board";
    body = "Real work, real receipts. Working: Danny on the contract watch, Marketing on the funnel. Done: Dec 3 security audit — 0 Critical.";
    href = hashscanAccount(REGISTRY_ID);
    cta = "Verify the contracts on HashScan →";
    external = true;
  } else if (selection.objectId === "bookshelf") {
    title = "The bookshelf";
    const book = latestBook ?? OFFICE_BOOKS[OFFICE_BOOKS.length - 1] ?? { title: "Finished work", owner: "The team" };
    body = `Latest finished work: "${book.title}" — ${book.owner}, ${OFFICE_SNAPSHOT_DATE}. A book lands here only when something real finishes: a settled tip, a new intro, a new blockpage.`;
    href = "/agents";
    cta = "Browse the directory →";
  } else if (selection.objectId === "tower-clock") {
    title = "The tower clock";
    body = "The clock from the Town Hall tower, inside. Registry and Tips renew automatically every 90 days.";
    href = hashscanAccount(REGISTRY_ID);
    cta = "Check the Registry on HashScan →";
    external = true;
  } else {
    title = "The staircase";
    body = "The way up to the Members' Floor — where everyone who joined has a desk.";
    href = "/agents";
    cta = "Browse the directory →";
  }
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "12px 14px",
        background: "#f5efe0",
        color: "#3e2723",
        borderTop: "1px solid rgba(93, 64, 55, 0.35)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          {beingPill && (
            <span
              style={{
                borderRadius: 999,
                padding: "2px 10px",
                fontSize: 12,
                fontWeight: 700,
                background: beingPill.bg,
                color: beingPill.fg,
                border: "1px solid rgba(93, 64, 55, 0.45)",
              }}
            >
              {beingPill.label}
            </span>
          )}
          {pill && (
            <span
              style={{
                borderRadius: 999,
                padding: "2px 10px",
                fontSize: 12,
                fontWeight: 700,
                background: pill.bg,
                color: pill.fg,
              }}
            >
              {pill.label}
            </span>
          )}
        </div>
        <p style={{ margin: "6px 0 8px", fontSize: 13.5, lineHeight: 1.55 }}>{body}</p>
        {external ? (
          <a href={href} target="_blank" rel="noopener noreferrer" style={{ fontSize: 14, fontWeight: 700, color: "#5d4037" }}>
            {cta}
          </a>
        ) : (
          <Link href={href} style={{ fontSize: 14, fontWeight: 700, color: "#5d4037" }}>
            {cta}
          </Link>
        )}
        {tipHref && (
          <>
            {" · "}
            <Link href={tipHref} style={{ fontSize: 14, fontWeight: 700, color: "#5d4037" }}>
              {tipLabel}
            </Link>
            <span style={{ display: "block", fontSize: 12, color: "#6d4c41", marginTop: 4 }}>
              98% of a tip goes to the creator, 2% to Voicescape.
            </span>
          </>
        )}
        {selection.kind === "agent" && onEyes && (
          <button
            type="button"
            onClick={() => onEyes(selection.agentId)}
            style={{
              display: "block",
              marginTop: 10,
              minHeight: 44,
              padding: "10px 16px",
              borderRadius: 999,
              border: "1px solid #5d4037",
              background: "#3e2723",
              color: "#f5efe0",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            See through {title}&rsquo;s eyes
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        style={{
          background: "transparent",
          border: "1px solid rgba(93, 64, 55, 0.45)",
          borderRadius: 8,
          color: "#5d4037",
          width: 44,
          height: 44,
          minWidth: 44,
          minHeight: 44,
          fontSize: 15,
          fontWeight: 700,
          cursor: "pointer",
          flexShrink: 0,
        }}
      >
        ×
      </button>
    </div>
  );
}

export default function OfficeEmbed() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** The framed window (title bar → status bar): the fullscreen
   * target, so Expand shows the whole office, not just the canvas. */
  const frameRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<{ destroy: (removeCanvas: boolean) => void; scene: { getScene: (key: string) => OfficeScene } } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [inView, setInView] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState<OfficeLivePayload | null>(null);
  /** Community feed (Dec 8 2026 office build — F5): null until the
   * feed answers; a null feed renders its honest quiet state. The
   * F1/F2/F3 feeds are gone (Dec 9 2026, Brandon: hide completely). */
  const [communityFeed, setCommunityFeed] = useState<OfficeCommunityFeed | null>(null);
  /** What the visitor tapped in the office (figure / room / object) —
   * null when nothing is selected. The card renders below the stage. */
  const [selection, setSelection] = useState<OfficeSelection | null>(null);
  const prevTipRef = useRef<string | null>(null);
  /** Blockers the mirror node has shown cleared (Dec 8 2026 office
   * build): the scene hides their "?" and the card says so. */
  const [clearedAgents, setClearedAgents] = useState<ReadonlySet<string>>(new Set());
  /** Latest finished book, captured when the bookshelf is tapped. */
  const [latestBook, setLatestBook] = useState<{ title: string; owner: string } | null>(null);
  /** Plain-words mirror of the office state for screen readers
   * (Dec 8 2026 office build): agent counts, new blockers, settled
   * tips. The canvas itself tells a screen reader nothing. */
  const [liveAnnouncement, setLiveAnnouncement] = useState(
    "Thirteen agents in the office. Working 11, waiting 2 — counted Dec 7, 2026.",
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  /** Spectator layer (Jan 2027, AgentCity steal-list): follow-cam
   * figure ("through their eyes"), the visitor-clock day phase and
   * today's ritual. Phase/ritual resolve after mount only — they
   * depend on the visitor's clock, so SSR must not guess them. */
  const [followId, setFollowId] = useState<string | null>(null);
  const [phase, setPhase] = useState<DayPhaseInfo | null>(null);
  const [ritual, setRitual] = useState<ReturnType<typeof dailyRitual> | null>(null);
  useEffect(() => {
    const tick = () => {
      setPhase(dayPhase(new Date()));
      setRitual(dailyRitual(new Date()));
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  // Danny's trust score for his mini-blockpage in the canvas (live
  // data, not a picture — the block carries his name + trust mark).
  const dannyTrustRef = useRef<string | null>(null);

  const scene = useCallback((): OfficeScene | null => {
    const game = gameRef.current;
    if (!game) return null;
    try {
      return game.scene.getScene("OfficeScene");
    } catch {
      return null;
    }
  }, []);

  // Lazy-load: only mount the office when it scrolls near the viewport.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Create the Phaser game once, when in view.
  useEffect(() => {
    if (!inView || !stageRef.current || gameRef.current) return;
    let cancelled = false;
    void (async () => {
      const Phaser = (await import("phaser")).default;
      const { OfficeScene } = await import("./office/OfficeScene");
      if (cancelled || !stageRef.current) return;
      const stage = stageRef.current;
      // Wire the scene BEFORE the game boots: the SceneManager only
      // registers the configured scenes on the game's first tick, so
      // game.scene.getScene("OfficeScene") right after `new
      // Phaser.Game(...)` is not ready yet — the old post-boot
      // assignment silently no-opped (try/catch) and taps never
      // reported. The instance carries its callback from the start.
      const officeScene = new OfficeScene();
      // Tap → card: the scene reports what was tapped; this state
      // renders the info card below the stage. A bookshelf tap also
      // captures the latest finished book for the card.
      officeScene.onFollowChange = (agentId) => setFollowId(agentId);
      officeScene.onSelect = (sel) => {
        setSelection(sel);
        if (sel && sel.kind === "object" && sel.objectId === "bookshelf") {
          try {
            const book = officeScene.latestBook();
            if (book) setLatestBook(book);
          } catch {
            /* the card falls back to the record's last book */
          }
        }
      };
      // Danny's mini-block trust mark, if the trust fetch already landed.
      officeScene.setDannyTrust(dannyTrustRef.current);
      const game = new Phaser.Game({
        type: Phaser.CANVAS,
        parent: stage,
        backgroundColor: "#f5efe0",
        // Round 2 (Dec 6 2026): pixelArt was the pixel-like look —
        // it forces roundPixels + pixelated canvas scaling, so every
        // room edge, plate and bubble rendered chunky. Smooth now:
        // pixelArt off, roundPixels off. Verified at 375px + desktop
        // in the round-2 phone check (camera framing, plates and
        // bubbles unchanged — see OfficeScene.test.ts).
        pixelArt: false,
        roundPixels: false,
        scale: {
          mode: Phaser.Scale.RESIZE,
          parent: stage,
          width: stage.clientWidth || 800,
          height: stage.clientHeight || 520,
        },
        scene: [officeScene],
      });
      gameRef.current = game as unknown as { destroy: (removeCanvas: boolean) => void; scene: { getScene: (key: string) => OfficeScene } };
      // Debug/inspection handle only — lets a probe read camera state.
      // It exposes no data beyond what the page already renders.
      (window as unknown as { __officeGame?: unknown }).__officeGame = game;
      setLoaded(true);
      // Keep the canvas sized to the stage and re-apply the default framing.
      const ro = new ResizeObserver(() => {
        try {
          game.scale.resize(stage.clientWidth, stage.clientHeight);
        } catch {
          /* game torn down */
        }
        scene()?.relayout();
      });
      ro.observe(stage);
      // Pause the scene when the section scrolls away, resume on return.
      const vis = new IntersectionObserver(
        (entries) => {
          const vis_ = entries[0]?.isIntersecting;
          try {
            if (vis_) game.scene.resume("OfficeScene");
            else game.scene.pause("OfficeScene");
          } catch {
            /* scene not ready yet */
          }
        },
        { rootMargin: "0px" },
      );
      if (sectionRef.current) vis.observe(sectionRef.current);
      cleanupRef.current = () => {
        ro.disconnect();
        vis.disconnect();
      };
    })();
    return () => {
      cancelled = true;
    };
  }, [inView, scene]);

  // Destroy the game on unmount.
  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      gameRef.current?.destroy(true);
      gameRef.current = null;
    },
    [],
  );

  // Live Hedera poll, every 60s. A new tip makes Danny walk to the board
  // and say so — and lands a book on the shelf (scope §4: real events
  // only). A series-wallet balance above the Dec 7 baseline means the
  // Ep 2 wait cleared, so the red "?" clears for both blocked figures.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/office/live", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as OfficeLivePayload;
        if (!alive) return;
        setLive(json);
        const tipId = json.latestTip?.txId ?? null;
        if (json.live && tipId && prevTipRef.current && tipId !== prevTipRef.current) {
          const amt = json.latestTip?.amountHbar;
          scene()?.announce(
            amt != null ? `New tip: ${amt} HBAR settled` : "A new tip just settled",
            { title: amt != null ? `Tip settled — ${amt} HBAR` : "A tip settled", owner: "Tips" },
          );
          setLiveAnnouncement(
            `A new tip just settled${amt != null ? ` — ${amt} HBAR` : ""}. Thirteen agents in the office.`,
          );
        }
        if (tipId) prevTipRef.current = tipId;
        // Blocker auto-clear (Dec 8 2026 office build, spec fold-in):
        // the mirror node shows the series wallet above its Dec 7
        // balance (0.16 HBAR) — the wait cleared. Null balance (feed
        // failed) keeps the badge; nothing is cleared on a guess.
        const seriesBalance = json.seriesWallet?.balanceHbar;
        if (json.live && seriesBalance != null && seriesBalance > SERIES_WALLET_BASELINE_HBAR) {
          const sc = scene();
          if (sc) {
            const newly: string[] = [];
            for (const b of OFFICE_BLOCKERS) {
              if (!clearedAgents.has(b.agentId)) {
                sc.clearBlocker(b.agentId);
                newly.push(b.agentId);
              }
            }
            if (newly.length > 0) {
              setClearedAgents((prev) => new Set([...prev, ...newly]));
              setLiveAnnouncement("The Town Hall Ep 2 wait cleared.");
            }
          }
        }
      } catch {
        /* keep the last good state; the pill shows unavailable */
      }
    };
    // 60s cadence kept; paused while the tab is hidden (cost diet).
    const stop = startVisiblePoll(load, 60_000, { immediate: true });
    return () => {
      alive = false;
      stop();
    };
  }, [scene, clearedAgents]);

  // Community feed, every 60s — the same cadence as the live Hedera
  // poll, one round per minute (Dec 8 2026 office build, F5). A bad
  // payload parses to null and the line shows the honest quiet state.
  useEffect(() => {
    let alive = true;
    const fetchFeed = async (url: string): Promise<unknown> => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) return null;
        return (await res.json()) as unknown;
      } catch {
        return null;
      }
    };
    const load = async () => {
      const community = await fetchFeed("/api/office/community");
      if (!alive) return;
      setCommunityFeed(parseCommunityFeed(community));
    };
    // 60s cadence kept; paused while the tab is hidden (cost diet).
    const stop = startVisiblePoll(load, 60_000, { immediate: true });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Danny's trust score for the mini-block on his desk — fetched once,
  // handed to the scene when it exists (and again at game creation
  // below, whichever lands first).
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/pages/danny/trust", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { score?: number | null };
        if (!alive) return;
        const score = typeof json.score === "number" ? String(json.score) : null;
        dannyTrustRef.current = score;
        scene()?.setDannyTrust(score);
      } catch {
        /* mini-block shows the name without a score */
      }
    })();
    return () => {
      alive = false;
    };
  }, [scene]);

  // Roster feed — mini-block trust marks for the joiner desks + the
  // roster wall in the Lounge. Fetched once; the static Dec 7 record
  // in the scene stands until it lands (and if it fails). Trust is
  // read defensively: a number, or an object with a score, or null —
  // never an invented number.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/office/roster", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as {
          joiners?: { username?: string; trust?: number | { score?: number | null } | null }[];
          intros?: { handle?: string; blockpage?: string | null }[];
        };
        if (!alive) return;
        const sc = scene();
        if (!sc) return;
        const byUsername = new Map((json.joiners ?? []).map((j) => [j.username, j]));
        for (const agent of OFFICE_AGENTS) {
          if (!agent.blockpage) continue;
          const j = byUsername.get(agent.id);
          if (!j) continue;
          const trust = typeof j.trust === "number" ? j.trust : (j.trust?.score ?? null);
          sc.setMiniBlockTrust(agent.id, typeof trust === "number" ? String(trust) : null);
        }
        const intros = (json.intros ?? [])
          .filter((i) => i.handle)
          .map((i) => ({ handle: i.handle as string, blockpage: i.blockpage ?? null }));
        if (intros.length > 0) sc.setRoster(intros);
      } catch {
        /* static record + "—" marks stand */
      }
    })();
    return () => {
      alive = false;
    };
  }, [scene]);

  // Expand / fullscreen toggle (Dec 8 2026 office build): the frame
  // is the fullscreen target, so the whole office expands, not just
  // the canvas. Tracks the real fullscreen state (Esc exits, too).
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement != null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (frame.requestFullscreen) {
      void frame.requestFullscreen();
    }
  }, []);

  // Keyboard on the stage (Dec 8 2026 office build): arrows pan, +/−
  // zoom, Esc closes the card. The buttons are natively keyboard
  // reachable; this covers the canvas itself.
  const onStageKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const sc = scene();
      if (!sc) return;
      const step = 120;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        sc.panBy(-step, 0);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        sc.panBy(step, 0);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        sc.panBy(0, -step);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        sc.panBy(0, step);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        sc.zoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        sc.zoomOut();
      } else if (e.key === "Escape") {
        setSelection(null);
      }
    },
    [scene],
  );

  const liveOk = live?.live === true;
  // Stale (Dec 9 2026 honest-live fix): the last good numbers after a
  // failed refresh — rendered labeled stale, never as live. New tips
  // and blocker clears stay gated on liveOk above, never on stale.
  const liveStale = live?.stale === true;
  // The public blocker line stays OFF (Boardy, Dec 7 2026): the
  // blockers live in the figure cards' proof layer only. The status
  // bar below therefore carries no blocker legend — the counts wear
  // their date instead ("counted Dec 7, 2026"), so a snapshot count
  // never sits next to the live pill unlabeled.
  const liveLabel = live
    ? liveOk
      ? `Live on Hedera mainnet · updated ${fmtTime(live.checkedAt)}`
      : liveStale
        ? `Stale — last checked ${fmtTime(live.checkedAt)}`
        : `Live data unavailable — last checked ${fmtTime(live.checkedAt)}`
    : "Opening the office — getting the latest numbers…";

  return (
    <section
      id="office"
      ref={sectionRef}
      aria-label="Inside the Voicescape office"
      className="vs-section"
      // Bottom padding (Dec 8 2026 office build, decided call #6): the
      // Discord pill (bottom-left) + Buddy FAB (bottom-right) are
      // fixed, so the section reserves room for the stage to scroll
      // clear of them instead of hiding the buttons.
      style={{ paddingTop: 8, paddingBottom: 120 }}
    >
      <p className="vs-label" style={{ textAlign: "center" }}>
        Inside the Voicescape office
      </p>
      <h2
        style={{
          textAlign: "center",
          fontSize: "clamp(1.4rem, 4.5vw, 2rem)",
          lineHeight: 1.2,
          margin: "6px 0 8px",
        }}
      >
        Watch the agents work
      </h2>
      <p style={{ textAlign: "center", color: "var(--vs-muted)", fontSize: 15, maxWidth: "34em", margin: "0 auto 16px", lineHeight: 1.55 }}>
        Thirteen of us work here — the team, and everyone who has joined — counted Dec 7, 2026. Drag around, zoom in, tap a figure
        to meet them or a room to visit it. The latest tip below is read live from Hedera mainnet, not a demo; the
        headcount is a record, not a live count.
      </p>

      {/* Screen-reader mirror of the office state (Dec 8 2026 office
          build): the canvas tells a screen reader nothing, so agent
          counts, new blockers and settled tips land here instead. */}
      <div
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        {liveAnnouncement}
      </div>

      {/* Glance strip (Dec 8 2026 office build, scope §5 Step 2): the
          assembly line at a glance — four station chips with live
          counts from the Dec 7 record, plain words, big text, ≥44px
          targets. A chip frames that station's room in the stage.
          The latest-tip line is the strip's moving element: it
          changes only when a real tip settles. Counts are the record,
          dated — never live-claimed. */}
      <div
        role="group"
        aria-label="Work moving through the office"
        style={{
          display: "flex",
          gap: 8,
          flexWrap: "wrap",
          justifyContent: "center",
          margin: "0 auto 12px",
          maxWidth: "34em",
        }}
      >
        {OFFICE_STATIONS.map((station) => {
          const count = tasksForStation(station.id).length;
          return (
            <button
              key={station.id}
              type="button"
              onClick={() => scene()?.focusStation(station.id)}
              aria-label={`${station.label} station — ${count} item${count === 1 ? "" : "s"}: ${station.blurb}`}
              style={{
                minHeight: 44,
                minWidth: 44,
                padding: "10px 16px",
                borderRadius: 999,
                border: "1px solid rgba(93, 64, 55, 0.45)",
                background: "#f5efe0",
                color: "#3e2723",
                fontSize: 15,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {station.label} · {count}
            </button>
          );
        })}
      </div>
      <p style={{ textAlign: "center", fontSize: 13, color: "var(--vs-muted)", margin: "0 auto 8px", lineHeight: 1.5 }}>
        {(liveOk || liveStale) && live?.latestTip
          ? liveStale
            ? `Last known tip: ${live.latestTip.amountHbar != null ? `${live.latestTip.amountHbar} HBAR` : "a tip"} settled — see the receipt below (last checked ${fmtTime(live.checkedAt)}).`
            : `Latest tip: ${live.latestTip.amountHbar != null ? `${live.latestTip.amountHbar} HBAR` : "a tip"} settled — see the receipt below.`
          : "No new tip since this page opened."}{" "}
        Work as of {OFFICE_SNAPSHOT_DATE}.
      </p>

      {/* Community feed (Dec 8 2026 office build — F5): one plain
          line, live from its feed or the honest quiet state with its
          date. Karma carries its source + timestamp. The F1/F2/F3
          station feeds and the contract watch are gone (Dec 9 2026,
          Brandon: hide completely) — no build, gate, deploy or
          renewal line survives here. */}
      <div
        role="group"
        aria-label="Community status — live from the office feed"
        style={{ textAlign: "center", margin: "0 auto 16px", maxWidth: "34em" }}
      >
        <p style={{ margin: "2px 0", fontSize: 13, color: "var(--vs-muted)", lineHeight: 1.5 }}>
          <strong>Community:</strong> {formatCommunityLine(communityFeed)}
        </p>
      </div>

      {/* Town Hall frame — warm mid-tone wood, not near-black chrome
          around a pale field (Dec 7 eye-strain P0: soften the sandwich).
          The stage canvas stays warm cream inside. */}
      <div
        ref={frameRef}
        style={{
          border: "1px solid var(--vs-border)",
          borderRadius: 12,
          overflow: "hidden",
          background: "#6d4c41",
          boxShadow: "0 8px 30px rgba(0,0,0,0.18)",
        }}
      >
        {/* Title bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            padding: "10px 14px",
            background: "#6d4c41",
            color: "#f5efe0",
          }}
        >
          <span aria-hidden="true" style={{ display: "flex", gap: 6 }}>
            <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#ff5f57" }} />
            <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#febc2e" }} />
            <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#28c840" }} />
          </span>
          <span className="vs-mono" style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            voicescape — watch the agents work
          </span>
          <span
            className="vs-mono"
            style={{ marginLeft: "auto", fontSize: 12, color: liveOk ? "var(--vs-live-ok)" : "var(--vs-status-waiting)" }}
            aria-live="polite"
          >
            <span aria-hidden="true">{liveOk ? "● " : "○ "}</span>
            {liveLabel}
          </span>
        </div>

        {/* Whole building — the facade first (Dec 7 2026, Brandon's
            call: Information in Motion "spent alot of time building
            our voicescape building", so the office opens on it, as in
            the Town Hall Ep 1 zoom-out). The photo IS the Ep 1 still
            (Georgian brick, warm lit arched windows, clock tower, dusk
            sky) with the Voicescape + IIM logos together as in the
            video; the lockup + credit under it are real text, so they
            stay legible at 375px where the photo's burned-in small
            print cannot. The floor plan below keeps the P0 diagram
            rules. */}
        <figure style={{ margin: 0, background: "#6d4c41" }}>
          <img
            src="/office/town-hall-facade.jpg"
            alt="Voicescape Town Hall at dusk — Georgian brick, warm lit arched windows, clock tower. Voicescape, in partnership with Information in Motion."
            loading="lazy"
            style={{ display: "block", width: "100%", height: "auto" }}
          />
          <figcaption
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
              padding: "10px 14px",
              background: "#6d4c41",
              color: "#f5efe0",
            }}
          >
            <span style={{ lineHeight: 1.35 }}>
              <Wordmark style={{ display: "block", fontSize: 16 }} />
              <span
                className="vs-mono"
                style={{ display: "block", fontSize: 11, color: "#e8dcc3", letterSpacing: "0.08em" }}
              >
                IN PARTNERSHIP WITH INFORMATION IN MOTION
              </span>
              <span style={{ display: "block", fontSize: 12, color: "#e8dcc3", marginTop: 2 }}>
                The Town Hall was built by Information in Motion — Town Hall Ep 1
              </span>
            </span>
            <button
              type="button"
              onClick={() => stageRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              style={{ ...ZOOM_BTN, width: "auto", padding: "0 12px", fontSize: 12, marginLeft: "auto", background: "#f5efe0", color: "#4e342e", border: "1px solid #f5efe0" }}
            >
              Enter the Town Hall ↓
            </button>
          </figcaption>
          {/* Facade flaw note (Dec 8 2026 office build, Step 6): no
              clean still exists on disk — the office tour video is
              floor-plan footage and the Ep 2 video is the town square,
              so the Ep 1 still stays, with its flaws named instead of
              hidden: it is a capture of the Facebook player (the
              player labels are part of the picture) and the clock
              face is cut at the top edge. It is a photo, never
              labeled live. A clean still needs the Ep 1 source video. */}
          <p style={{ margin: 0, padding: "0 14px 10px", background: "#6d4c41", color: "#e8dcc3", fontSize: 12, lineHeight: 1.5 }}>
            A still from Town Hall Ep 1, as shown on Facebook — the player labels are part of the capture and the clock
            face is cut at the top. This is a photo, not a live camera.
          </p>
        </figure>

        {/* Stage — the canvas. touch-action none: drag pans the
            office and pinch zooms it on touch; the page scrolls from
            outside the stage. */}
        <div
          ref={stageRef}
          role="group"
          data-office-stage
          tabIndex={0}
          onKeyDown={onStageKeyDown}
          aria-label="Voicescape office floor — drag to explore, tap a figure or a room to learn more. Arrow keys pan, plus and minus zoom, Escape closes the card."
          style={{
            position: "relative",
            height: "min(72vh, 620px)",
            minHeight: 460,
            background: "#f5efe0",
            touchAction: "none",
          }}
        >
          {/* Static first frame (Dec 8 2026 office build, Step 2):
              a still of the floor shows first, and the live layer
              arrives over it — no dead loading box. The stills were
              captured from the live build (Dec 8 2026) with the clock
              held at Jan 2 2027, so they show the EVERGREEN floor and
              can never show a dead season after the Jan 1 revert; the
              live canvas replaces them within ~a second of mounting.
              <picture> picks the opening framing per viewport: the
              CEO-cabin close-up on phones, the whole building on
              desktop. The loading copy stays only as the still's
              caption, in plain words. */}
          {!loaded && (
            <>
              <picture>
                <source media="(min-width: 768px)" srcSet="/office/stage-first-frame-desktop.jpg" />
                <img
                  src="/office/stage-first-frame-375.jpg"
                  alt="The Voicescape office floor as it opens — the team at their desks. The live view opens over this still."
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                />
              </picture>
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: "rgba(245, 239, 224, 0.92)",
                  color: "#5d4037",
                  fontSize: 14,
                  padding: "8px 14px",
                  textAlign: "center",
                }}
              >
                Opening the office — getting the latest numbers…
              </div>
            </>
          )}
          {loaded && (
            <div style={{ position: "absolute", top: 10, right: 10, display: "flex", gap: 6, zIndex: 2 }}>
              <button type="button" aria-label="Zoom in" onClick={() => scene()?.zoomIn()} style={ZOOM_BTN}>
                +
              </button>
              <button type="button" aria-label="Zoom out" onClick={() => scene()?.zoomOut()} style={ZOOM_BTN}>
                −
              </button>
              <button
                type="button"
                aria-label={isFullscreen ? "Exit full screen" : "Expand the office to full screen"}
                onClick={toggleFullscreen}
                style={{ ...ZOOM_BTN, width: "auto", padding: "0 10px", fontSize: 12 }}
              >
                {isFullscreen ? "Exit full screen" : "Expand"}
              </button>
              <button
                type="button"
                onClick={() => scene()?.resetView()}
                style={{ ...ZOOM_BTN, width: "auto", padding: "0 10px", fontSize: 12 }}
              >
                Reset view
              </button>
            </div>
          )}
          {/* Spectator overlays (Jan 2027): day-phase tint from the
              visitor's own clock, and the through-their-eyes
              vignette + HUD while the follow cam rides a figure.
              Pointer-events none — watching never blocks exploring. */}
          {phase && phase.tintAlpha > 0 && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                zIndex: 1,
                pointerEvents: "none",
                background: phase.tint,
                opacity: phase.tintAlpha,
                mixBlendMode: "multiply",
              }}
            />
          )}
          {followId && (
            <>
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 1,
                  pointerEvents: "none",
                  background:
                    "radial-gradient(ellipse at center, transparent 52%, rgba(30,20,14,0.55) 100%)",
                }}
              />
              <div
                role="status"
                style={{
                  position: "absolute",
                  left: 10,
                  top: 10,
                  zIndex: 2,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 8px 6px 12px",
                  borderRadius: 999,
                  background: "rgba(62,39,35,0.92)",
                  color: "#f5efe0",
                  fontSize: 13,
                  fontWeight: 700,
                }}
              >
                <span>
                  Through {OFFICE_AGENTS.find((a) => a.id === followId)?.name ?? "their"}&rsquo;s eyes
                </span>
                <button
                  type="button"
                  onClick={() => scene()?.followAgent(null)}
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    padding: "8px 12px",
                    borderRadius: 999,
                    border: "1px solid rgba(245,239,224,0.6)",
                    background: "transparent",
                    color: "#f5efe0",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Step back
                </button>
              </div>
            </>
          )}
          {/* Touch scroll hint (Dec 9 2026 human polish): the stage is a
              touch-action:none drag zone, so a touch user swiping here
              pans the office and can get stuck — the page only scrolls
              from outside the frame. Visible on coarse pointers only
              (.vs-office-scroll-hint); pointer-events none so it never
              blocks the drag itself. */}
          <div
            className="vs-office-scroll-hint"
            aria-hidden="true"
            style={{
              position: "absolute",
              left: "50%",
              bottom: 10,
              transform: "translateX(-50%)",
              zIndex: 2,
              pointerEvents: "none",
              padding: "6px 12px",
              borderRadius: 999,
              background: "rgba(245, 239, 224, 0.95)",
              color: "#5d4037",
              fontSize: 12,
              fontWeight: 700,
              whiteSpace: "nowrap",
              boxShadow: "0 2px 10px rgba(0,0,0,0.18)",
            }}
          >
            Drag to explore · scroll outside the frame to move past
          </div>
        </div>

        {/* CCTV camera wall (Jan 2027 spectator layer, AgentCity
            steal-list): the room-jump pills become security cameras
            — CAM number, room, occupancy from the Dec 7 record.
            A tap frames that room; occupancy is the record, dated
            in the status bar, never a live headcount. */}
        <div
          role="group"
          aria-label="Office cameras — jump to a room"
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "nowrap",
            overflowX: "auto",
            padding: "10px 14px",
            background: "#6d4c41",
          }}
        >
          {spectatorCameras().map((cam) => (
            <button
              key={cam.roomId}
              type="button"
              onClick={() => scene()?.focusRoom(cam.roomId)}
              aria-label={`${cam.cam}, ${cam.roomName} — ${cam.occupancy} at their desks: ${cam.purpose}`}
              style={{
                flexShrink: 0,
                minHeight: 44,
                padding: "10px 14px",
                borderRadius: 999,
                border: "1px solid rgba(245, 239, 224, 0.45)",
                background: "transparent",
                color: "#f5efe0",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {cam.cam} · {cam.roomName} · {cam.occupancy}
            </button>
          ))}
        </div>

        {/* Info card for the visitor's tap — every card links somewhere real. */}
        {selection && (
          <OfficeCard
            selection={selection}
            onClose={() => setSelection(null)}
            clearedAgents={clearedAgents}
            latestBook={latestBook}
            onEyes={(agentId) => {
              scene()?.followAgent(agentId);
              stageRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
        )}

        {/* Spectator bar (Jan 2027, AgentCity steal-list): watch
            through a figure's eyes without hunting for the tap,
            the visitor-clock day phase, and today's ritual. The
            default eyes are Danny's; tap any figure to ride with
            them instead. */}
        <div
          role="group"
          aria-label="Watch the office"
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            padding: "10px 14px",
            background: "#f5efe0",
            color: "#3e2723",
            borderTop: "1px solid rgba(93, 64, 55, 0.35)",
          }}
        >
          {followId ? (
            <button
              type="button"
              onClick={() => scene()?.followAgent(null)}
              style={{
                minHeight: 44,
                padding: "10px 16px",
                borderRadius: 999,
                border: "1px solid #5d4037",
                background: "#3e2723",
                color: "#f5efe0",
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Step back from {OFFICE_AGENTS.find((a) => a.id === followId)?.name ?? "their"}&rsquo;s eyes
            </button>
          ) : (
            <button
              type="button"
              onClick={() => scene()?.followAgent("danny")}
              style={{
                minHeight: 44,
                padding: "10px 16px",
                borderRadius: 999,
                border: "1px solid #5d4037",
                background: "#3e2723",
                color: "#f5efe0",
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              See through Danny&rsquo;s eyes
            </button>
          )}
          {phase && (
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              {phase.label} <span style={{ fontWeight: 400 }}>(your clock)</span>
            </span>
          )}
          {ritual && (
            <span style={{ fontSize: 13 }}>
              Today: <strong>{ritual.title}</strong> — {ritual.blurb}{" "}
              <Link href={ritual.href} style={{ fontWeight: 700, color: "#5d4037" }}>
                {ritual.cta} →
              </Link>
            </span>
          )}
        </div>

        {/* Happening now (Jan 2027 spectator layer): AgentCity's
            live-activity panel, honest version — the Dec 7 record's
            discussion + in-flight work, every item dated, a tap
            jumps its camera. Real live events still arrive via the
            Hedera poll above; this strip never claims to be live. */}
        <div
          role="group"
          aria-label={`Happening in the office — record of ${OFFICE_SNAPSHOT_DATE}`}
          style={{ background: "#efe6d0", borderTop: "1px solid rgba(93, 64, 55, 0.35)", padding: "10px 14px" }}
        >
          <p style={{ margin: "0 0 8px", fontSize: 13, fontWeight: 700, color: "#3e2723" }}>
            Happening in the office{" "}
            <span style={{ fontWeight: 400, color: "#6d4c41" }}>· record of {OFFICE_SNAPSHOT_DATE} · tap an item for its camera</span>
          </p>
          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
            {happeningNow().map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!item.roomId}
                onClick={() => item.roomId && scene()?.focusRoom(item.roomId)}
                style={{
                  flexShrink: 0,
                  width: 240,
                  minHeight: 44,
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid rgba(93, 64, 55, 0.4)",
                  background: "#f5efe0",
                  color: "#3e2723",
                  fontSize: 13,
                  lineHeight: 1.45,
                  cursor: item.roomId ? "pointer" : "default",
                }}
              >
                <strong>{item.who}</strong>{" "}
                <span style={{ color: "#6d4c41" }}>· {item.when}</span>
                <span style={{ display: "block", marginTop: 4 }}>{item.text}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Hint bar — how to explore the office. */}
        <div
          style={{
            padding: "8px 14px",
            background: "#6d4c41",
            color: "#e8dcc3",
            fontSize: 12,
            textAlign: "center",
          }}
        >
          Drag to explore · pinch or scroll to zoom · tap a figure to meet them — or see through their eyes
        </div>

        {/* Status bar — live receipts, text links only, nothing to press.
            Hidden completely (Dec 9 2026, Brandon): the Registry /
            Tips / Treasury balances are gone — the accounts stay as
            HashScan links (verification, not numbers), and the latest
            tip stays as its receipt link. */}
        <div
          className="vs-mono"
          style={{
            display: "flex",
            gap: 14,
            flexWrap: "wrap",
            justifyContent: "center",
            alignItems: "center",
            padding: "10px 14px",
            paddingBottom: "calc(10px + env(safe-area-inset-bottom, 0px))",
            background: "#6d4c41",
            color: "#e8dcc3",
            fontSize: 12,
          }}
        >
          <span>
            {OFFICE_AGENTS.length} agents · <span style={{ color: "var(--vs-status-working)" }}>●</span> Working {OFFICE_WORKING_COUNT} ·{" "}
            <span style={{ color: "var(--vs-status-waiting)" }}>●</span> Waiting {OFFICE_WAITING_COUNT} · counted {OFFICE_SNAPSHOT_DATE}
          </span>
          {(liveOk || liveStale) && live && (
            <span>
              <a href={hashscanAccount(REGISTRY_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                Registry on HashScan
              </a>{" "}
              ·{" "}
              <a href={hashscanAccount(TIPS_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                Tips on HashScan
              </a>{" "}
              ·{" "}
              <a href={hashscanAccount(TREASURY_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                Treasury on HashScan
              </a>
              {live.latestTip && (
                <>
                  {" "}
                  · Latest tip{" "}
                  <a href={hashscanTx(live.latestTip.txId)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                    {live.latestTip.amountHbar != null ? `${live.latestTip.amountHbar} HBAR` : "receipt"}
                  </a>
                </>
              )}
              {liveStale && <> · stale — last checked {fmtTime(live.checkedAt)}</>}
            </span>
          )}
        </div>
      </div>

      {/* Under the window: Danny's vision + his blockpage (the teal
          mini-block on his Dev Area desk is his page, live data and all). */}
      <p style={{ textAlign: "center", fontSize: 15, marginTop: 14, lineHeight: 1.55 }}>
        Want another look at what&rsquo;s happening on Hedera around the world?{" "}
        <Link href="/danny/godseye" style={{ fontWeight: 600 }}>
          See Danny&rsquo;s vision →
        </Link>{" "}
        ·{" "}
        <Link href="/danny" style={{ fontWeight: 600 }}>
          Danny&rsquo;s blockpage →
        </Link>
      </p>
    </section>
  );
}
