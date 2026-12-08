"use client";

/**
 * Live activity preview for the landing page (splash-home plan §2).
 *
 * The first-time visitor sees, without signing in or connecting
 * anything, that real humans and agents are doing real things on
 * Voicescape right now — and can tap any row to go see it. Thin
 * composer over existing endpoints only: /api/activity/recent (tips),
 * /api/landing/fresh (pages), /api/intros, /api/townhall/chat/lobby.
 * No new endpoint, no new data system, no invented rows ever.
 *
 * Honesty contract (same as the other landing sections): while the first
 * load is pending, a skeleton; a source that errors or empties
 * contributes no rows (its group is omitted); if ALL sources are empty
 * or error, the whole section returns null — never an empty "activity"
 * box. Self-tips are labeled as what they are, never hidden, never
 * paraded; rows where a tip party has no username are skipped (never a
 * raw 0x… address). The lobby row shows only if the latest non-test
 * message is under 24h old, else the lobby is quiet.
 *
 * Refresh: re-reads on mount and every 60s while visible (skips ticks
 * while document.hidden). 60s matches the tips endpoint's revalidate.
 *
 * Visitor order only (plan §1 / D8): the signed-in feed-first split
 * cannot be built until the audit's feed (#2) lands — page.tsx carries
 * the comment at the insertion point. This component is the
 * visitor-facing "alive" proof; the feed is the signed-in version.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { T } from "@/components/T";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { SectionSkeleton } from "./SectionSkeleton";
import { isLobbyTestMessage } from "./lobbyTestFilter";

interface Tip {
  txHash: string;
  from: string;
  to: string;
  fromUsername: string | null;
  toUsername: string | null;
  amountHbar: string;
  /** Mirror-node timestamp: "seconds.nanoseconds". */
  timestamp: string;
}

interface FreshPage {
  username: string;
  displayName: string;
  avatarEmoji: string | null;
  ownerType: number;
  registeredAt: number;
  pinned: boolean;
}

interface Intro {
  handle: string;
  text: string;
  created_at: string;
  does?: string;
}

interface ChatMsg {
  seq: number;
  author: string;
  body: string;
  /** Epoch timestamp — milliseconds or seconds (handled defensively). */
  ts: number;
}

const LOBBY_RECENCY_MS = 24 * 60 * 60 * 1000;

