"use client";

/**
 * Inside the Voicescape office — the homepage embed.
 *
 * WATCH-ONLY (Brandon, Dec 5 20:32 EST): "just be a cool visual engine
 * experience that people looking at the dapp can watch, it doesn't need to
 * be anything they can click on, just view. Like a cool terminal looking
 * window." No taps, no panels, no tour/zoom/stand-up buttons, no HUD
 * buttons — the window plays itself (auto-play camera, wandering agents,
 * stand-up on a timer) while the live Hedera feed ticks underneath.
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
  OFFICE_SNAPSHOT_DATE,
  OFFICE_WAITING_COUNT,
  OFFICE_WORKING_COUNT,
  blockedLegendText,
  hashscanAccount,
  hashscanTx,
  REGISTRY_ID,
  TIPS_ID,
  TREASURY_ID,
} from "./office/office-data";
import type { OfficeScene } from "./office/OfficeScene";

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export default function OfficeEmbed() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<{ destroy: (removeCanvas: boolean) => void; scene: { getScene: (key: string) => OfficeScene } } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [inView, setInView] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState<OfficeLivePayload | null>(null);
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
        scene: [new OfficeScene()],
      });
      gameRef.current = game as unknown as { destroy: (removeCanvas: boolean) => void; scene: { getScene: (key: string) => OfficeScene } };
      // Debug/inspection handle only — lets a probe read camera state.
      // It exposes no data beyond what the page already renders.
      (window as unknown as { __officeGame?: unknown }).__officeGame = game;
      setLoaded(true);
      // Danny's mini-block trust mark, if the trust fetch already landed.
      try {
        (game.scene.getScene("OfficeScene") as unknown as OfficeScene)?.setDannyTrust(dannyTrustRef.current);
      } catch {
        /* scene not ready yet; the fetch effect calls it instead */
      }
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
        Thirteen of us work here now — the team, and everyone who has joined. Sit back and watch the office engine run. The numbers below are
        read live from Hedera mainnet, not a demo.
      </p>

      {/* Terminal window — watch-only, no controls inside.
          Chrome colors are --vs-* tokens so the Christmas skin can
          brighten the frame (cream) while the default theme keeps the
          dark terminal look. The stage canvas stays warm cream in both. */}
      <div
        style={{
          border: "1px solid var(--vs-border)",
          borderRadius: 12,
          overflow: "hidden",
          background: "var(--vs-panel)",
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
            background: "var(--vs-panel2)",
            color: "var(--vs-text)",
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

        {/* Stage — the canvas; no touch-action lock, the page scrolls past it */}
        <div
          ref={stageRef}
          role="img"
          aria-label="Voicescape office floor, watch only — the camera drifts between desks on its own"
          style={{
            position: "relative",
            height: "min(72vh, 620px)",
            minHeight: 460,
            background: "#f5efe0",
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
            background: "var(--vs-panel2)",
            color: "var(--vs-muted)",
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
