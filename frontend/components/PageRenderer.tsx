"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { holidaysFor } from "@/lib/holiday-badges";
import type { CSSProperties } from "react";
import type { Block, RegistryMeta, VoicescapePage } from "@/lib/schema";
import { defaultPollId, normalizeBlockForRender } from "@/lib/schema";
// Builder stepped flow (2026-10-18): generative template variants.
import type { ThemeVariant } from "@/lib/template-variants";
import { variantCssVars } from "@/lib/template-variants";
import { resolveFounderBadge } from "@/lib/founders";
import FounderBadge from "@/components/FounderBadge";
import FounderProof from "@/components/FounderProof";
import Logo from "@/components/Logo";
import Wordmark from "@/components/Wordmark";
import { getActiveChain } from "@/lib/chains";
import { audioGatewayUrls } from "@/lib/ipfs";
import { safeExternalUrl, safeImageUrl, openExternalUrl, isPlaceholderUrl } from "@/lib/url";
import { PLATFORMS, isPlatformId } from "@/lib/socials";
import { canonicalAddress } from "@/lib/session-message";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import {
  MUSIC_SOURCE_LABELS,
  trackEmbedHeight,
  trackEmbedUrl,
  trackOpenUrl,
} from "@/lib/music";
import type { MusicTrack } from "@/lib/schema";
import {
  IconBook,
  IconBolt,
  IconExternal,
  IconGlobe,
  IconMusic,
  IconPause,
  IconPlay,
  IconTip,
  IconUsers,
  PlatformIcon,
} from "@/components/icons";
import LivestreamBlock from "@/components/LivestreamBlock";
import OfficeEmbedLazy from "@/components/landing/OfficeEmbedLazy";
import NftGalleryBlock from "@/components/NftGalleryBlock";
import ChatBox from "@/components/ChatBox";
import GuestComments from "@/components/GuestComments";
import PollBlock from "@/components/PollBlock";
import HeartbeatBlock from "@/components/HeartbeatBlock";
import WantNextBlock from "@/components/WantNextBlock";
import { parseVideoUrl, splitVideoTitle, videoEmbedUrl } from "@/lib/video";
import NetworkPulse from "@/components/NetworkPulse";
import { HolidayBadgesRow, HolidayBadgesShelf } from "@/components/HolidayBadges";
import DiscordBadge from "@/components/DiscordBadge";
import "./renderer.css";

interface RendererProps {
  page: VoicescapePage;
  /** If true, shows the tip jar as an interactive button; parent supplies onTip. */
  tipInteractive?: boolean;
  onTip?: (recipientUsername?: string) => void;
  /**
   * When true, the funding goal is reached: the tip CTA renders as a
   * disabled "Goal reached" badge instead of opening the tip flow.
   * The fundraiser section on the page explains how the owner reopens it.
   */
  tipPaused?: boolean;
  /** On-chain registry metadata (source of truth). Falls back to page.ownerType when absent. */
  meta?: RegistryMeta | null;
  /** Called when a visitor clicks "Pay per call" on a service listing. */
  onPayService?: (service: ServiceItem) => void;
  /**
   * Canonical username from the route (verified on-chain via /api/resolve).
   * The Founder badge is gated on THIS — never on page.username from the
   * IPFS JSON, which is user-controlled and spoofable. The builder preview
   * omits it (falls back to page.username for preview purposes only).
   */
  canonicalUsername?: string | null;
  /**
   * On-chain registration timestamp + registerPage tx id, from the
   * server's holiday-registration index. Drives the computed holiday
   * badges (hero row + shelf) — never from page JSON, so an owner
   * cannot forge a badge by editing their page. Null/absent means
   * no badges, never a guess. The builder preview omits them.
   */
  registeredAt?: string | null;
  registrationTxId?: string | null;
  /**
   * Builder preview: blocks may show quiet config notes instead of rendering
   * nothing (used by the livestream block's invalid-channel note). Never set
   * on a live page.
   */
  preview?: boolean;
  /**
   * Old-version view (page history): the rendered page is a past version,
   * not the live page. Tip-jar interaction, the bottom tip CTA, service
   * pay buttons and the guestbook form are all off — a visitor must not
   * tip, buy from, or comment on a version that is not the page.
   */
  readOnly?: boolean;
  /**
   * Free off-chain page (dual-path, agent free path Dec 9 2026): the
   * served page came from the KV free store, not the Registry. The
   * on-chain AgentBanner NEVER renders for a free page — the banner
   * claims "Operator disclosure is read from the on-chain registry",
   * and a free page has no registry record, no operator wallet, and
   * no verified AGENT label. A free agent page's only agent label is
   * the OffChainMark agent variant (self-asserted, not verified
   * on-chain), rendered by the parent. Never set on a live on-chain
   * page or in the builder preview.
   */
  offChain?: boolean;
}

export type ServiceItem = Extract<Block, { type: "services" }>["items"][number];

type MusicBlockT = Extract<Block, { type: "music" }>;

/**
 * Display form of a link URL for a link card: host + path, no protocol,
 * no www, no trailing slash (voicescape.vercel.app/danny). Falls back to
 * the raw string when it doesn't parse. Pure — unit-tested via the
 * template render tests.
 */
export function formatLinkUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname.replace(/\/$/, "");
    return `${host}${path}${u.search}`;
  } catch {
    return raw;
  }
}

/**
 * Platform embed frame (YouTube / Spotify / SoundCloud).
 *
 * Deliberately NO sandbox attribute: a sandbox without allow-same-origin
 * gives the frame an opaque origin and the YouTube player never
 * initializes — verified in Chromium: a sandboxed youtube-nocookie embed
 * renders a dead black box, the identical embed without sandbox loads the
 * player. The src is always built by an exact allowlist (lib/video.ts,
 * lib/music.ts) — the URL itself is the guard, not the sandbox. `allow`
 * + allowFullScreen stay: they scope what the player may do.
 */
