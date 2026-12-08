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
 * "Live · updated HH:MM" only when the poll answers. On failure it says
 * "Live data unavailable — last checked HH:MM" and keeps the Dec 5 record.
 * Character walking is animation; the work, the money, the times and the
 * HashScan links are live.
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
import type { OfficeLivePayload } from "@/lib/server/office-live";
import {
  OFFICE_AGENTS,
  OFFICE_ROOMS,
  OFFICE_ROOM_LINKS,
  OFFICE_SNAPSHOT_DATE,
  OFFICE_WAITING_COUNT,
  OFFICE_WORKING_COUNT,
  blockedLegendText,
  CONTRACT_EXPIRY,
  hashscanAccount,
  hashscanTx,
  plateTextColorFor,
  REGISTRY_ID,
  TIPS_ID,
  TREASURY_ID,
} from "./office/office-data";
import type { OfficeScene, OfficeSelection } from "./office/OfficeScene";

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
  width: 34,
  height: 34,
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
function OfficeCard({ selection, onClose }: { selection: OfficeSelection; onClose: () => void }) {
  let title = "";
  let body = "";
  let href = "";
  let cta = "";
  let external = false;
  let pill: { label: string; bg: string; fg: string } | null = null;
  if (selection.kind === "agent") {
    const agent = OFFICE_AGENTS.find((a) => a.id === selection.agentId);
    if (!agent) return null;
    title = agent.name;
    body = `${agent.title} — working on now: ${agent.bubble}.`;
    if (agent.blockedNote) body += ` Waiting — ${agent.blockedNote}`;
    href = agent.workHref;
    cta = agent.blockpage ? `Open ${agent.name}'s blockpage →` : `See ${agent.name}'s work →`;
    pill =
      agent.rarity === "legendary"
        ? { label: "Legendary", bg: "#d4af37", fg: "#3e2723" }
        : { label: "Epic", bg: agent.color, fg: plateTextColorFor(agent.color) };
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
    body = "Real work, real receipts. Working: Danny on the Dec 9 watch, Marketing on the funnel. Done: Dec 3 security audit — 0 Critical, gate 4,130/4,130.";
    href = hashscanAccount(REGISTRY_ID);
    cta = "Verify the contracts on HashScan →";
    external = true;
  } else if (selection.objectId === "tower-clock") {
    title = "The tower clock";
    body = `The clock from the Town Hall tower, inside. Registry and Tips expire ${CONTRACT_EXPIRY} — the watch is live on the strip below.`;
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
          width: 30,
          height: 30,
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
  const gameRef = useRef<{ destroy: (removeCanvas: boolean) => void; scene: { getScene: (key: string) => OfficeScene } } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [inView, setInView] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState<OfficeLivePayload | null>(null);
  /** What the visitor tapped in the office (figure / room / object) —
   * null when nothing is selected. The card renders below the stage. */
  const [selection, setSelection] = useState<OfficeSelection | null>(null);
  const prevTipRef = useRef<string | null>(null);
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
      // renders the info card below the stage.
      officeScene.onSelect = (sel) => setSelection(sel);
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
  // and say so in the window — movement only, nothing to click.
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
          scene()?.announce(amt != null ? `New tip: ${amt} HBAR settled` : "A new tip just settled");
        }
        if (tipId) prevTipRef.current = tipId;
      } catch {
        /* keep the last good state; the pill shows unavailable */
      }
    };
    void load();
    const t = window.setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [scene]);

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

  const liveOk = live?.live === true;
  // Red "?" legend (Dec 7 2026 phone fix): the badge marks a real
  // blocker, but the embed is watch-only — it cannot be tapped — so
  // the explanation rides here in the status bar instead. Null when
  // nothing is blocked, so no legend shows at all.
  const blockedLegend = blockedLegendText();
  const liveLabel = live
    ? liveOk
      ? `Live on Hedera mainnet · updated ${fmtTime(live.checkedAt)}`
      : `Live data unavailable — last checked ${fmtTime(live.checkedAt)}`
    : "Checking the Hedera mirror node…";

  return (
    <section
      id="office"
      ref={sectionRef}
      aria-label="Inside the Voicescape office"
      className="vs-section"
      style={{ paddingTop: 8 }}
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
        A live look at the office engine, built on Hedera
      </h2>
      <p style={{ textAlign: "center", color: "var(--vs-muted)", fontSize: 15, maxWidth: "34em", margin: "0 auto 16px", lineHeight: 1.55 }}>
        Thirteen of us work here now — the team, and everyone who has joined. Drag around, zoom in, tap a figure to meet them or a
        room to visit it. The numbers below are read live from Hedera mainnet, not a demo.
      </p>

      {/* Town Hall frame — warm mid-tone wood, not near-black chrome
          around a pale field (Dec 7 eye-strain P0: soften the sandwich).
          The stage canvas stays warm cream inside. */}
      <div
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
            voicescape — office engine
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
              <span style={{ display: "block", fontWeight: 700, fontSize: 16 }}>Voicescape</span>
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
        </figure>

        {/* Stage — the canvas. touch-action none: drag pans the
            office and pinch zooms it on touch; the page scrolls from
            outside the stage. */}
        <div
          ref={stageRef}
          role="img"
          aria-label="Voicescape office floor — drag to explore, tap a figure or a room to learn more"
          style={{
            position: "relative",
            height: "min(72vh, 620px)",
            minHeight: 460,
            background: "#f5efe0",
            touchAction: "none",
          }}
        >
          {!loaded && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#5d4037",
                fontSize: 15,
                padding: 20,
                textAlign: "center",
              }}
            >
              {inView ? "Opening the office…" : "Scroll to open the office — it loads only when you reach it."}
            </div>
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
                onClick={() => scene()?.resetView()}
                style={{ ...ZOOM_BTN, width: "auto", padding: "0 10px", fontSize: 12 }}
              >
                Reset view
              </button>
            </div>
          )}
        </div>

        {/* Info card for the visitor's tap — every card links somewhere real. */}
        {selection && <OfficeCard selection={selection} onClose={() => setSelection(null)} />}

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
          Drag to explore · pinch or scroll to zoom · tap a figure to meet them, a room to visit it
        </div>

        {/* Status bar — live receipts, text links only, nothing to press */}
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
            <span style={{ color: "var(--vs-status-waiting)" }}>●</span> Waiting {OFFICE_WAITING_COUNT} · Roster {OFFICE_SNAPSHOT_DATE}
          </span>
          {blockedLegend && <span style={{ color: "var(--vs-status-waiting)" }}>{blockedLegend}</span>}
          {liveOk && live && (
            <span>
              Registry{" "}
              <a href={hashscanAccount(REGISTRY_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                {live.registry.balanceHbar ?? "—"} HBAR
              </a>{" "}
              · Tips{" "}
              <a href={hashscanAccount(TIPS_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                {live.tips.balanceHbar ?? "—"} HBAR
              </a>{" "}
              · Treasury{" "}
              <a href={hashscanAccount(TREASURY_ID)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--vs-live-ok)" }}>
                {live.treasury.balanceHbar ?? "—"} HBAR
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