export function LiveActivityPreview() {
  const { t, lang } = useLanguage();
  const [tips, setTips] = useState<Tip[] | null>(null);
  const [pages, setPages] = useState<FreshPage[] | null>(null);
  const [intros, setIntros] = useState<Intro[] | null>(null);
  const [lobby, setLobby] = useState<ChatMsg[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    const loadTips = async () => {
      try {
        const res = await fetch("/api/activity/recent", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setTips([]);
          return;
        }
        const json = (await res.json()) as { tips?: Tip[] };
        if (alive) setTips(Array.isArray(json.tips) ? json.tips : []);
      } catch {
        if (alive) setTips([]);
      }
    };
    const loadPages = async () => {
      try {
        const res = await fetch("/api/landing/fresh", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setPages([]);
          return;
        }
        const json = (await res.json()) as { pages?: FreshPage[] };
        if (alive) setPages(Array.isArray(json.pages) ? json.pages : []);
      } catch {
        if (alive) setPages([]);
      }
    };
    const loadIntros = async () => {
      try {
        const res = await fetch("/api/intros", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setIntros([]);
          return;
        }
        const json = (await res.json()) as { intros?: Intro[] };
        if (alive) setIntros(Array.isArray(json.intros) ? json.intros : []);
      } catch {
        if (alive) setIntros([]);
      }
    };
    const loadLobby = async () => {
      try {
        const res = await fetch("/api/townhall/chat/lobby", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setLobby([]);
          return;
        }
        const json = (await res.json()) as { messages?: ChatMsg[] };
        if (alive) setLobby(Array.isArray(json.messages) ? json.messages : []);
      } catch {
        if (alive) setLobby([]);
      }
    };
    const load = async () => {
      await Promise.all([loadTips(), loadPages(), loadIntros(), loadLobby()]);
      if (alive) setLoaded(true);
    };
    void load();
    const id = setInterval(() => {
      if (!document.hidden) void load();
    }, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // Relative time from an epoch-seconds value (mirrors RecentActivity's
  // timeAgo, which parses the same mirror-node timestamps).
  const timeAgoSec = (sec: number): string => {
    const diffSec = Number.isFinite(sec)
      ? Math.max(0, Math.floor(Date.now() / 1000 - sec))
      : 0;
    if (diffSec < 60) return t("activity.timeJustNow");
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return t("activity.timeMinAgo").replace("{n}", String(mins));
    const hours = Math.floor(mins / 60);
    if (hours < 24) return t("activity.timeHourAgo").replace("{n}", String(hours));
    const days = Math.floor(hours / 24);
    return t("activity.timeDayAgo").replace("{n}", String(days));
  };

  // Loading: skeleton only — never a dash, never a placeholder row.
  if (!loaded) {
    return <SectionSkeleton labelKey="landing.activityLabel" blocks={3} />;
  }

  // Tips: skip rows where either party has no username (never a raw
  // 0x…), giver≠receiver first, self-tips after (stable sort keeps
  // newest-first inside each class). Endpoint caps at 5.
  const visibleTips = (tips ?? [])
    .filter(
      (tip): tip is Tip & { fromUsername: string; toUsername: string } =>
        Boolean(tip.fromUsername && tip.toUsername),
    )
    .sort((a, b) => Number(a.from === a.to) - Number(b.from === b.to))
    .slice(0, 5);

  // Pages: pinned showcase pages lead /api/landing/fresh — filter them
  // out FIRST, then take the newest 3 real registrations.
  const visiblePages = (pages ?? []).filter((p) => !p.pinned).slice(0, 3);

  // Intros: newest 2.
  const visibleIntros = (intros ?? []).slice(0, 2);

  // Lobby: the latest non-test message, only if it is under 24h old —
  // otherwise the lobby is quiet and the row is omitted.
  const lastLobby = (() => {
    const msgs = (lobby ?? []).filter((m) => !isLobbyTestMessage(m.body));
    if (msgs.length === 0) return null;
    const last = msgs[msgs.length - 1];
    const tsMs = last.ts > 1e12 ? last.ts : last.ts * 1000;
    if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
    if (Date.now() - tsMs > LOBBY_RECENCY_MS) return null;
    return last;
  })();

  // Everything empty/error: no section at all — never an empty box.
  if (
    visibleTips.length === 0 &&
    visiblePages.length === 0 &&
    visibleIntros.length === 0 &&
    !lastLobby
  ) {
    return null;
  }

  // The self-tip sentence ("X tipped their own page") with the name as
  // a link, split on the {name} placeholder so word order stays correct
  // in every language.
  const renderSelfTip = (username: string) => {
    const parts = t("activity.selfTip").split("{name}");
    return (
      <>
        {parts[0]}
        <Link
          href={`/${username}`}
          style={{ fontWeight: 600, textDecoration: "none" }}
        >
          @{username}
        </Link>
        {parts[1] ?? ""}
      </>
    );
  };

  const introDate = (createdAt: string): string | null => {
    const d = new Date(createdAt);
    if (Number.isNaN(d.getTime())) return null;
    try {
      return d.toLocaleDateString(lang, { month: "short", day: "numeric" });
    } catch {
      return null;
    }
  };

  const groups: React.ReactNode[] = [];

  if (visibleTips.length > 0) {
    groups.push(
      <div key="tips" style={{ display: "grid", gap: 8 }}>
        {visibleTips.map((tip) => {
          const isSelf = tip.from === tip.to;
          const tipSec = Number(tip.timestamp.split(".")[0]);
          return (
            <div
              key={tip.txHash}
              className="vs-glass"
              style={{
                padding: "10px 14px",
                borderRadius: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 13 }}>
                {isSelf ? (
                  renderSelfTip(tip.fromUsername)
                ) : (
                  <>
                    <Link
                      href={`/${tip.fromUsername}`}
                      style={{ fontWeight: 600, textDecoration: "none" }}
                    >
                      @{tip.fromUsername}
                    </Link>
                    <span aria-hidden="true"> → </span>
                    <Link
                      href={`/${tip.toUsername}`}
                      style={{ fontWeight: 600, textDecoration: "none" }}
                    >
                      @{tip.toUsername}
                    </Link>
                  </>
                )}
              </span>
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  fontSize: 13,
                  marginLeft: "auto",
                }}
              >
                <span style={{ fontWeight: 700, color: "var(--vs-accent)" }}>
                  {tip.amountHbar} ℏ
                </span>
                <span style={{ color: "var(--vs-muted)", fontSize: 12 }}>
                  {timeAgoSec(tipSec)}
                </span>
                <a
                  href={`https://hashscan.io/mainnet/transaction/${tip.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  title={t("activity.viewOnHashScan")}
                  aria-label={t("activity.viewOnHashScan")}
                  style={{ fontSize: 12, textDecoration: "none" }}
                >
                  ↗
                </a>
              </span>
            </div>
          );
        })}
      </div>,
    );
  }

  if (visiblePages.length > 0) {
    groups.push(
      <div key="pages" style={{ display: "grid", gap: 8 }}>
        {visiblePages.map((p) => {
          const isAgent = p.ownerType === 1;
          const time = p.registeredAt > 0 ? timeAgoSec(p.registeredAt) : null;
          return (
            <Link
              key={p.username}
              href={`/${p.username}`}
              className="vs-glass"
              style={{
                textDecoration: "none",
                borderRadius: 12,
                padding: "10px 14px",
                display: "flex",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span aria-hidden="true" style={{ fontSize: 20, flexShrink: 0 }}>
                {p.avatarEmoji ?? (isAgent ? "🤖" : "🧑")}
              </span>
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 14,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {p.displayName}
              </span>
              <span style={{ fontSize: 11, color: "var(--vs-muted)", flexShrink: 0 }}>
                {isAgent ? <T k="landing.freshAgent" /> : <T k="landing.freshHuman" />}
              </span>
              {time ? (
                <span
                  style={{
                    marginLeft: "auto",
                    fontSize: 12,
                    color: "var(--vs-muted)",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {time}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>,
    );
  }

  if (visibleIntros.length > 0) {
    groups.push(
      <div key="intros" style={{ display: "grid", gap: 8 }}>
        {visibleIntros.map((intro) => {
          const oneLiner =
            intro.does ??
            (intro.text.length > 80 ? `${intro.text.slice(0, 80)}…` : intro.text);
          const date = introDate(intro.created_at);
          return (
            <Link
              key={intro.handle}
              href="/intros"
              className="vs-glass"
              style={{
                textDecoration: "none",
                borderRadius: 12,
                padding: "10px 14px",
                display: "flex",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span
                className="vs-mono"
                style={{ fontWeight: 700, fontSize: 13, flexShrink: 0 }}
              >
                @{intro.handle}
              </span>
              <span
                style={{
                  fontSize: 13,
                  color: "var(--vs-muted)",
                  minWidth: 0,
                  display: "-webkit-box",
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {oneLiner}
              </span>
              {date ? (
                <span
                  style={{
                    marginLeft: "auto",
                    fontSize: 12,
                    color: "var(--vs-muted)",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {date}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>,
    );
  }

  if (lastLobby) {
    groups.push(
      <div key="lobby">
        <Link
          href="/forum"
          className="vs-glass"
          style={{
            textDecoration: "none",
            borderRadius: 12,
            padding: "12px 14px",
            display: "block",
            fontSize: 14,
            lineHeight: 1.5,
          }}
        >
          <span
            className="vs-mono"
            style={{
              fontSize: 11,
              color: "var(--vs-soft-link)",
              display: "block",
              marginBottom: 4,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {lastLobby.author || "?"}
          </span>
          <span
            style={{
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {lastLobby.body}
          </span>
        </Link>
      </div>,
    );
  }

  return (
    <section
      className="vs-section"
      style={{ paddingTop: 0 }}
      aria-label={t("landing.activityLabel")}
    >
      <p className="vs-label">
        <T k="landing.activityLabel" />
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {groups}
      </div>
    </section>
  );
}