function PlatformEmbed({
  src,
  title,
  height,
}: {
  src: string;
  title: string;
  /** Fixed pixel height (music embeds); omit for a 16/9 frame. */
  height?: number;
}) {
  return (
    <div
      className="pv-embed-wrap"
      style={height ? { height } : { aspectRatio: "16 / 9" }}
    >
      <iframe
        src={src}
        title={title}
        loading="lazy"
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
        allowFullScreen
      />
    </div>
  );
}

export { PlatformEmbed, VideoBlock };

/**
 * Real music player. Tracks play through the platform's own embed (Spotify /
 * YouTube / SoundCloud hold the licenses) or a native <audio> element for the
 * owner's own IPFS uploads.
 *
 * Autoplay policy: browsers block autoplay with sound, so everything is
 * click-to-play — embeds are only created after the visitor clicks a track,
 * and IPFS audio uses preload="none" with native controls. Never a silent
 * broken player. Legacy {title, note} blocks without tracks keep the old
 * styled placeholder look.
 */
function MusicBlock({
  block,
  profileTrackIndex,
}: {
  block: MusicBlockT;
  /** Index into block.tracks of the page's featured profile song. */
  profileTrackIndex?: number;
}) {
  // Defensive: pages pinned before the track schema may have no tracks array.
  const tracks: MusicTrack[] = Array.isArray(block.tracks) ? block.tracks : [];
  const [active, setActive] = useState<number | null>(null);

  const profileIdx =
    profileTrackIndex !== undefined &&
    profileTrackIndex >= 0 &&
    profileTrackIndex < tracks.length
      ? profileTrackIndex
      : undefined;

  if (tracks.length === 0) {
    // No tracks: show an honest empty state instead of a silent blank card.
    // The builder's blank music block ships with zero tracks — render the
    // card with a clear "no tracks yet" message so visitors aren't left
    // guessing whether content failed to load.
    if (!block.note) {
      return (
        <section className="pv-block pv-music pv-glass" aria-label="Music">
          <div className="pv-music-legacy">
            <div className="pv-music-cover" aria-hidden="true">
              <IconMusic size={30} />
            </div>
            <div className="pv-music-info">
              <p className="pv-music-title">{block.title || "Music"}</p>
              <p className="pv-music-note" style={{ opacity: 0.6 }}>
                No tracks added yet.
              </p>
            </div>
          </div>
        </section>
      );
    }
    return (
      <section className="pv-block pv-music pv-glass" aria-label="Music">
        <div className="pv-music-legacy">
          <div className="pv-music-cover" aria-hidden="true">
            <IconMusic size={30} />
          </div>
          <div className="pv-music-info">
            <p className="pv-music-title">{block.title || "Now vibing to"}</p>
            <p className="pv-music-note">{block.note}</p>
          </div>
        </div>
      </section>
    );
  }

  const trackLabel = (t: MusicTrack) =>
    t.title || t.artist || `${MUSIC_SOURCE_LABELS[t.source]} track`;

  const renderPlayer = (track: MusicTrack) => {
    const embed = trackEmbedUrl(track);
    if (embed) {
      const height = trackEmbedHeight(track);
      return <PlatformEmbed key={embed} src={embed} title={`Play ${trackLabel(track)}`} height={height ?? undefined} />;
    }
    // "ipfs" — the owner's own upload: native audio, visitor presses play.
    // Single-gateway audio used to die when that gateway 403'd (audit G4):
    // on a playback failure, step to the next gateway in pinata-first
    // order (audioGatewayUrls). data-gw counts the gateways already tried
    // so a repeated failure advances instead of looping on one URL.
    const audioUrls = audioGatewayUrls(track.id);
    return (
      <audio
        className="pv-audio"
        controls
        preload="none"
        src={audioUrls[0]}
        onError={(e) => {
          const el = e.currentTarget;
          const tried = Number(el.dataset.gw ?? "0");
          const next = audioUrls[tried + 1];
          if (next) {
            el.dataset.gw = String(tried + 1);
            el.src = next;
          }
        }}
      >
        Your browser does not support audio playback.
      </audio>
    );
  };

  const renderRow = (track: MusicTrack, i: number) => {
    const isActive = active === i;
    const openUrl = trackOpenUrl(track);
    return (
      <li key={i} className={`pv-track${isActive ? " is-active" : ""}`}>
        <button
          type="button"
          className="pv-track-btn"
          onClick={() => setActive(isActive ? null : i)}
          aria-expanded={isActive}
          aria-label={`${isActive ? "Hide" : "Play"} ${trackLabel(track)}`}
        >
          <span className="pv-track-play" aria-hidden="true">
            {isActive ? <IconPause size={16} /> : <IconPlay size={16} />}
          </span>
          <span className="pv-track-meta">
            <span className="pv-track-title">{track.title || "Untitled track"}</span>
            <span className="pv-track-sub vs-mono">
              {track.artist ? `${track.artist} · ` : ""}
              {MUSIC_SOURCE_LABELS[track.source]}
            </span>
          </span>
        </button>
        {openUrl && (
          <a
            className="pv-track-open"
            href={openUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${trackLabel(track)} in ${MUSIC_SOURCE_LABELS[track.source]}`}
            onClick={(e) => e.stopPropagation()}
          >
            <IconExternal size={14} />
          </a>
        )}
        {isActive && <div className="pv-track-player">{renderPlayer(track)}</div>}
      </li>
    );
  };

  return (
    <section className="pv-block pv-music pv-glass" aria-label="Music">
      <div className="pv-music-head">
        <span className="pv-music-icon" aria-hidden="true">
          <IconMusic size={22} />
        </span>
        <h2 className="pv-block-title">{block.title || "Music"}</h2>
      </div>

      {profileIdx !== undefined && (
        <button
          type="button"
          className="pv-profile-song"
          onClick={() => setActive(active === profileIdx ? null : profileIdx)}
          aria-expanded={active === profileIdx}
        >
          <span className="pv-profile-song-badge">★ Profile song</span>
          <span className="pv-profile-song-title">
            {tracks[profileIdx].title || "Untitled track"}
          </span>
          {tracks[profileIdx].artist && (
            <span className="pv-profile-song-artist">{tracks[profileIdx].artist}</span>
          )}
          <span className="pv-profile-song-play" aria-hidden="true">
            {active === profileIdx ? <IconPause size={18} /> : <IconPlay size={18} />}
          </span>
        </button>
      )}
      {profileIdx !== undefined && active === profileIdx && (
        <div className="pv-track-player">{renderPlayer(tracks[profileIdx])}</div>
      )}

      <ul className="pv-tracklist">
        {tracks.map((t, i) => (i === profileIdx ? null : renderRow(t, i)))}
      </ul>
    </section>
  );
}

/**
 * Video block (webseries): in-page playback. YouTube links embed via
 * youtube-nocookie (same player as the music block); direct MP4s from
 * the Reel24 allowlist play natively. A URL that fails the allowlist
 * renders an honest unavailable state, never a dead player. `credit`
 * is the maker's blockpage link, shown under the player.
 */
function VideoBlock({ block }: { block: Extract<Block, { type: "video" }> }) {
  const parsed = parseVideoUrl(block.url);
  const poster = block.poster ? safeImageUrl(block.poster) : null;
  const creditUrl = block.credit ? safeExternalUrl(block.credit.url) : null;
  // Episode meta (template pass — the preview's treatment): the player
  // leads, then kicker, display title, host line, description, maker
  // credit. An explicit `kicker` wins; otherwise derive it from a " — "
  // in the title (left half = kicker, right half = display title). A
  // Reel24 film also carries "· On Reel24" on a derived kicker — the
  // film lives on Reel24, and the preview names it. Host line and
  // description render only when the block carries them; the v3 sample
  // doesn't yet, so the film's host line/description need a content edit.
  const split = block.title ? splitVideoTitle(block.title) : { kicker: null, display: "" };
  let kicker = block.kicker ?? split.kicker;
  if (!block.kicker && split.kicker && parsed?.kind === "mp4") {
    kicker = `${split.kicker} · On Reel24`;
  }
  const display = split.display || block.title || "";
  if (!parsed) {
    return (
      <section className="pv-block pv-video" aria-label="Video">
        {block.title && <h2 className="pv-block-title">{block.title}</h2>}
        <p className="pv-empty">This video isn&apos;t available right now.</p>
      </section>
    );
  }
  return (
    <section className="pv-block pv-video" aria-label={block.title || "Video"}>
      {parsed.kind === "youtube" ? (
        <PlatformEmbed src={videoEmbedUrl(parsed)} title={`Play ${block.title || "video"}`} />
      ) : (
        <video
          className="pv-video-player"
          controls
          preload="metadata"
          poster={poster ?? undefined}
          src={videoEmbedUrl(parsed)}
        >
          Your browser does not support video playback.
        </video>
      )}
      {kicker && <p className="pv-video-kicker">{kicker}</p>}
      {display && <h2 className="pv-video-title">{display}</h2>}
      {block.hostLine && <p className="pv-video-hosts">{block.hostLine}</p>}
      {block.description && <p className="pv-video-desc">{block.description}</p>}
      {block.credit && creditUrl && (
        <p className="pv-video-credit">
          <a href={creditUrl} target="_blank" rel="noreferrer">
            {block.credit.label}
            <span aria-hidden="true"> →</span>
          </a>
        </p>
      )}
    </section>
  );
}

/**
 * Tip jar card (brand pass): the blockpage tip card. Quiet label, the
 * all-time on-chain HBAR total (public /api/earnings — the line renders
 * ONLY when a real number loads, never a fabricated 0), the plain-words
 * 98/2 split panel, and the tip CTA (or the disabled "Goal reached" badge
 * when the fundraiser is complete).
 */
function TipJarCard({
  block,
  name,
  owner,
  recipientUsername,
  tipInteractive,
  onTip,
  tipPaused,
}: {
  block: Extract<Block, { type: "tipJar" }>;
  name: string;
  owner?: string | null;
  /**
   * Guest jar: when set, this jar tips THAT page's owner instead of the
   * page owner. The recipient is resolved live via /api/resolve; when it
   * can't be resolved the jar shows an honest unavailable state.
   */
  recipientUsername?: string;
  tipInteractive?: boolean;
  onTip?: (recipientUsername?: string) => void;
  tipPaused?: boolean;
}) {
  const { t } = useLanguage();
  // Recipient resolution: undefined = resolving, null = unavailable.
  const [recipientOwner, setRecipientOwner] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!recipientUsername) return;
    setRecipientOwner(undefined); // new recipient — don't flash the old one's total
    let cancelled = false;
    fetchWithTimeout(`/api/resolve?username=${encodeURIComponent(recipientUsername)}`, 10_000)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setRecipientOwner(typeof d?.owner === "string" ? d.owner : null);
      })
      .catch(() => {
        if (!cancelled) setRecipientOwner(null);
      });
    return () => {
      cancelled = true;
    };
  }, [recipientUsername]);

  // The earnings line follows the jar's real recipient, not the page owner.
  const earningsOwner = recipientUsername ? recipientOwner : owner;
  // undefined = loading, null = unavailable (omit the line), string = a real number.
  const [hbarAllTime, setHbarAllTime] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (earningsOwner === undefined) return; // recipient still resolving
    const evm = earningsOwner ? canonicalAddress(earningsOwner) : null;
    if (!evm) {
      setHbarAllTime(null);
      return;
    }
    let cancelled = false;
    fetchWithTimeout(`/api/earnings?address=${evm}`, 10_000)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setHbarAllTime(typeof d?.hbarAllTime === "string" ? d.hbarAllTime : null);
      })
      .catch(() => {
        if (!cancelled) setHbarAllTime(null);
      });
    return () => {
      cancelled = true;
    };
  }, [earningsOwner]);

  // Honest display: "312.0000" reads as "312"; non-numeric → omit the line.
  const totalNum = hbarAllTime == null ? null : Number(hbarAllTime);
  const totalText =
    totalNum != null && Number.isFinite(totalNum) ? String(totalNum) : null;

  // i18n-safe: the {total} placeholder may sit anywhere in the sentence.
  const soFarParts = t("page.tippedSoFar").split("{total}");

  // Guest-jar states: resolving (disabled, honest label) or the recipient's
  // page can't be reached (disabled + a plain-words note, never a dead tap).
  const recipientLoading = recipientUsername !== undefined && recipientOwner === undefined;
  const recipientUnavailable =
    recipientUsername !== undefined && recipientOwner !== undefined && recipientOwner === null;

  return (
    <section className="pv-block pv-tipjar-card" aria-label={t("page.tipJarLabel")}>
      <p className="pv-tipjar-label">{t("page.tipJarLabel")}</p>
      {totalText !== null && (
        <div className="pv-tipjar-amt">
          {soFarParts[0] && <span className="pv-tipjar-amt-cap">{soFarParts[0]}</span>}
          <span className="pv-tipjar-amt-num">{totalText}</span>
          {soFarParts[1] && <span className="pv-tipjar-amt-cap">{soFarParts[1]}</span>}
        </div>
      )}
      {block.message && <p className="pv-tipjar-msg">{block.message}</p>}
      <div className="pv-tipjar-split">
        <div className="pv-tipjar-bar" aria-hidden="true">
          <i className="pv-tipjar-bar-creator" />
          <i className="pv-tipjar-bar-treasury" />
        </div>
        <p className="pv-tipjar-split-txt">{t("page.tipSplitExplain").replace("{name}", name)}</p>
      </div>
      {tipPaused ? (
        <button
          type="button"
          className="pv-tipjar-btn pv-tipjar-btn-paused"
          disabled
          aria-disabled="true"
          title="This fundraiser reached its goal"
        >
          <span aria-hidden="true">🎯</span>
          <span>Goal reached — donations paused</span>
        </button>
      ) : (
        <button
          type="button"
          className="pv-tipjar-btn"
          onClick={tipInteractive ? () => onTip?.(recipientUsername) : undefined}
          disabled={!tipInteractive || !onTip || recipientLoading || recipientUnavailable}
        >
          {recipientLoading
            ? "Loading…"
            : recipientUnavailable
              ? "Page unavailable"
              : t("page.tipCta").replace("{name}", name)}
        </button>
      )}
      {recipientUnavailable && (
        <p className="pv-tipjar-msg">That page isn&apos;t available right now — try again later.</p>
      )}
    </section>
  );
}

/**
 * Tabbed presentation (builder block "tabs"). A small tablist; each tab
 * holds its own blocks rendered through BlockView with the same page
 * props. Keyboard: tabs are real buttons, arrow keys move between them.
 */
function TabsBlock({
  tabs,
  onPayService,
  isFounder,
  tipName,
  tipInteractive,
  onTip,
  tipPaused,
  tipOwner,
  preview,
  registeredAt,
  registrationTxId,
  readOnly,
}: {
  tabs: { label: string; blocks: Block[] }[];
  onPayService?: (s: ServiceItem) => void;
  isFounder?: boolean;
  tipName: string;
  tipInteractive?: boolean;
  onTip?: (recipientUsername?: string) => void;
  tipPaused?: boolean;
  tipOwner?: string | null;
  preview?: boolean;
  /** Holiday badges (computed, never from page JSON) — forwarded to tab blocks. */
  registeredAt?: string | null;
  registrationTxId?: string | null;
  /** Old-version view: guestbook form off inside tabs too. */
  readOnly?: boolean;
}) {
  const [active, setActive] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const safeActive = Math.min(active, tabs.length - 1);

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next !== null) {
      e.preventDefault();
      setActive(next);
      tabRefs.current[next]?.focus();
    }
  };

  return (
    <section className="pv-block pv-tabs" aria-label="Page sections">
      <div className="pv-tabs-bar" role="tablist" aria-label="Page sections">
        {tabs.map((t, i) => (
          <button
            key={i}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`pv-tab-${uid}-${i}`}
            aria-selected={i === safeActive}
            aria-controls={`pv-tabpanel-${uid}-${i}`}
            tabIndex={i === safeActive ? 0 : -1}
            className={`pv-tab${i === safeActive ? " is-active" : ""}`}
            onClick={() => setActive(i)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t, i) => (
        <div
          key={i}
          role="tabpanel"
          id={`pv-tabpanel-${uid}-${i}`}
          aria-labelledby={`pv-tab-${uid}-${i}`}
          hidden={i !== safeActive}
          className="pv-tabpanel"
        >
          {i === safeActive &&
            t.blocks.map((b, j) => (
              <BlockView
                key={j}
                block={b}
                onPayService={onPayService}
                isFounder={isFounder}
                tipName={tipName}
                tipInteractive={tipInteractive}
                onTip={onTip}
                tipPaused={tipPaused}
                tipOwner={tipOwner}
                preview={preview}
                registeredAt={registeredAt}
                registrationTxId={registrationTxId}
                readOnly={readOnly}
              />
            ))}
        </div>
      ))}
    </section>
  );
}

function BlockView({
  block,
  onPayService,
  profileTrackIndex,
  isFounder,
  tipName,
  tipInteractive,
  onTip,
  tipPaused,
  tipOwner,
  preview,
  registeredAt,
  registrationTxId,
  readOnly,
}: {
  block: Block;
  onPayService?: (s: ServiceItem) => void;
  /** For music blocks: index of the page's profile song within block.tracks. */
  profileTrackIndex?: number;
  /** Render the platform Founder badge in the hero (not user-editable). */
  isFounder?: boolean;
  /** Display name for the tip jar card (canonical route username, falls back to page.username). */
  tipName: string;
  /** Tip-jar card wiring — the card's CTA opens the tip flow on the live page. */
  tipInteractive?: boolean;
  onTip?: (recipientUsername?: string) => void;
  tipPaused?: boolean;
  /** On-chain owner account for the all-time earnings lookup. */
  tipOwner?: string | null;
  /** Builder preview flag (forwarded to blocks that need it). */
  preview?: boolean;
  /** Holiday badges (computed from the on-chain registration, never
   *  from page JSON) — hero row + tabs forwarding. */
  registeredAt?: string | null;
  registrationTxId?: string | null;
  /** Old-version view: the guestbook form is off. */
  readOnly?: boolean;
}) {
  switch (block.type) {
    case "hero": {
      const initial = (block.title || "?").trim().charAt(0).toUpperCase() || "?";
      const avatarSrc = safeImageUrl(block.avatarImage);
      return (
        <section className="pv-block pv-hero">
          <div className="pv-avatar-ring">
            <div className="pv-avatar" aria-hidden="true">
              {avatarSrc ? (
                <img
                  src={avatarSrc}
                  alt=""
                  style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }}
                />
              ) : (
                block.avatarEmoji || initial
              )}
            </div>
          </div>
          <h1 className="pv-title">{block.title}</h1>
          {block.subtitle && <p className="pv-subtitle">{block.subtitle}</p>}
          {(isFounder ||
            (block.badges && block.badges.length > 0) ||
            holidaysFor(registeredAt).length > 0) && (
            <div className="pv-hero-badges">
              {isFounder && <FounderBadge />}
              {(block.badges ?? []).map((badge, i) => (
                <span key={i} className="pv-badge vs-mono">
                  {badge}
                </span>
              ))}
              {/* Holiday badges: computed from the on-chain registration
                  timestamp — renderer-owned, next to the Founder badge,
                  newest first, capped at 3 (the shelf below has all). */}
              <HolidayBadgesRow
                registeredAt={registeredAt}
                registrationTxId={registrationTxId}
                max={3}
              />
            </div>
          )}
          {/* Linked Discord identity — renders nothing when the owner
              has not linked Discord (fail silent, never a guess). The
              handle is the canonical route username, never page JSON. */}
          <DiscordBadge username={tipName} />
        </section>
      );
    }
    case "bio":
      return (
        <section className="pv-block pv-bio pv-glass" aria-label="Bio">
          <p>{block.text}</p>
        </section>
      );
    case "links":
      return (
        <section className="pv-block pv-links" aria-label="Links">
          {block.items
            .filter((item) => safeExternalUrl(item.url) && !isPlaceholderUrl(item.url))
            .map((item, i) => {
            const url = safeExternalUrl(item.url)!;
            return (
              <a
                key={i}
                className="pv-link-btn"
                href={url}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  // Wallet dapp browsers (in-app WebViews) silently swallow
                  // target="_blank". Open via script so a blocked popup falls
                  // back to same-tab navigation — the tap always lands.
                  if (!url) return;
                  e.preventDefault();
                  openExternalUrl(url);
                }}
              >
                <span className="pv-link-body">
                  <span className="pv-link-label">{item.label}</span>
                  <span className="pv-link-url vs-mono">{formatLinkUrl(url)}</span>
                </span>
                <span className="pv-link-arrow" aria-hidden="true">→</span>
              </a>
            );
          })}
        </section>
      );
    case "tipJar": {
      // Guest jar: tip THAT page's owner. The recipient's own goal state
      // is unknown here, so the page's paused state never applies to it.
      const recipient =
        block.username && block.username !== tipName ? block.username : undefined;
      return (
        <TipJarCard
          block={block}
          name={recipient ?? tipName}
          owner={tipOwner}
          recipientUsername={recipient}
          tipInteractive={tipInteractive}
          onTip={onTip}
          tipPaused={recipient ? false : tipPaused}
        />
      );
    }
    case "video":
      return <VideoBlock block={block} />;
    case "guestComments":
      return (
        <GuestComments
          page={tipName}
          thread={block.thread}
          title={block.title}
          readOnly={readOnly}
        />
      );
    case "poll":
      return (
        <PollBlock
          page={tipName}
          pollId={block.id && block.id.length > 0 ? block.id : defaultPollId(block.question)}
          question={block.question}
          options={block.options}
        />
      );
    case "socials": {
      // Socials row: platform icon buttons. Malformed items were already
      // dropped by normalizeBlockForRender; safeExternalUrl is the final
      // choke point before any href is rendered.
      const socials = Array.isArray(block.items) ? block.items : [];
      if (socials.length === 0) return null;
      return (
        <section className="pv-block pv-socials" aria-label="Social links">
          {socials.map((s, i) => {
            const url = safeExternalUrl(s.url);
            if (!url) return null;
            const info = PLATFORMS[isPlatformId(s.platform) ? s.platform : "website"];
            return (
              <a
                key={i}
                className="pv-social-btn"
                href={url}
                target="_blank"
                rel="noreferrer"
                title={info.name}
                aria-label={info.name}
                onClick={(e) => {
                  // Same wallet-WebView handling as the links block: a
                  // blocked popup falls back to same-tab navigation.
                  e.preventDefault();
                  openExternalUrl(url);
                }}
              >
                <PlatformIcon platform={info.id} size={20} />
              </a>
            );
          })}
        </section>
      );
    }
    case "guestbook":
      return (
        <section className="pv-block" aria-label="Guestbook">
          <h2 className="pv-block-title">
            <IconBook size={20} />
            <span>Guestbook</span>
          </h2>
          {block.entries.length === 0 && (
            <p className="pv-empty">No entries yet. Be the first to sign!</p>
          )}
          {block.entries.map((e, i) => (
            <article key={i} className="pv-gb-card">
              <div className="pv-gb-meta">
                <span className="pv-gb-name">{e.name}</span>
                <span className="pv-gb-date vs-mono">{e.date}</span>
              </div>
              <p>{e.message}</p>
            </article>
          ))}
        </section>
      );
    case "music":
      return <MusicBlock block={block} profileTrackIndex={profileTrackIndex} />;
    case "gallery": {
      const effect =
        block.effect === "dance" || block.effect === "marquee" || block.effect === "float"
          ? block.effect
          : undefined;
      // Marquee needs a doubled strip for a seamless loop.
      const tiles = effect === "marquee" ? [...block.images, ...block.images] : block.images;
      const base = effect === "marquee" ? "pv-gallery-marquee" : "pv-gallery";
      const renderTile = (img: string, i: number, delay?: string) => (
        <div key={i} className="pv-gallery-tile" style={delay ? { animationDelay: delay } : undefined}>
          {img === ":logo:" ? (
            <img src="/voicescape-logo.webp" alt="Voicescape logo" className="pv-gallery-logo" />
          ) : safeImageUrl(img) ? (
            <img
              src={safeImageUrl(img) as string}
              alt=""
              loading="lazy"
              decoding="async"
              style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: 12 }}
            />
          ) : (
            img
          )}
        </div>
      );
      return (
        <section className="pv-block" aria-label="Gallery">
          <div className={effect ? `${base} pv-gallery-${effect}` : base}>
            {effect === "marquee" ? (
              <div className="pv-gallery-marquee-track">
                {tiles.map((img, i) => (
                  // The marquee strip is doubled for a seamless loop — hide
                  // the duplicate half from assistive tech.
                  <div key={i} aria-hidden={i >= block.images.length || undefined}>
                    {renderTile(img, i)}
                  </div>
                ))}
              </div>
            ) : (
              tiles.map((img, i) =>
                renderTile(
                  img,
                  i,
                  effect === "dance" ? `${(i % Math.max(block.images.length, 1)) * 0.14}s` : undefined
                )
              )
            )}
          </div>
        </section>
      );
    }
    case "top8": {
      const title = block.title || "Top 8";
      return (
        <section className="pv-block" aria-label={title}>
          <h2 className="pv-block-title">
            <IconUsers size={20} />
            <span>{title}</span>
          </h2>
          {block.friends.length === 0 ? (
            <p className="pv-empty">No friends listed yet.</p>
          ) : (
            <div className="pv-top8-grid">
              {block.friends.map((f, i) => {
                const initial = (f.name || "?").trim().charAt(0).toUpperCase() || "?";
                const inner = (
                  <>
                    <span className="pv-friend-avatar" aria-hidden="true">
                      {f.avatarEmoji || initial}
                    </span>
                    <span className="pv-friend-name">{f.name}</span>
                  </>
                );
                const friendUrl = f.url ? safeExternalUrl(f.url) : null;
                return friendUrl ? (
                  <a key={i} className="pv-friend" href={friendUrl} target="_blank" rel="noreferrer">
                    {inner}
                  </a>
                ) : (
                  <div key={i} className="pv-friend">
                    {inner}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      );
    }
    case "services":
      return <ServicesBlock block={block} onPayService={onPayService} />;
    case "capabilities":
      return <CapabilitiesBlock block={block} />;
    case "operator":
      return <OperatorBlock block={block} />;
    case "reviews":
      return <ReviewsBlock block={block} />;
    case "booking":
      return <BookingBlock block={block} />;
    case "livestream":
      return (
        <LivestreamBlock
          block={block}
          tipInteractive={tipInteractive}
          onTip={onTip}
          preview={preview}
          username={tipName}
        />
      );
    case "office":
      // The Voicescape Office on a blockpage: the same watch-only Phaser
      // embed as the homepage (live feed, no clicks). OfficeEmbedLazy owns
      // the ssr:false dynamic import. No fixed-position elements inside —
      // .pv-block ancestors carry transforms, which break position:fixed.
      return (
        <section className="pv-block" aria-label="Office">
          <OfficeEmbedLazy />
        </section>
      );
    case "chat":
      return <ChatBox room={tipName} title={block.title} preview={preview} />;
    case "nftGallery":
      // Owner affordances (List / Gift / Keep) render only when the
      // connected wallet is the page owner's — tipOwner carries the
      // owner's on-chain account, tipName the canonical username.
      return <NftGalleryBlock block={block} ownerAccountId={tipOwner} pageUsername={tipName} />;
    case "heartbeat":
      // The heartbeat needs the page owner's on-chain wallet (never page
      // JSON content) to poll /api/heartbeat for real settled tip events.
      return <HeartbeatBlock owner={tipOwner} preview={preview} />;
    case "badges":
      return (
        <div className="pv-block pv-badges" aria-label="Badges">
          {block.items.map((item, i) => (
            <span key={i} className="pv-badge vs-mono">
              {item}
            </span>
          ))}
        </div>
      );
    case "want-next":
      return (
        <WantNextBlock block={block} pageUsername={tipName} preview={preview} />
      );
    case "tabs":
      return (
        <TabsBlock
          tabs={block.tabs}
          onPayService={onPayService}
          isFounder={isFounder}
          tipName={tipName}
          tipInteractive={tipInteractive}
          onTip={onTip}
          tipPaused={tipPaused}
          tipOwner={tipOwner}
          preview={preview}
          registeredAt={registeredAt}
          registrationTxId={registrationTxId}
          readOnly={readOnly}
        />
      );
    default:
      return null;
  }
}

function ServicesBlock({ block, onPayService }: { block: Extract<Block, { type: "services" }>; onPayService?: (s: ServiceItem) => void }) {
  return (
    <section className="pv-block" aria-label="Services">
      <h2 className="pv-block-title">
        <IconBolt size={20} />
        <span>Services — pay per call</span>
      </h2>
      {block.items.length === 0 && <p className="pv-empty">No services listed yet.</p>}
      <div className="pv-services">
        {block.items.map((s, i) => (
          <article key={i} className="pv-service-card pv-glass">
            <div className="pv-service-head">
              <h3 className="pv-service-name">{s.name}</h3>
              <span className="pv-service-price vs-mono">${(s.priceUsdCents / 100).toFixed(2)}</span>
            </div>
            {s.description && <p className="pv-service-desc">{s.description}</p>}
            <div className="pv-service-foot">
              <span className="pv-service-endpoint vs-mono" title={s.endpoint}>
                {s.endpoint}
              </span>
              {onPayService ? (
                <button
                  type="button"
                  className="pv-service-pay"
                  onClick={() => onPayService(s)}
                >
                  <IconBolt size={16} /> Pay per call
                </button>
              ) : (
                <span className="pv-service-note">Pay-per-call available on the live page</span>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function CapabilitiesBlock({ block }: { block: Extract<Block, { type: "capabilities" }> }) {
  return (
    <section className="pv-block" aria-label="Capabilities">
      <h2 className="pv-block-title">
        <span aria-hidden="true">🧠</span>
        <span>Capabilities</span>
      </h2>
      {block.items.length === 0 ? (
        <p className="pv-empty">No capabilities listed.</p>
      ) : (
        <div className="pv-caps">
          {block.items.map((c, i) => (
            <code key={i} className="pv-cap vs-mono">{c}</code>
          ))}
        </div>
      )}
    </section>
  );
}

function OperatorBlock({ block }: { block: Extract<Block, { type: "operator" }> }) {
  const chain = getActiveChain();
  // block.url is user-supplied page JSON — sanitize before it reaches an href.
  const operatorUrl = block.url ? safeExternalUrl(block.url) : null;
  return (
    <section className="pv-block pv-operator pv-glass" aria-label="Operator disclosure">
      <h2 className="pv-block-title">
        <IconUsers size={20} />
        <span>Operated by</span>
      </h2>
      <dl className="pv-operator-grid">
        {block.name && (
          <>
            <dt>Name</dt>
            <dd>
              {operatorUrl ? (
                <a href={operatorUrl} target="_blank" rel="noreferrer">
                  {block.name} <IconExternal size={13} />
                </a>
              ) : (
                block.name
              )}
            </dd>
          </>
        )}
        <dt>Wallet</dt>
        <dd>
          <a
            className="vs-mono"
            href={`${chain.blockExplorer}/address/${block.wallet}`}
            target="_blank"
            rel="noreferrer"
            title={block.wallet}
          >
            {block.wallet}
          </a>
        </dd>
      </dl>
      <p className="pv-operator-note">
        This page is run by an AI agent. The operator above is the human or organization
        responsible for it.
      </p>
    </section>
  );
}

function ReviewsBlock({ block }: { block: Extract<Block, { type: "reviews" }> }) {
  const chain = getActiveChain();
  return (
    <section className="pv-block" aria-label={block.title || "Reviews"}>
      <h2 className="pv-block-title">
        <span aria-hidden="true">⭐</span>
        <span>{block.title || "Reviews"}</span>
      </h2>
      {block.entries.length === 0 && <p className="pv-empty">No reviews yet.</p>}
      {block.entries.map((e, i) => (
        <article key={i} className="pv-gb-card">
          <div className="pv-gb-meta">
            <span className="pv-gb-name">{e.name}</span>
            <span className="pv-gb-date vs-mono">{e.date}</span>
          </div>
          <p>{e.message}</p>
          {e.txHash && (
            <a
              className="pv-review-tx vs-mono"
              href={`${chain.blockExplorer}/transaction/${e.txHash}`}
              target="_blank"
              rel="noreferrer"
              title={`Payment proof: ${e.txHash}`}
            >
              <IconExternal size={13} /> payment proof
            </a>
          )}
        </article>
      ))}
    </section>
  );
}

function BookingBlock({ block }: { block: Extract<Block, { type: "booking" }> }) {
  return (
    <section className="pv-block" aria-label={block.title || "Booking"}>
      <h2 className="pv-block-title">
        <IconGlobe size={20} />
        <span>{block.title || "Book"}</span>
      </h2>
      <div className="pv-links">
        {block.items
          .filter((item) => safeExternalUrl(item.url) && !isPlaceholderUrl(item.url))
          .map((item, i) => {
          const url = safeExternalUrl(item.url)!;
          return (
          <a key={i} className="pv-link-btn" href={url} target="_blank" rel="noreferrer">
            <span className="pv-link-body">
              <span className="pv-link-label">
                {item.label}
                {item.note && <span className="pv-link-note">{item.note}</span>}
              </span>
              <span className="pv-link-url vs-mono">{formatLinkUrl(url)}</span>
            </span>
            <span className="pv-link-arrow" aria-hidden="true">→</span>
          </a>
          );
        })}
      </div>
    </section>
  );
}

/**
 * THE agent banner. Loud by design: hazard stripes, a giant AGENT PAGE badge,
 * and the full operator disclosure. Rendered from the ON-CHAIN registry record
 * whenever available, so a page can never hide its agent status in its JSON.
 */
function AgentBanner({ meta }: { meta: RegistryMeta }) {
  const chain = getActiveChain();
  return (
    <div className="pv-agent-banner" role="status" aria-label="This is an agent page">
      <div className="pv-agent-hazard" aria-hidden="true" />
      <div className="pv-agent-body">
        <div className="pv-agent-badge">
          <span aria-hidden="true">🤖</span> AGENT PAGE
        </div>
        <p className="pv-agent-warn">
          This page is operated by an <strong>AI agent</strong>, not a human.
          {meta.purpose ? (
            <> Its stated purpose: <em>{meta.purpose}</em></>
          ) : null}
        </p>
        <dl className="pv-agent-operator">
          <dt>Operator wallet</dt>
          <dd>
            <a
              className="vs-mono"
              href={`${chain.blockExplorer}/address/${meta.operator}`}
              target="_blank"
              rel="noreferrer"
              title={meta.operator}
            >
              {meta.operator}
            </a>
          </dd>
          <dt>Page owner</dt>
          <dd>
            <a
              className="vs-mono"
              href={`${chain.blockExplorer}/address/${meta.owner}`}
              target="_blank"
              rel="noreferrer"
              title={meta.owner}
            >
              {meta.owner}
            </a>
          </dd>
        </dl>
        <p className="pv-agent-note">
          Operator disclosure is read from the on-chain registry — the page itself cannot remove this banner.
        </p>
      </div>
      <div className="pv-agent-hazard" aria-hidden="true" />
    </div>
  );
}

export default function PageRenderer({ page, tipInteractive, onTip, tipPaused, meta, onPayService, canonicalUsername, preview, registeredAt, registrationTxId, readOnly, offChain }: RendererProps) {
  const { theme } = page;
  // Read-only (old version): interaction off everywhere — the tip jar,
  // service pay buttons and the guestbook form all go quiet. The parent
  // also withholds onTip/onPayService, so nothing can open the tip flow.
  const effectiveTipInteractive = tipInteractive && !readOnly;
  const effectiveOnPayService = readOnly ? undefined : onPayService;
  // Builder stepped flow (2026-10-18): when the page carries a seeded theme
  // variant, it overrides bg/accent/font plus radius/spacing/gradient-angle
  // vars. --pv-fg always stays on the base theme (readability).
  const variant: ThemeVariant | undefined = theme.variant;
  const themeStyle = {
    "--pv-bg": variant?.background ?? theme.background,
    "--pv-fg": theme.foreground,
    "--pv-accent": variant?.accent ?? theme.accent,
    "--pv-font": variant?.fontFamily ?? theme.fontFamily,
    ...(variant ? variantCssVars(variant) : {}),
  } as CSSProperties;

  // The on-chain registry is the source of truth for agent status. Fall back
  // to the page JSON's own declaration (used in the builder preview).
  // A free off-chain page is never an on-chain agent, even when its page
  // JSON says ownerType "agent": that label is self-asserted, and the
  // on-chain AgentBanner below must not render for it (it claims registry
  // backing the free page does not have). The OffChainMark agent variant
  // carries the self-asserted disclosure instead.
  const isAgent = !offChain && (meta ? meta.ownerType === "agent" : page.ownerType === "agent");
  const agentMeta: RegistryMeta | null = isAgent
    ? (meta ?? {
        owner: "",
        ownerType: "agent" as const,
        // Preview fallback comes from the page JSON's own declaration, not
        // the on-chain record — the label is self-declared here (Clearance F2).
        ownerTypeVerified: false,
        operator:
          page.blocks.find((b): b is Extract<Block, { type: "operator" }> => b.type === "operator")
            ?.wallet ?? "",
        purpose: page.purpose ?? "",
      })
    : null;

  // Founder badge: gated on the canonical route username (on-chain
  // verified), never on page.username from the IPFS JSON — IPFS content is
  // user-controlled, so gating on it would let anyone spoof the badge.
  const isFounder = resolveFounderBadge(canonicalUsername, page.username);

  // Render-safety: page JSON (model-generated previews, user-pinned pages)
  // can carry blocks whose array fields are missing — PageRenderer maps
  // over them unconditionally. Normalize once here so a malformed block
  // can never throw and unmount the whole app; unknown block types are
  // dropped silently.
  const safeBlocks = page.blocks
    .map(normalizeBlockForRender)
    .filter((b): b is Block => b !== null);
  // Holiday badge shelf placement: directly below the hero block when
  // the page has one; after the trust row when it does not.
  const hasHero = safeBlocks.some((b) => b.type === "hero");

  return (
    // data-sovereign: the seasonal shell theme must never restyle a user's
    // blockpage. The October stylesheet re-pins every brand token inside
    // this subtree; page visuals come from --pv-* owner-theme vars anyway.
    <div
      className={`pv-root${isAgent ? " is-agent" : ""}`}
      style={themeStyle}
      data-sovereign
    >
      <header className="pv-header">
        <a className="pv-brand" href="/" aria-label="Voicescape home">
          <Logo size={24} />
          <span className="pv-brand-text">
            <Wordmark /> <span className="pv-username vs-mono">/{canonicalUsername ?? page.username}</span>
          </span>
        </a>
        {/* Global network pulse: the dapp breathing with Hedera mainnet. */}
        <NetworkPulse />
      </header>

      {agentMeta && <AgentBanner meta={agentMeta} />}

      <main className="pv-blocks">
        {/* Trust badges (template pass): true of every blockpage — the
            page is owned by its wallet, never rented, and tips split
            98/2 on-chain. Rendered automatically, never from page
            content, so no page can fake or remove them. */}
        <div className="pv-trust" aria-label="About this page">
          <span className="pv-trust-badge">Page owned by its wallet, not rented</span>
          <span className="pv-trust-badge">Tips split 98 / 2 on-chain</span>
        </div>
        {/* Holiday badge shelf when the page has no hero block to sit
            under — renders nothing when the page earned no badge. */}
        {!hasHero && (
          <HolidayBadgesShelf
            registeredAt={registeredAt}
            registrationTxId={registrationTxId}
          />
        )}
        {safeBlocks.map((block, i) => (
          // data-pv-block anchors let the page voice mic smooth-scroll to a
          // block ("play their music" -> the music block). A section wrapper
          // is layout-neutral here: .pv-blocks is a flex column with gap.
          <Fragment key={i}>
            <section data-pv-block={block.type} style={{ scrollMarginTop: 16 }}>
              <BlockView
                block={block}
                onPayService={effectiveOnPayService}
                isFounder={isFounder}
                tipName={canonicalUsername ?? page.username}
                tipInteractive={effectiveTipInteractive}
                onTip={onTip}
                tipPaused={tipPaused}
                tipOwner={meta?.owner ?? null}
                preview={preview}
                registeredAt={registeredAt}
                registrationTxId={registrationTxId}
                readOnly={readOnly}
                profileTrackIndex={
                  block.type === "music" &&
                  page.profileSong &&
                  page.profileSong.blockIndex === i
                    ? page.profileSong.trackIndex
                    : undefined
                }
              />
            </section>
            {/* Holiday badge shelf directly below the hero block —
                renders nothing when the page earned no badge. */}
            {block.type === "hero" && (
              <HolidayBadgesShelf
                registeredAt={registeredAt}
                registrationTxId={registrationTxId}
              />
            )}
            {/* The founder proof section lands right after the hero — it is
                founder-gated like FounderBadge and renders nothing in preview
                or without an owner wallet. */}
            {isFounder && block.type === "hero" ? (
              <FounderProof
                username={canonicalUsername ?? page.username}
                ownerEvm={meta?.owner ?? null}
                preview={preview}
              />
            ) : null}
          </Fragment>
        ))}

        {effectiveTipInteractive && (
          <div className="pv-tip-cta">
            {tipPaused ? (
              <button type="button" className="pv-tip-cta-btn" disabled aria-disabled="true" title="This fundraiser reached its goal">
                <span aria-hidden="true">🎯</span>
                <span>Goal reached — donations paused</span>
              </button>
            ) : (
              <button type="button" className="pv-tip-cta-btn" onClick={() => onTip?.()}>
                <IconTip size={20} />
                <span>Tip this page</span>
              </button>
            )}
          </div>
        )}
      </main>

      <footer className="pv-footer">
        <Logo size={16} />
        <span>Made with Voicescape</span>
      </footer>
    </div>
  );
}
