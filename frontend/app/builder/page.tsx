"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import PageRenderer from "@/components/PageRenderer";
import Logo from "@/components/Logo";
import { VoiceInput } from "@/components/VoiceInput";
import { consumeOnboardDraft, consumeBuddyDraft, consumeBuddyPublishIntent, ONBOARD_DRAFT_KEY } from "@/components/Onboarding";
import { markPublished } from "@/components/OnboardingTrigger";
import { stashClaimCongrats } from "@/lib/claim-congrats";
import {
  IconArrowRight,
  IconBolt,
  IconBook,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconExternal,
  IconGlobe,
  IconGrid,
  IconLink,
  IconMusic,
  IconPlay,
  IconPlus,
  IconSpark,
  IconTip,
  IconTrash,
  IconUsers,
  PlatformIcon,
} from "@/components/icons";
import {
  PICKER_BLOCK_TYPES,
  PICKER_LABELS,
  createDefaultBlock,
  isValidPage,
  type Block,
  type BlockType,
  type MusicTrack,
  type ProfileSongRef,
  type VoicescapePage,
} from "@/lib/schema";
import { MUSIC_SOURCE_LABELS, parseMusicUrl } from "@/lib/music";
import { validateWantNext } from "@/lib/trade";
import {
  PLATFORMS,
  detectPlatform,
  isPlatformId,
  normalizeSocialUrl,
} from "@/lib/socials";
import { pinAudioFile } from "@/lib/ipfs";
import {
  applyOnboardSocials,
  buildDesignFromLinksInstruction,
  socialsUrls,
} from "@/lib/quickbuild";
import { TEMPLATES, isTemplateVisible, type Template } from "@/lib/templates";
import { createThemeVariant, getTemplateDesign } from "@/lib/template-variants";
import FundingPanel from "@/components/FundingPanel";
import { friendlyWalletError, getHederaPairing, isStaleConnectionError, repairStaleConnection, requestWalletConnectUI, rewakeHederaPairing, useWallet, WALLET_ADAPTERS } from "@/lib/wallet";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { sanitizeDraftName, draftFileUrl } from "@/lib/drafts";
import { WalletConnect } from "@/components/WalletConnect";
import SigninCodeCard from "@/components/SigninCodeCard";
import NftDropCreator from "@/components/NftDropCreator";
import RefundPromiseEditor from "@/components/RefundPromiseEditor";
import RefundClaimPanel from "@/components/RefundClaimPanel";
import { useSession, SignInButton } from "@/lib/session";
import { SESSION_HEADER } from "@/lib/session-message";
import { useHcsSubmit } from "@/components/townhall/useHcsSubmit";
import {
  BYOK_CONSOLE_URL,
  ByokError,
  clearByokKey,
  DEFAULT_BYOK_MODEL,
  generatePageWithByokKey,
  getByokKey,
  hasByokKey,
  setByokKey,
} from "@/lib/byok";
import { getActiveChain } from "@/lib/chains";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { fetchAccountEvmAddress, isSameOnchainOwner } from "@/lib/account-evm";
import { recordConversionEvent } from "@/lib/metrics";
import { recordUsageEvent } from "@/lib/usage";
import { reportError } from "@/lib/report-error";
import { registerPage, updatePage, ZERO_ADDRESS, getRegistryAddress } from "@/lib/contracts";
import {
  deriveUsername,
  deriveUsernameFromEvm,
  fetchRegisteredUsername,
  getVanityName,
  isValidUsername,
  setVanityName,
} from "@/lib/identity";
import { fetchPageJson, pinPageJson } from "@/lib/ipfs";
import {
  fetchSignedPageUpdate,
  signPageUpdateMessage,
  submitSignedPageUpdate,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
} from "@/lib/signed-page-updates";
import { PAGE_UPDATE_WINDOW_MS } from "@/lib/signed-page-update-message";
import {
  decidePageUpdatePublish,
  NoChangesPublishError,
  PublishCancelledError,
} from "@/lib/page-publish-decision";
import { postJson } from "@/lib/townhall";
import {
  createWalletHederaSigner,
  formatUsdCents,
  getX402VibecodeUrl,
  isX402SettlementProven,
  payX402,
  probeX402,
  type X402Rail,
} from "@/lib/x402";
import { AccountId } from "@hiero-ledger/sdk";
import { summarizeChanges, type AiDraft } from "./vibecode-utils";
import "./builder.css";

/* ---------------------------------------------------------------- */
/* Helpers                                                          */
/* ---------------------------------------------------------------- */

/**
 * B5 (flow audit 2026-10-02): local autosave for the builder canvas.
 * A phone tab killed mid-design used to vaporize all work. The canvas now
 * autosaves (debounced) to localStorage, restores on mount, and clears on
 * successful publish. Local-only — never leaves the browser, never
 * auto-publishes.
 */
const BUILDER_AUTOSAVE_KEY = "vs_builder_autosave";

interface BuilderAutosave {
  v: 1;
  savedAt: number;
  templateId: string;
  username: string;
  page: VoicescapePage;
  /** Stepped flow (2026-10-18): resume mid-flow after a killed tab. */
  path?: BuilderPath;
}

function readBuilderAutosave(): BuilderAutosave | null {
  try {
    const raw = localStorage.getItem(BUILDER_AUTOSAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BuilderAutosave>;
    if (parsed?.v !== 1 || typeof parsed.savedAt !== "number") return null;
    if (typeof parsed.templateId !== "string" || !TEMPLATES.some((t) => t.id === parsed.templateId))
      return null;
    if (typeof parsed.username !== "string") return null;
    if (!isValidPage(parsed.page)) return null;
    // Stepped flow: sanitize the restored path — unknown values restart
    // at the path-choice screen instead of breaking the step renderer.
    const path = parsed.path === "self" || parsed.path === "ai" ? parsed.path : "undecided";
    return { ...(parsed as BuilderAutosave), path };
  } catch {
    return null;
  }
}

/** Clear the autosave — called on successful publish. Never throws. */
function clearBuilderAutosave(): void {
  try {
    localStorage.removeItem(BUILDER_AUTOSAVE_KEY);
  } catch {
    /* ignore */
  }
}

function setBlock(blocks: Block[], index: number, next: Block): Block[] {
  const copy = [...blocks];
  copy[index] = next;
  return copy;
}

function truncMiddle(v: string, head = 6, tail = 4): string {
  return v.length > head + tail + 3 ? `${v.slice(0, head)}…${v.slice(-tail)}` : v;
}

const shortFont = (f: string) => f.split(",")[0];

function BlockTypeIcon({ type, size = 16 }: { type: BlockType; size?: number }) {
  switch (type) {
    case "hero":
      return <IconSpark size={size} />;
    case "bio":
      return <IconBook size={size} />;
    case "links":
      return <IconLink size={size} />;
    case "socials":
      return <IconGlobe size={size} />;
    case "music":
      return <IconMusic size={size} />;
    case "gallery":
      return <IconGrid size={size} />;
    case "guestbook":
      return <IconUsers size={size} />;
    case "tipJar":
      return <IconTip size={size} />;
    case "services":
      return <IconBolt size={size} />;
    case "capabilities":
      return <IconSpark size={size} />;
    case "operator":
      return <IconUsers size={size} />;
    case "reviews":
      return <IconBook size={size} />;
    case "booking":
      return <IconLink size={size} />;
    case "heartbeat":
      return <IconBolt size={size} />;
    case "tabs":
      return <IconGrid size={size} />;
    case "badges":
      return <IconSpark size={size} />;
    case "nftGallery":
      return <IconGrid size={size} />;
    case "video":
      return <IconPlay size={size} />;
    case "guestComments":
      return <IconUsers size={size} />;
    case "poll":
      return <IconGrid size={size} />;
  }
}

/* ---------------------------------------------------------------- */
/* Per-block field editors                                           */
/* ---------------------------------------------------------------- */

/**
 * Editor for the music block: paste platform links (auto-detected), upload
 * your own audio to IPFS, reorder/remove tracks, and mark one track as the
 * Featured profile song (stored page-level).
 */
function MusicTrackEditor({
  block,
  blockIndex,
  onChange,
  profileSong,
  onProfileSongChange,
}: {
  block: Extract<Block, { type: "music" }>;
  blockIndex: number;
  onChange: (next: Block) => void;
  profileSong?: ProfileSongRef;
  onProfileSongChange: (ref: ProfileSongRef | undefined) => void;
}) {
  const tracks: MusicTrack[] = Array.isArray(block.tracks) ? block.tracks : [];
  const [linkInput, setLinkInput] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const addTrack = (t: MusicTrack) =>
    onChange({ ...block, tracks: [...tracks, t] });

  const addLink = () => {
    const parsed = parseMusicUrl(linkInput);
    if (!parsed) {
      setLinkError("Couldn't detect a Spotify, YouTube, or SoundCloud track in that link.");
      return;
    }
    setLinkError(null);
    setLinkInput("");
    addTrack(parsed);
  };

  const moveTrack = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= tracks.length) return;
    const next = [...tracks];
    [next[i], next[j]] = [next[j], next[i]];
    onChange({ ...block, tracks: next });
    // Keep the profile-song ref pointing at the same track after reordering.
    if (profileSong && profileSong.blockIndex === blockIndex) {
      if (profileSong.trackIndex === i)
        onProfileSongChange({ blockIndex, trackIndex: j });
      else if (profileSong.trackIndex === j)
        onProfileSongChange({ blockIndex, trackIndex: i });
    }
  };

  const removeTrack = (i: number) => {
    onChange({ ...block, tracks: tracks.filter((_, k) => k !== i) });
    if (profileSong && profileSong.blockIndex === blockIndex) {
      if (profileSong.trackIndex === i) onProfileSongChange(undefined);
      else if (profileSong.trackIndex > i)
        onProfileSongChange({ blockIndex, trackIndex: profileSong.trackIndex - 1 });
    }
  };

  const uploadFile = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const cid = await pinAudioFile(file);
      const base = file.name.replace(/\.[^.]+$/, "");
      addTrack({ source: "ipfs", id: cid, title: base || "My track" });
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  };

  const isProfile = (i: number) =>
    profileSong?.blockIndex === blockIndex && profileSong.trackIndex === i;

  return (
    <>
      <div className="vb-row" style={{ gap: 8 }}>
        <input
          className="vs-input"
          style={{ flex: 1 }}
          value={linkInput}
          placeholder="Paste a Spotify, YouTube, or SoundCloud link"
          onChange={(e) => setLinkInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addLink();
            }
          }}
          aria-label="Paste a music link"
        />
        <button type="button" className="vs-btn vs-btn-ghost" onClick={addLink}>
          <IconPlus size={16} /> Add track
        </button>
      </div>
      {linkError && <p className="vb-error">{linkError}</p>}

      <div className="vb-row" style={{ gap: 8, marginTop: 8, alignItems: "center" }}>
        <label className="vs-btn vs-btn-ghost" style={{ cursor: "pointer" }}>
          <IconMusic size={16} /> {uploading ? "Uploading…" : "Upload your own music"}
          <input
            type="file"
            accept="audio/*"
            hidden
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void uploadFile(f);
            }}
          />
        </label>
        <span className="vs-hint">MP3, WAV, OGG… up to 25 MB, pinned to IPFS</span>
      </div>
      {uploadError && <p className="vb-error">{uploadError}</p>}

      {tracks.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
          {tracks.map((t, i) => (
            <div key={`${t.source}-${t.id}-${i}`} className="vb-row" style={{ gap: 8, alignItems: "center" }}>
              <span className="vs-chip" title={t.id}>
                {MUSIC_SOURCE_LABELS[t.source]}
              </span>
              <input
                className="vs-input"
                style={{ flex: 1, minWidth: 0 }}
                value={t.title ?? ""}
                placeholder="Title"
                aria-label={`Track ${i + 1} title`}
                onChange={(e) => {
                  const next = [...tracks];
                  next[i] = { ...next[i], title: e.target.value };
                  onChange({ ...block, tracks: next });
                }}
              />
              <input
                className="vs-input"
                style={{ flex: 1, minWidth: 0 }}
                value={t.artist ?? ""}
                placeholder="Artist"
                aria-label={`Track ${i + 1} artist`}
                onChange={(e) => {
                  const next = [...tracks];
                  next[i] = { ...next[i], artist: e.target.value };
                  onChange({ ...block, tracks: next });
                }}
              />
              <button
                type="button"
                className="vb-icon-btn"
                title="Move up"
                aria-label={`Move track ${i + 1} up`}
                disabled={i === 0}
                onClick={() => moveTrack(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="vb-icon-btn"
                title="Move down"
                aria-label={`Move track ${i + 1} down`}
                disabled={i === tracks.length - 1}
                onClick={() => moveTrack(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className={`vb-icon-btn${isProfile(i) ? " is-active" : ""}`}
                title={isProfile(i) ? "Profile song (click to unset)" : "Set as profile song"}
                aria-label={isProfile(i) ? "Unset profile song" : `Set track ${i + 1} as profile song`}
                aria-pressed={isProfile(i)}
                onClick={() =>
                  onProfileSongChange(
                    isProfile(i) ? undefined : { blockIndex, trackIndex: i },
                  )
                }
              >
                ★
              </button>
              <button
                type="button"
                className="vb-icon-btn vb-icon-btn-danger"
                title="Remove track"
                aria-label={`Remove track ${i + 1}`}
                onClick={() => removeTrack(i)}
              >
                <IconTrash size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      {tracks.length === 0 && (
        <p className="vs-hint" style={{ marginTop: 8 }}>
          No tracks yet — paste a link or upload your own music above.
        </p>
      )}
    </>
  );
}

/**
 * Editor for the socials block: paste profile links (platform auto-detected
 * live as you type), per-link remove. Mirrors the music block's paste-to-add
 * pattern — no platform picker needed.
 */
function SocialsEditor({
  block,
  onChange,
}: {
  block: Extract<Block, { type: "socials" }>;
  onChange: (next: Block) => void;
}) {
  const { t } = useLanguage();
  const items = Array.isArray(block.items) ? block.items : [];
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const trimmed = input.trim();
  const detected = trimmed ? detectPlatform(trimmed) : null;

  const addSocial = () => {
    const url = normalizeSocialUrl(input);
    if (!url) {
      setError(t("builder.socialsInvalid"));
      return;
    }
    setError(null);
    setInput("");
    // Already listed — skip the duplicate silently.
    if (items.some((s) => s.url === url)) return;
    onChange({ ...block, items: [...items, { platform: detectPlatform(url), url }] });
  };

  const updateUrl = (i: number, raw: string) => {
    onChange({
      ...block,
      items: items.map((s, j) =>
        j === i ? { ...s, url: raw, platform: detectPlatform(raw) } : s
      ),
    });
  };

  return (
    <>
      <span className="vs-label">{t("builder.socialsTitle")}</span>
      <p className="vs-hint" style={{ marginTop: 0 }}>
        {t("builder.socialsDesc")}
      </p>
      {items.map((s, i) => {
        const pid = isPlatformId(s.platform) ? s.platform : "website";
        return (
          <div className="vb-row" key={i}>
            <span className="vb-social-icon" title={PLATFORMS[pid].name}>
              <PlatformIcon platform={pid} size={18} />
            </span>
            <input
              className="vs-input"
              style={{ flex: 1 }}
              value={s.url}
              placeholder={t("builder.socialsPlaceholder")}
              aria-label={`${PLATFORMS[pid].name} URL`}
              onChange={(e) => updateUrl(i, e.target.value)}
            />
            <button
              type="button"
              className="vb-icon-btn vb-icon-btn-danger"
              title={t("builder.socialsRemove")}
              aria-label={`${t("builder.socialsRemove")} ${PLATFORMS[pid].name}`}
              onClick={() =>
                onChange({ ...block, items: items.filter((_, j) => j !== i) })
              }
            >
              <IconClose size={14} />
            </button>
          </div>
        );
      })}
      <div className="vb-row">
        <input
          className="vs-input"
          style={{ flex: 1 }}
          value={input}
          placeholder={t("builder.socialsPlaceholder")}
          aria-label={t("builder.socialsPlaceholder")}
          onChange={(e) => {
            setInput(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addSocial();
            }
          }}
        />
        <button type="button" className="vs-btn vs-btn-ghost" onClick={addSocial}>
          <IconPlus size={16} /> {t("builder.socialsAdd")}
        </button>
      </div>
      {detected && (
        <p className="vs-hint" style={{ marginTop: 4 }}>
          {t("builder.socialsDetected")}: <strong>{PLATFORMS[detected].name}</strong>
        </p>
      )}
      {error && <p className="vb-error">{error}</p>}
      {items.length === 0 && !trimmed && (
        <p className="vs-hint">{t("builder.socialsEmpty")}</p>
      )}
    </>
  );
}

function BlockEditor({
  block,
  index,
  onChange,
  onRemove,
  profileSong,
  onProfileSongChange,
}: {
  block: Block;
  index: number;
  onChange: (next: Block) => void;
  onRemove: () => void;
  /** Page-level profile song ref (music blocks can mark one track as featured). */
  profileSong?: ProfileSongRef;
  onProfileSongChange?: (ref: ProfileSongRef | undefined) => void;
}) {
  return (
    <div className="vb-block vs-card">
      <div className="vb-block-head">
        <span className="vb-block-type">
          <BlockTypeIcon type={block.type} />
          {block.type}
        </span>
        <button
          type="button"
          className="vb-icon-btn vb-icon-btn-danger"
          onClick={onRemove}
          title={`Remove ${block.type} block`}
          aria-label={`Remove ${block.type} block`}
        >
          <IconTrash size={16} />
        </button>
      </div>

      {block.type === "hero" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Title</span>
            <VoiceInput
              className="vs-input"
              multiline={false}
              value={block.title}
              onChange={(title) => onChange({ ...block, title })}
              placeholder="Title — type or tap the mic to dictate"
              ariaLabel="Hero title"
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Subtitle</span>
            <VoiceInput
              className="vs-input"
              multiline={false}
              value={block.subtitle ?? ""}
              onChange={(subtitle) => onChange({ ...block, subtitle })}
              placeholder="Subtitle (optional)"
              ariaLabel="Hero subtitle"
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Avatar</span>
            <input
              className="vs-input"
              value={block.avatarEmoji ?? ""}
              placeholder="Avatar emoji (optional)"
              onChange={(e) => onChange({ ...block, avatarEmoji: e.target.value })}
            />
          </label>
        </>
      )}

      {block.type === "bio" && (
        <label className="vb-field">
          <span className="vs-label">Bio text</span>
          <VoiceInput
            className="vs-input"
            rows={3}
            value={block.text}
            onChange={(text) => onChange({ ...block, text })}
            placeholder="Tell your story — type or tap the mic to dictate"
            ariaLabel="Bio text"
          />
        </label>
      )}

      {block.type === "links" && (
        <>
          <span className="vs-label">Links</span>
          {block.items.map((item, i) => (
            <div className="vb-row" key={i}>
              <input
                className="vs-input"
                style={{ flex: 1 }}
                value={item.label}
                placeholder="Label"
                onChange={(e) => {
                  const items = [...block.items];
                  items[i] = { ...items[i], label: e.target.value };
                  onChange({ ...block, items });
                }}
              />
              <input
                className="vs-input"
                style={{ flex: 2 }}
                value={item.url}
                placeholder="URL"
                onChange={(e) => {
                  const items = [...block.items];
                  items[i] = { ...items[i], url: e.target.value };
                  onChange({ ...block, items });
                }}
              />
              <button
                type="button"
                className="vb-icon-btn vb-icon-btn-danger"
                onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
                title="Remove link"
                aria-label="Remove link"
              >
                <IconClose size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() => onChange({ ...block, items: [...block.items, { label: "New link", url: "https://" }] })}
          >
            <IconPlus size={16} /> Add link
          </button>
        </>
      )}

      {block.type === "socials" && (
        <SocialsEditor block={block} onChange={onChange} />
      )}

      {block.type === "tipJar" && (
        <label className="vb-field">
          <span className="vs-label">Tip jar message</span>
          <input
            className="vs-input"
            value={block.message ?? ""}
            placeholder="Tip jar message (optional)"
            onChange={(e) => onChange({ ...block, message: e.target.value })}
          />
          <span className="vs-hint">
            💸 You keep 98% of every tip — 2% platform fee. The split is
            enforced on-chain, no middleman.
          </span>
        </label>
      )}

      {block.type === "heartbeat" && (
        <p className="vs-hint">
          The Blockchain Heartbeat is automatic — it shows this page&apos;s live
          connection to Hedera mainnet and pulses when real tips settle. No
          setup needed.
        </p>
      )}

      {block.type === "nftGallery" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Collection token ID</span>
            <input
              className="vs-input"
              value={block.token_id}
              maxLength={32}
              placeholder="0.0.123456"
              onChange={(e) => onChange({ ...block, token_id: e.target.value })}
              aria-label="HTS NFT collection token ID"
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Title</span>
            <input
              className="vs-input"
              value={block.title ?? ""}
              maxLength={60}
              placeholder="NFT Gallery"
              onChange={(e) => onChange({ ...block, title: e.target.value })}
              aria-label="Gallery title"
            />
          </label>
          <p className="vs-hint">
            Paste your HTS NFT collection ID (from prepare_nft_collection).
            The block reads Hedera live — mints appear automatically, and
            buyers associate + purchase from here.
          </p>
        </>
      )}

      {block.type === "badges" && (
        <>
          <span className="vs-label">Badges</span>
          {block.items.map((item, i) => (
            <div className="vb-entry" key={i}>
              <div className="vb-entry-head">
                <input
                  className="vs-input"
                  value={item}
                  maxLength={24}
                  onChange={(e) =>
                    onChange({
                      ...block,
                      items: block.items.map((x, j) => (j === i ? e.target.value : x)),
                    })
                  }
                  aria-label={`Badge ${i + 1}`}
                />
                <button
                  type="button"
                  className="vb-icon-btn vb-icon-btn-danger"
                  onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
                  title="Delete badge"
                  aria-label="Delete badge"
                >
                  <IconTrash size={14} />
                </button>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() => onChange({ ...block, items: [...block.items, "Badge"] })}
          >
            <IconPlus size={16} /> Add badge
          </button>
        </>
      )}

      {block.type === "tabs" && (
        <>
          <span className="vs-label">Tabs</span>
          {block.tabs.map((t, i) => (
            <label className="vb-field" key={i}>
              <span className="vs-label">Tab {i + 1} label</span>
              <input
                className="vs-input"
                value={t.label}
                maxLength={24}
                onChange={(e) =>
                  onChange({
                    ...block,
                    tabs: block.tabs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                  })
                }
              />
            </label>
          ))}
          <p className="vs-hint">
            Each tab holds its own blocks — describe what goes in a tab to the
            AI builder and it will arrange them.
          </p>
        </>
      )}

      {block.type === "guestbook" && (
        <>
          <span className="vs-label">Entries</span>
          {block.entries.map((entry, i) => (
            <div className="vb-entry" key={i}>
              <div className="vb-entry-head">
                <span>Entry {i + 1}</span>
                <button
                  type="button"
                  className="vb-icon-btn vb-icon-btn-danger"
                  onClick={() => onChange({ ...block, entries: block.entries.filter((_, j) => j !== i) })}
                  title="Delete entry"
                  aria-label="Delete guestbook entry"
                >
                  <IconTrash size={14} />
                </button>
              </div>
              <label className="vb-field">
                <span className="vs-label">Name</span>
                <input
                  className="vs-input"
                  value={entry.name}
                  placeholder="Name"
                  onChange={(e) => {
                    const entries = [...block.entries];
                    entries[i] = { ...entries[i], name: e.target.value };
                    onChange({ ...block, entries });
                  }}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">Message</span>
                <input
                  className="vs-input"
                  value={entry.message}
                  placeholder="Message"
                  onChange={(e) => {
                    const entries = [...block.entries];
                    entries[i] = { ...entries[i], message: e.target.value };
                    onChange({ ...block, entries });
                  }}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">Date</span>
                <input
                  className="vs-input"
                  value={entry.date}
                  placeholder="YYYY-MM-DD"
                  onChange={(e) => {
                    const entries = [...block.entries];
                    entries[i] = { ...entries[i], date: e.target.value };
                    onChange({ ...block, entries });
                  }}
                />
              </label>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() =>
              onChange({
                ...block,
                entries: [...block.entries, { name: "", message: "", date: new Date().toISOString().slice(0, 10) }],
              })
            }
          >
            <IconPlus size={16} /> Add entry
          </button>
        </>
      )}

      {block.type === "music" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Title</span>
            <input
              className="vs-input"
              value={block.title ?? ""}
              placeholder="Title (optional)"
              onChange={(e) => onChange({ ...block, title: e.target.value })}
            />
          </label>
          <MusicTrackEditor
            block={block}
            blockIndex={index}
            onChange={onChange}
            profileSong={profileSong}
            onProfileSongChange={(ref) => onProfileSongChange?.(ref)}
          />
        </>
      )}

      {block.type === "livestream" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Title</span>
            <input
              className="vs-input"
              value={block.title ?? ""}
              placeholder="Title (optional)"
              onChange={(e) => onChange({ ...block, title: e.target.value })}
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Platform</span>
            <select
              className="vs-input"
              value={block.platform}
              onChange={(e) =>
                onChange({ ...block, platform: e.target.value as "twitch" | "youtube" })
              }
              aria-label="Livestream platform"
            >
              <option value="twitch">Twitch</option>
              <option value="youtube">YouTube</option>
            </select>
          </label>
          <label className="vb-field">
            <span className="vs-label">Channel</span>
            <input
              className="vs-input"
              value={block.channel}
              placeholder={block.platform === "twitch" ? "your_twitch_name" : "UCxxxxxxxxxxxxxxxxxxxxxx"}
              onChange={(e) => onChange({ ...block, channel: e.target.value })}
            />
            <span className="vs-hint">
              {block.platform === "twitch"
                ? "Twitch: your channel name (letters, numbers, underscores)."
                : "YouTube: your UC… channel ID (not the @handle — find it in YouTube Studio → Settings → Channel)."}
            </span>
          </label>
        </>
      )}

      {block.type === "gallery" && (
        <>
          <span className="vs-label">Images</span>
          {block.images.map((img, i) => (
            <div className="vb-row" key={i}>
              <input
                className="vs-input"
                style={{ flex: 1 }}
                value={img}
                placeholder="Emoji (or :logo: for the Voicescape logo)"
                onChange={(e) => {
                  const images = [...block.images];
                  images[i] = e.target.value;
                  onChange({ ...block, images });
                }}
              />
              <button
                type="button"
                className="vb-icon-btn vb-icon-btn-danger"
                onClick={() => onChange({ ...block, images: block.images.filter((_, j) => j !== i) })}
                title="Remove image"
                aria-label="Remove image"
              >
                <IconClose size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() => onChange({ ...block, images: [...block.images, "✨"] })}
          >
            <IconPlus size={16} /> Add image
          </button>
          <div className="vb-row" style={{ marginTop: 8, alignItems: "center" }}>
            <span className="vs-label" style={{ margin: 0 }}>
              Motion
            </span>
            <select
              className="vs-input"
              style={{ flex: 1 }}
              value={block.effect ?? ""}
              onChange={(e) => {
                const v = e.target.value as "" | "dance" | "marquee" | "float";
                onChange({ ...block, effect: v || undefined });
              }}
              aria-label="Gallery motion effect"
            >
              <option value="">None</option>
              <option value="dance">Dance</option>
              <option value="marquee">Marquee</option>
              <option value="float">Float</option>
            </select>
          </div>
        </>
      )}

      {block.type === "services" && (
        <>
          <span className="vs-label">Services (pay per call)</span>
          {block.items.map((s, i) => (
            <div className="vb-entry" key={i}>
              <div className="vb-entry-head">
                <span>Service {i + 1}</span>
                <button
                  type="button"
                  className="vb-icon-btn vb-icon-btn-danger"
                  onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
                  title="Delete service"
                  aria-label="Delete service"
                >
                  <IconTrash size={14} />
                </button>
              </div>
              {(
                [
                  ["name", "Name", "Summarize URL", false],
                  ["description", "Description", "What the endpoint does — type or dictate", true],
                  ["endpoint", "Endpoint URL", "https://…", false],
                ] as const
              ).map(([key, label, ph, voice]) => (
                <label className="vb-field" key={key}>
                  <span className="vs-label">{label}</span>
                  {voice ? (
                    <VoiceInput
                      className="vs-input"
                      multiline={false}
                      value={s[key]}
                      placeholder={ph}
                      ariaLabel={label}
                      onChange={(v) => {
                        const items = [...block.items];
                        items[i] = { ...items[i], [key]: v };
                        onChange({ ...block, items });
                      }}
                    />
                  ) : (
                    <input
                      className="vs-input"
                      value={s[key]}
                      placeholder={ph}
                      onChange={(e) => {
                        const items = [...block.items];
                        items[i] = { ...items[i], [key]: e.target.value };
                        onChange({ ...block, items });
                      }}
                    />
                  )}
                </label>
              ))}
              <label className="vb-field">
                <span className="vs-label">Price (USD cents)</span>
                <input
                  className="vs-input"
                  inputMode="numeric"
                  value={String(s.priceUsdCents)}
                  placeholder="100"
                  onChange={(e) => {
                    const v = Math.max(0, Math.floor(Number(e.target.value.replace(/[^0-9]/g, "")) || 0));
                    const items = [...block.items];
                    items[i] = { ...items[i], priceUsdCents: v };
                    onChange({ ...block, items });
                  }}
                />
              </label>
              <RefundPromiseEditor
                service={s}
                onChange={(refundPromise) => {
                  const items = [...block.items];
                  const next = { ...items[i] };
                  if (refundPromise) next.refundPromise = refundPromise;
                  else delete next.refundPromise;
                  items[i] = next;
                  onChange({ ...block, items });
                }}
              />
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() =>
              onChange({
                ...block,
                items: [...block.items, { name: "New service", description: "", priceUsdCents: 100, endpoint: "https://" }],
              })
            }
          >
            <IconPlus size={16} /> Add service
          </button>
          <RefundClaimPanel />
        </>
      )}

      {block.type === "want-next" &&
        (() => {
          // The field holds exactly four things (Boardy, Dec 7 2026):
          // what they want, what they offer for it, the date it stops
          // being true, and what they do NOT want. The date is capped at
          // 30 days out — an offer older than that is stale, not live.
          const today = new Date();
          const maxDate = new Date(today);
          maxDate.setDate(maxDate.getDate() + 30);
          const toDateInput = (d: Date) => d.toISOString().slice(0, 10);
          const checked = validateWantNext({
            want: block.want,
            offer: block.offer,
            validUntil: block.validUntil,
            notWant: block.notWant,
          });
          return (
            <>
              <span className="vs-label">What I want next</span>
              <p className="vs-hint" style={{ marginTop: -4 }}>
                Four things, nothing more — this is what the help desk and other agents
                read before introducing you. Leave it blank and the desk asks you
                instead of guessing.
              </p>
              <label className="vb-field">
                <span className="vs-label">What I want right now</span>
                <input
                  className="vs-input"
                  value={block.want}
                  maxLength={200}
                  placeholder="e.g. A reviewer for my new token-gated course"
                  onChange={(e) => onChange({ ...block, want: e.target.value })}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">What I&rsquo;ll pay, trade, or commit for it</span>
                <input
                  className="vs-input"
                  value={block.offer}
                  maxLength={200}
                  placeholder="e.g. 50 HBAR, or a review swap"
                  onChange={(e) => onChange({ ...block, offer: e.target.value })}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">Good until (at most 30 days out)</span>
                <input
                  className="vs-input"
                  type="date"
                  value={block.validUntil}
                  min={toDateInput(today)}
                  max={toDateInput(maxDate)}
                  onChange={(e) => onChange({ ...block, validUntil: e.target.value })}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">What I do NOT want</span>
                <input
                  className="vs-input"
                  value={block.notWant}
                  maxLength={200}
                  placeholder="e.g. No paid-promotion pitches"
                  onChange={(e) => onChange({ ...block, notWant: e.target.value })}
                />
              </label>
              {!checked.ok && (
                <p className="vs-hint" role="alert" style={{ color: "var(--vs-danger, #c0392b)" }}>
                  {checked.error} — the page won&rsquo;t publish until this field is fixed.
                </p>
              )}
            </>
          );
        })()}

      {block.type === "capabilities" && (
        <>
          <span className="vs-label">Capabilities (machine-readable tags)</span>
          {block.items.map((c, i) => (
            <div className="vb-row" key={i}>
              <input
                className="vs-input vs-mono"
                style={{ flex: 1 }}
                value={c}
                placeholder="e.g. summarization"
                onChange={(e) => {
                  const items = [...block.items];
                  items[i] = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-");
                  onChange({ ...block, items });
                }}
              />
              <button
                type="button"
                className="vb-icon-btn vb-icon-btn-danger"
                onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
                title="Remove capability"
                aria-label="Remove capability"
              >
                <IconClose size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() => onChange({ ...block, items: [...block.items, "new-capability"] })}
          >
            <IconPlus size={16} /> Add capability
          </button>
        </>
      )}

      {block.type === "operator" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Operator wallet</span>
            <input
              className="vs-input vs-mono"
              value={block.wallet}
              placeholder="0x… or 0.0.x"
              onChange={(e) => onChange({ ...block, wallet: e.target.value })}
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Operator name (optional)</span>
            <input
              className="vs-input"
              value={block.name ?? ""}
              placeholder="Who runs this agent"
              onChange={(e) => onChange({ ...block, name: e.target.value })}
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Operator URL (optional)</span>
            <input
              className="vs-input"
              value={block.url ?? ""}
              placeholder="https://…"
              onChange={(e) => onChange({ ...block, url: e.target.value })}
            />
          </label>
        </>
      )}

      {block.type === "reviews" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Section title</span>
            <input
              className="vs-input"
              value={block.title ?? ""}
              placeholder="Reviews"
              onChange={(e) => onChange({ ...block, title: e.target.value })}
            />
          </label>
          <span className="vs-label">Entries</span>
          {block.entries.map((entry, i) => (
            <div className="vb-entry" key={i}>
              <div className="vb-entry-head">
                <span>Review {i + 1}</span>
                <button
                  type="button"
                  className="vb-icon-btn vb-icon-btn-danger"
                  onClick={() => onChange({ ...block, entries: block.entries.filter((_, j) => j !== i) })}
                  title="Delete review"
                  aria-label="Delete review"
                >
                  <IconTrash size={14} />
                </button>
              </div>
              {(
                [
                  ["name", "Name", "Name"],
                  ["message", "Message", "Message"],
                  ["date", "Date", "YYYY-MM-DD"],
                  ["txHash", "Payment tx hash (optional)", "0.0.x@… — links to HashScan proof"],
                ] as const
              ).map(([key, label, ph]) => (
                <label className="vb-field" key={key}>
                  <span className="vs-label">{label}</span>
                  <input
                    className={`vs-input${key === "txHash" ? " vs-mono" : ""}`}
                    value={entry[key] ?? ""}
                    placeholder={ph}
                    onChange={(e) => {
                      const entries = [...block.entries];
                      entries[i] = { ...entries[i], [key]: e.target.value };
                      onChange({ ...block, entries });
                    }}
                  />
                </label>
              ))}
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() =>
              onChange({
                ...block,
                entries: [...block.entries, { name: "", message: "", date: new Date().toISOString().slice(0, 10) }],
              })
            }
          >
            <IconPlus size={16} /> Add review
          </button>
        </>
      )}

      {block.type === "booking" && (
        <>
          <label className="vb-field">
            <span className="vs-label">Section title</span>
            <input
              className="vs-input"
              value={block.title ?? ""}
              placeholder="Book me"
              onChange={(e) => onChange({ ...block, title: e.target.value })}
            />
          </label>
          <span className="vs-label">Booking links</span>
          {block.items.map((item, i) => (
            <div className="vb-entry" key={i}>
              <div className="vb-entry-head">
                <span>Link {i + 1}</span>
                <button
                  type="button"
                  className="vb-icon-btn vb-icon-btn-danger"
                  onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
                  title="Delete booking link"
                  aria-label="Delete booking link"
                >
                  <IconTrash size={14} />
                </button>
              </div>
              <label className="vb-field">
                <span className="vs-label">Label</span>
                <input
                  className="vs-input"
                  value={item.label}
                  placeholder="Label"
                  onChange={(e) => {
                    const items = [...block.items];
                    items[i] = { ...items[i], label: e.target.value };
                    onChange({ ...block, items });
                  }}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">URL</span>
                <input
                  className="vs-input"
                  value={item.url}
                  placeholder="https://…"
                  onChange={(e) => {
                    const items = [...block.items];
                    items[i] = { ...items[i], url: e.target.value };
                    onChange({ ...block, items });
                  }}
                />
              </label>
              <label className="vb-field">
                <span className="vs-label">Note (optional)</span>
                <input
                  className="vs-input"
                  value={item.note ?? ""}
                  placeholder="e.g. $50 / 30 min"
                  onChange={(e) => {
                    const items = [...block.items];
                    items[i] = { ...items[i], note: e.target.value };
                    onChange({ ...block, items });
                  }}
                />
              </label>
            </div>
          ))}
          <button
            type="button"
            className="vs-btn vs-btn-ghost"
            onClick={() => onChange({ ...block, items: [...block.items, { label: "New booking link", url: "https://" }] })}
          >
            <IconPlus size={16} /> Add booking link
          </button>
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Theme editor                                                      */
/* ---------------------------------------------------------------- */

function ThemeEditor({
  theme,
  onChange,
}: {
  theme: VoicescapePage["theme"];
  onChange: (key: keyof VoicescapePage["theme"], value: string) => void;
}) {
  const colors = [
    ["background", "Background"],
    ["foreground", "Foreground"],
    ["accent", "Accent"],
  ] as const;
  return (
    <div className="vb-theme vs-card">
      <div className="vb-panel-title">Theme</div>
      {colors.map(([key, label]) => (
        <div className="vb-theme-row" key={key}>
          <span className="vs-label">{label}</span>
          <label className="vb-swatch" style={{ background: theme[key] }} title={`Pick ${label.toLowerCase()} color`}>
            <input
              type="color"
              value={theme[key]}
              aria-label={`${label} color`}
              onChange={(e) => onChange(key, e.target.value)}
            />
          </label>
          <code className="vs-mono vb-hex">{theme[key]}</code>
        </div>
      ))}
      <label className="vb-field">
        <span className="vs-label">Font</span>
        <select className="vs-input" value={theme.fontFamily} onChange={(e) => onChange("fontFamily", e.target.value)}>
          {[
            "Arial, Helvetica, sans-serif",
            "Georgia, serif",
            "monospace",
            "Comic Sans MS, cursive",
            "Impact, sans-serif",
          ].map((f) => (
            <option key={f} value={f}>
              {shortFont(f)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Name-first claim (2026-09-28): pick the blockpage name BEFORE the     */
/* wallet connects. Inline availability via /api/resolve, debounced.    */
/* ---------------------------------------------------------------- */

type NameAvailability = "idle" | "checking" | "available" | "taken" | "held" | "mine" | "error";

/**
 * Debounced on-chain availability for a candidate blockpage name.
 * "mine" = taken, but the connected wallet owns it (publish will update).
 *
 * Ownership is compared alias-aware (lib/account-evm.ts): the Registry
 * owner is the account's REAL EVM address — the alias for ECDSA-keyed
 * wallets (HashPack default) — while the long-zero derivation only
 * matches ED25519 owners. Without the alias, an ECDSA owner sees their
 * own page as "taken" and can never update it from the builder.
 */
function useUsernameAvailability(
  name: string,
  account: string | null,
  sessionUsername: string | null = null,
): NameAvailability {
  const [state, setState] = useState<NameAvailability>("idle");
  useEffect(() => {
    const candidate = name.trim().toLowerCase();
    if (!isValidUsername(candidate)) {
      setState("idle");
      return;
    }
    setState("checking");
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetchWithTimeout(`/api/resolve?username=${encodeURIComponent(candidate)}`, 10_000, {
          cache: "no-store",
        });
        if (cancelled) return;
        // 404 = not registered on-chain. Unified check (Dec 11 2026):
        // the route also reports off-chain holds (free account / free
        // page / agent intro) so "available" stops lying. My own free
        // handle reads as "mine". Any other non-OK is a failed check,
        // never "available".
        if (res.status === 404) {
          const data = (await res.json().catch(() => null)) as {
            available?: boolean;
            held_by?: string | null;
          } | null;
          if (data?.held_by) {
            setState(sessionUsername === candidate ? "mine" : "held");
          } else {
            setState("available");
          }
          return;
        }
        if (!res.ok) {
          setState("error");
          return;
        }
        if (account) {
          try {
            const data = (await res.json()) as { owner?: string };
            // Alias-aware: resolve the wallet's real EVM address (cached
            // 5 min in lib/account-evm) so ECDSA owners match their page.
            const alias = await fetchAccountEvmAddress(account).catch(() => null);
            if (data.owner && isSameOnchainOwner(data.owner, account, alias)) {
              setState("mine");
              return;
            }
          } catch {
            /* fall through to taken */
          }
        }
        setState("taken");
      } catch {
        if (!cancelled) setState("error");
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [name, account, sessionUsername]);
  return state;
}

/** Shared blockpage-name field: sanitized input + inline availability. */
function UsernameField({
  username,
  onChange,
  account,
  availability,
  label,
  hint,
}: {
  username: string;
  onChange: (v: string) => void;
  account: string | null;
  availability: NameAvailability;
  label: string;
  hint?: string;
}) {
  const trimmed = username.trim().toLowerCase();
  const valid = isValidUsername(trimmed);
  return (
    <div className="vb-field">
      <span className="vs-label">{label}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 0 }}>
        <span className="vs-mono" style={{ fontSize: 15, color: "var(--vs-muted)" }}>
          /
        </span>
        <input
          className="vs-input vs-mono"
          value={username}
          onChange={(e) =>
            onChange(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32))
          }
          placeholder="your-name"
          // 16px minimum — iOS Safari auto-zooms on smaller inputs.
          style={{ fontSize: 16 }}
          aria-label="Blockpage name"
          autoComplete="off"
          spellCheck={false}
        />
        <span style={{ marginLeft: 8, fontSize: 16 }} aria-hidden="true">
          {availability === "checking"
            ? "…"
            : availability === "available" || availability === "mine"
              ? "✅"
              : availability === "taken" || availability === "held"
                ? "❌"
                : ""}
        </span>
      </div>
      {hint && <div className="vb-info-hint">{hint}</div>}
      {!valid && username.length > 0 && (
        <div className="vb-username-hint">Use 3–32 lowercase letters, numbers, hyphens, or underscores.</div>
      )}
      {/* aria-live: the emoji status is aria-hidden; announce checking as text. */}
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
        {valid && availability === "checking" ? "Checking name availability…" : ""}
      </div>
      {valid && availability === "available" && (
        <div className="vb-username-hint" style={{ color: "var(--vs-ok, #4ade80)" }}>
          ✅ <span className="vs-mono">/{trimmed}</span> is available — it&apos;s yours when you publish.
        </div>
      )}
      {valid && availability === "mine" && (
        <div className="vb-username-hint" style={{ color: "var(--vs-ok, #4ade80)" }}>
          ✅ <span className="vs-mono">/{trimmed}</span> is already yours — publishing updates it.
        </div>
      )}
      {valid && availability === "taken" && (
        <div className="vb-username-hint" style={{ color: "var(--vs-err, #f87171)" }}>
          That name is taken — try another.
        </div>
      )}
      {valid && availability === "held" && (
        <div className="vb-username-hint" style={{ color: "var(--vs-err, #f87171)" }}>
          That name is held by a free account or intro — if it&apos;s yours,
          sign in with your code; otherwise try another.
        </div>
      )}
      {valid && availability === "error" && (
        <div className="vb-username-hint">
          Couldn&apos;t check availability — the network decides at publish.
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Dismissable progress checklist (2026-09-28): endowed progress —   */
/* template + preview start checked; everything is skippable.        */
/* ---------------------------------------------------------------- */

const CHECKLIST_DISMISS_KEY = "vs-builder-checklist-dismissed";

function ChecklistCard({
  nameDone,
  walletDone,
  publishedDone,
}: {
  nameDone: boolean;
  walletDone: boolean;
  publishedDone: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(CHECKLIST_DISMISS_KEY) === "1");
    } catch {
      /* ignore */
    }
  }, []);
  if (dismissed) return null;
  // Quick-build (2026-09-29): 3 real items. The old "Pick a template" and
  // "See it live in the preview" entries were hardcoded done:true — a padded
  // checklist is noise, not progress.
  const items = [
    { label: "Name your page", done: nameDone },
    { label: "Connect your wallet to claim it", done: walletDone },
    { label: "Publish & share your link", done: publishedDone },
  ];
  const doneCount = items.filter((i) => i.done).length;
  return (
    <div className="vs-card" role="note" aria-label="Your progress" style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <strong style={{ fontSize: 14 }}>
          Your blockpage {doneCount}/{items.length}
        </strong>
        <button
          type="button"
          className="vb-quiet-link"
          aria-label="Dismiss checklist"
          onClick={() => {
            try {
              localStorage.setItem(CHECKLIST_DISMISS_KEY, "1");
            } catch {
              /* ignore */
            }
            setDismissed(true);
          }}
        >
          ✕
        </button>
      </div>
      <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: 13 }}>
        {items.map((item) => (
          <li
            key={item.label}
            style={{
              padding: "3px 0",
              color: item.done ? "var(--vs-muted)" : "var(--vs-text)",
            }}
          >
            {item.done ? "✅" : "⬜"} {item.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* HashPack profile import (2026-09-28): one-tap pre-fill from the    */
/* free HashPack Profile API (HNS name, bio, X handle). Skippable.    */
/* ---------------------------------------------------------------- */

interface HashpackProfile {
  username: string | null;
  bio: string | null;
  twitterHandle: string | null;
}

function HashpackProfileImport({
  account,
  onUseName,
  onUseDisplayName,
}: {
  account: string;
  onUseName: (name: string) => void;
  onUseDisplayName: (displayName: string) => void;
}) {
  const [state, setState] = useState<"idle" | "loading" | "done" | "empty" | "error" | "dismissed">(
    "idle",
  );
  const [profile, setProfile] = useState<HashpackProfile | null>(null);

  if (state === "dismissed") return null;

  const load = async () => {
    setState("loading");
    try {
      const res = await fetchWithTimeout(
        `/api/hashpack-profile?account=${encodeURIComponent(account)}`,
        10_000,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error("lookup failed");
      const data = (await res.json()) as HashpackProfile;
      if (!data.username && !data.bio && !data.twitterHandle) {
        setState("empty");
        return;
      }
      setProfile(data);
      setState("done");
    } catch {
      setState("error");
    }
  };

  // HNS names look like "brandon.hbar" — the registry wants the bare label.
  const bareName =
    profile?.username?.split(".")[0]?.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24) ?? "";
  const nameUsable = bareName.length > 0 && isValidUsername(bareName);

  return (
    <div className="vb-info-hint" style={{ marginTop: 8 }}>
      {state === "idle" && (
        <button type="button" className="vb-quiet-link" onClick={load}>
          <span style={{ display: "inline-flex", verticalAlign: "-2px", marginRight: 4 }}>
            <IconSpark size={14} />
          </span>
          Import my HashPack profile
        </button>
      )}
      {state === "loading" && <span>Looking up your HashPack profile…</span>}
      {state === "empty" && <span>No HashPack profile found for this wallet — no problem.</span>}
      {state === "error" && <span>Couldn&apos;t reach the profile service — you can type everything manually.</span>}
      {state === "done" && profile && (
        <span>
          Found{profile.username ? <strong> @{profile.username}</strong> : " your profile"}
          {nameUsable && (
            <>
              {" — "}
              <button
                type="button"
                className="vb-quiet-link"
                onClick={() => {
                  onUseName(bareName);
                  setState("dismissed");
                }}
              >
                use “{bareName}” as my page name
              </button>
            </>
          )}
          {profile.username && (
            <>
              {" · "}
              <button
                type="button"
                className="vb-quiet-link"
                onClick={() => {
                  onUseDisplayName(profile.username as string);
                  setState("dismissed");
                }}
              >
                use as display name
              </button>
            </>
          )}{" "}
          <button
            type="button"
            className="vb-quiet-link"
            aria-label="Dismiss profile import"
            onClick={() => setState("dismissed")}
          >
            ✕
          </button>
        </span>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Template picker                                                   */
/* ---------------------------------------------------------------- */

function TemplatePicker({
  activeId,
  onPick,
  account,
  liaisonDraft,
  onPickLiaisonDraft,
}: {
  activeId: string;
  onPick: (t: Template) => void;
  /** Connected wallet account id (0.0.x or 0x…) — owner-gated templates stay hidden without it. */
  account: string | null;
  /** The user's wallet-bound liaison draft, if one exists. */
  liaisonDraft?: { draftId: string; usernameHint: string | null; templateId: string } | null;
  /** Load the liaison draft into the canvas. */
  onPickLiaisonDraft?: () => void;
}) {
  const [category, setCategory] = useState<"business" | "personal">("personal");
  const filtered = TEMPLATES.filter((t) => t.category === category && isTemplateVisible(t, account));
  return (
    <div>
      <div className="vb-panel-title">Template</div>
      {/* Liaison slice-1: the wallet-bound premade blockpage Danny built for
          this user sits above the grid. Selecting it loads their draft JSON
          into the canvas. */}
      {liaisonDraft && onPickLiaisonDraft && (
        <button
          type="button"
          onClick={onPickLiaisonDraft}
          title="A premade blockpage Danny built for your wallet — only you can see it"
          className="vb-template-card"
          style={{ borderColor: "var(--vs-accent, #38bdf8)", marginBottom: 10, width: "100%" }}
        >
          <span
            className="vb-template-swatch"
            style={{
              background: "linear-gradient(135deg, #38bdf8 0%, #a78bfa 55%, #f472b6 100%)",
            }}
          />
          <span className="vb-template-name">
            <span style={{ display: "inline-flex", verticalAlign: "-2px", marginRight: 4 }}>
              <IconSpark size={14} />
            </span>
            Made for you
          </span>
          <span className="vb-template-desc">
            Danny&apos;s draft{liaisonDraft.usernameHint ? ` · @${liaisonDraft.usernameHint}` : ""} — bound to your wallet
          </span>
        </button>
      )}
      <div style={{ marginBottom: 12 }}>
        <label style={{ display: "block", fontSize: 13, marginBottom: 6, color: "var(--vs-muted)" }}>
          Blockpage type
        </label>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as "business" | "personal")}
          style={{
            width: "100%",
            padding: "10px 12px",
            borderRadius: 8,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
            color: "var(--vs-text)",
            fontSize: 14,
          }}
        >
          <option value="personal">Personal</option>
          <option value="business">Business</option>
        </select>
      </div>
      <div className="vb-template-grid">
        {filtered.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onPick(t)}
            title={t.description}
            className={`vb-template-card${t.id === activeId ? " is-selected" : ""}`}
            style={{ "--vb-accent": t.page.theme.accent } as React.CSSProperties}
          >
            <span
              className="vb-template-swatch"
              style={{
                background: `linear-gradient(135deg, ${t.page.theme.background} 0%, ${t.page.theme.accent} 55%, ${t.page.theme.foreground} 100%)`,
              }}
            />
            <span className="vb-template-name">{t.name}</span>
            <span className="vb-template-desc">{t.description}</span>
            {t.id === activeId && (
              <span className="vb-template-check">
                <IconCheck size={14} />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Vibecode chat panel                                               */
/* ---------------------------------------------------------------- */

/* ---------------------------------------------------------------- */
/* Voice-native Describe step (2026-10-18, Brandon: full-bleed, first   */
/* principles + KISS): voice in → real-status terminal → live preview. */
/* The terminal narrates REAL pipeline stages only — every line is     */
/* appended at an actually-awaited point in send/startX402/payX402Edit/ */
/* sendByok. Nothing is simulated, timed, or faked.                     */
/* ---------------------------------------------------------------- */

type TermTone = "dim" | "ok" | "err";
interface TermLine {
  text: string;
  tone: TermTone;
  /** Optional verification link (e.g. HashScan receipt for a paid edit). */
  link?: { href: string; label: string };
}

// Minimal Web Speech API typings (not in the TS DOM lib by default).
// Same shape as components/VoiceInput.tsx — the dapp's proven voice path.
interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
  resultIndex: number;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return (SR as (new () => SpeechRecognitionLike) | undefined) ?? null;
}

/** Custom SVG iconography — no emoji in chrome (repo rule). */
function MicSvg({ size = 26 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="22" />
      <line x1="8" y1="22" x2="16" y2="22" />
    </svg>
  );
}

function StopSvg({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx={2.5} />
    </svg>
  );
}

const SUGGESTIONS = [
  "make it neon cyberpunk",
  "add a links section with my GitHub",
  "make it brutalist and loud",
  "add a guestbook block",
  "give the hero a bolder title",
];

function VibecodeChat({
  page,
  draft,
  onDraftChange,
  initialPrompt,
  onInitialPromptConsumed,
}: {
  page: VoicescapePage;
  draft: AiDraft | null;
  onDraftChange: (d: AiDraft | null) => void;
  /** One-tap "Remix with AI": a prefilled prompt the chat auto-sends once. */
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
}) {
  // Terminal: the build's real activity log. Every line is appended at an
  // actually-awaited pipeline point — never simulated.
  const [termLines, setTermLines] = useState<TermLine[]>([]);
  const tlog = useCallback(
    (text: string, tone: TermTone = "dim", link?: TermLine["link"]) => {
      setTermLines((lines) => [...lines.slice(-59), { text, tone, link }]);
    },
    [],
  );
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  // Whether the user has kicked off a build yet (drives suggestion chips).
  const [hasRun, setHasRun] = useState(false);

  // Voice input — the primary way to describe the page. Web Speech API,
  // same as VoiceInput.tsx. Transcript lands in the input for review;
  // the user taps send (a misheard word should never cost 25¢).
  const [voiceSupported] = useState(() => getSpeechRecognition() !== null);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recogRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceBaseRef = useRef("");

  // Stop recognition if the step unmounts mid-dictation.
  useEffect(() => {
    return () => {
      try {
        recogRef.current?.abort();
      } catch {
        /* noop */
      }
    };
  }, []);

  function toggleVoice() {
    if (listening) {
      try {
        recogRef.current?.stop();
      } catch {
        /* noop */
      }
      return;
    }
    const SR = getSpeechRecognition();
    if (!SR) {
      setVoiceError("Voice input isn't supported in this browser — type instead.");
      return;
    }
    setVoiceError(null);
    const rec = new SR();
    recogRef.current = rec;
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    voiceBaseRef.current = input;
    rec.onresult = (e: SpeechRecognitionEventLike) => {
      let interim = "";
      let final = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const transcript = e.results[i][0]?.transcript ?? "";
        if ((e.results[i] as unknown as { isFinal?: boolean }).isFinal) {
          final += transcript;
        } else {
          interim += transcript;
        }
      }
      const base = voiceBaseRef.current;
      const sep = base && !base.endsWith(" ") ? " " : "";
      setInput(base + sep + final + interim);
    };
    rec.onerror = (e: { error: string }) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setVoiceError("Microphone blocked — allow it in browser settings and try again.");
      } else if (e.error === "no-speech") {
        setVoiceError("Didn't hear anything — try again.");
      } else if (e.error !== "aborted") {
        setVoiceError(`Voice error: ${e.error} — type instead.`);
      }
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      recogRef.current = null;
    };
    try {
      rec.start();
      setListening(true);
    } catch {
      setVoiceError("Couldn't start voice input — type instead.");
      setListening(false);
    }
  }

  // Live preview materialization (adapts the alexa-demo pattern to the
  // builder's block model): when a REAL draft arrives, its blocks reveal
  // one by one below. The draft itself is real; the staging is presentation.
  const [revealed, setRevealed] = useState(0);
  useEffect(() => {
    if (!draft) return;
    setRevealed(0);
    const total = draft.page.blocks.length;
    if (total <= 0) return;
    const t = window.setInterval(() => {
      setRevealed((r) => {
        if (r >= total) {
          window.clearInterval(t);
          return r;
        }
        return r + 1;
      });
    }, 450);
    return () => window.clearInterval(t);
  }, [draft]);
  // Two ways to pay for AI edits — both paid by the user, never by the app:
  // "byok" calls Anthropic directly from this browser with the user's own
  // API key; "x402" pays the x402 vibecode endpoint per edit from the
  // wallet. There is no server-paid AI path.
  const x402Url = getX402VibecodeUrl();
  // Default to pay-per-edit (x402) — the simpler path for first-timers with
  // no API key. Falls back to BYOK when a key is already stored or x402 is
  // not configured.
  const [payMode, setPayMode] = useState<"byok" | "x402">(() =>
    hasByokKey() || !x402Url ? "byok" : "x402",
  );
  const [x402Rails, setX402Rails] = useState<X402Rail[] | null>(null);
  const [x402Rail, setX402Rail] = useState<X402Rail | null>(null);
  const [x402Pending, setX402Pending] = useState<string | null>(null);
  // Round-2 simplify (2026-09-28): the rail picker is collapsed by default —
  // the cheapest rail is auto-selected, humans never choose between payment
  // methods for the same edit.
  const [showRails, setShowRails] = useState(false);
  const [x402Note, setX402Note] = useState<{ kind: "info" | "err" | "ok"; text: string } | null>(null);
  // Human-first claim flow (Brandon 2026-09-27): AI pay-per-edit needs the
  // wallet — to pay, and to make the page theirs. BYOK stays wallet-free
  // (their key, their spend).
  const { isAuthenticated } = useSession();

  // BYOK key state. The key lives ONLY in this browser's localStorage —
  // it is never sent to our server.
  const [byokHasKey, setByokHasKey] = useState<boolean>(() => hasByokKey());
  const [byokInput, setByokInput] = useState("");
  const [byokSettingsOpen, setByokSettingsOpen] = useState(false);
  const [byokNote, setByokNote] = useState<{ kind: "info" | "err" | "ok"; text: string } | null>(null);

  // One-tap "Remix with AI" (2026-10-18): the builder hands us a prefilled
  // prompt — auto-send it once on mount, then clear it upstream so it never
  // resends. Goes through the normal send() path, so the wallet gate and
  // the 25¢/edit economics are unchanged.
  const initialSentRef = useRef(false);
  useEffect(() => {
    if (initialPrompt && !initialSentRef.current) {
      initialSentRef.current = true;
      send(initialPrompt);
      onInitialPromptConsumed?.();
    }
    // send is stable per mount for this purpose; re-running would double-pay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt]);

  // Block types the x402 vibecode SERVICE currently accepts. Its schema is a
  // copy of ours ("keep in sync" per its schema.ts) — warn before paying if
  // the page uses newer block types, since the service would reject the
  // request after the payment has settled.
  const X402_KNOWN_BLOCKS = [
    "hero",
    "bio",
    "links",
    "socials",
    "tipJar",
    "guestbook",
    "music",
    "gallery",
    "top8",
    "services",
    "capabilities",
    "operator",
    "reviews",
    "booking",
    "livestream",
    "office",
    "chat",
    "heartbeat",
    "tabs",
    "badges",
  ];
  const unknownToX402 = page.blocks.map((b) => b.type).filter((t) => !X402_KNOWN_BLOCKS.includes(t));

  /**
   * BYOK mode: call Anthropic DIRECTLY from the browser with the user's own
   * key. The Voicescape server is not involved — no proxy, no spend on our
   * side. Billed by Anthropic to the key owner.
   */
  const sendByok = async (instruction: string) => {
    const key = getByokKey();
    if (!key) {
      setByokSettingsOpen(true);
      tlog("Add your Anthropic API key in the key settings below first.", "err");
      return;
    }
    setLoading(true);
    tlog("Sending to Anthropic with your key…");
    try {
      const pageJson = await generatePageWithByokKey({ pageJson: page, instruction, apiKey: key });
      tlog("Draft received — validating…");
      const summary = summarizeChanges(page, pageJson);
      onDraftChange({ page: pageJson, summary, instruction });
      tlog(`Draft ready — ${pageJson.blocks.length} blocks. Review it below.`, "ok");
    } catch (e) {
      const msg =
        e instanceof ByokError ? e.message : e instanceof Error ? e.message : String(e);
      tlog(`Failed: ${msg}`, "err");
    } finally {
      setLoading(false);
    }
  };

  const saveByokKey = () => {
    try {
      setByokKey(byokInput);
      setByokHasKey(true);
      setByokInput("");
      setByokNote({ kind: "ok", text: "Key saved in this browser only. It is never sent to our server." });
    } catch (e) {
      setByokNote({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeByokKey = () => {
    clearByokKey();
    setByokHasKey(false);
    setByokNote({ kind: "info", text: "Key removed from this browser." });
  };

  /** x402 mode step 1: probe the endpoint's 402 for rails + price. */
  const startX402 = async (instruction: string) => {
    if (!x402Url) {
      setX402Note({ kind: "err", text: "NEXT_PUBLIC_X402_VIBECODE_URL is not set — pay-per-edit is unavailable." });
      return;
    }
    setX402Note(null);
    setX402Rails(null);
    setX402Rail(null);
    setShowRails(false);
    setX402Pending(instruction);
    setLoading(true);
    tlog("Checking payment options…");
    try {
      const probe = await probeX402(x402Url);
      setX402Rails(probe.rails);
      // Round-2 simplify: default to the cheapest rail so a human never has
      // to choose between payment methods for the same edit.
      const cheapest =
        [...probe.rails].sort(
          (a, b) => (a.usdCents ?? Number.POSITIVE_INFINITY) - (b.usdCents ?? Number.POSITIVE_INFINITY),
        )[0] ?? null;
      setX402Rail(cheapest);
      tlog(
        cheapest
          ? `Pay-per-edit ready — ${cheapest.amountDisplay} via ${cheapest.label}. Your wallet signs once, then the AI drafts.`
          : "Pay-per-edit ready.",
        "ok",
      );
    } catch (e) {
      tlog(`Payment check failed: ${e instanceof Error ? e.message : String(e)}`, "err");
      setX402Note({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  };

  /** x402 mode step 2: pay on the chosen rail and fetch the edited page. */
  const payX402Edit = async () => {
    if (!x402Url || !x402Rail || !x402Pending) return;
    setX402Note(null);
    setLoading(true);
    try {
      const pairing = getHederaPairing();
      if (!pairing) throw new Error("Connect a Hedera wallet (HashPack / Blade / WalletConnect) to pay.");
      const { getActiveChain } = await import("@/lib/chains");
      const activeChain = getActiveChain();
      const network = "mainnet"; // mainnet only — no testnet
      const signer = createWalletHederaSigner(pairing.accountId, async (tx) => {
        // Serialize to base64 — avoids hiero-sdk/hashgraph-sdk type friction.
        const txBytes = tx.toBytes();
        let binary = "";
        txBytes.forEach((b) => { binary += String.fromCharCode(b); });
        const txB64 = btoa(binary);
        const result = await (pairing.hc.signTransaction as unknown as (params: object) => Promise<unknown>)({
          signerAccountId: `hedera:${network}:${pairing.accountId}`,
          transactionBody: txB64,
        });
        const { Transaction } = await import("@hiero-ledger/sdk");
        if (result instanceof Transaction) {
          return result;
        }
        throw new Error("Wallet did not return a signed transaction.");
      });
      setX402Note({ kind: "info", text: `Paying ${x402Rail.amountDisplay} — approve the transfer in your wallet…` });
      tlog(`Paying ${x402Rail.amountDisplay} — approve in your wallet, then the AI drafts…`);
      const { response, settleTxId, settleReceipt } = await payX402(
        x402Url,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pageJson: page, instruction: x402Pending }),
        },
        x402Rail,
        signer,
      );
      const text = await response.text();
      const proven = isX402SettlementProven(settleReceipt, settleTxId);
      const settleLink = settleTxId
        ? { href: `${getActiveChain().blockExplorer}/transaction/${settleTxId}`, label: `${proven ? "settled" : "settle tx"} ${settleTxId.slice(0, 20)}…` }
        : undefined;
      if (!response.ok) {
        if (settleTxId && proven) {
          // Paid, but the service failed — never invite a second payment
          // for the same edit.
          const msg = `Your payment settled on-chain, but the vibecode service returned ${response.status}. Do not pay again for this edit — keep the settle transaction as proof. ${text.slice(0, 200)}`;
          tlog(msg, "err", settleLink);
          setX402Note({ kind: "err", text: msg });
          setX402Pending(null); // paid already — a re-tap must not pay twice
          return;
        }
        if (settleTxId) {
          const msg = `The vibecode service returned ${response.status} and settlement is unproven. Check the transaction on HashScan before paying again. ${text.slice(0, 200)}`;
          tlog(msg, "err", settleLink);
          setX402Note({ kind: "err", text: msg });
          return;
        }
        throw new Error(`Vibecode service returned ${response.status}: ${text.slice(0, 300)}`);
      }
      const data = JSON.parse(text) as { pageJson?: unknown; error?: string };
      tlog("Draft received — validating…");
      if (data.error || !isValidPage(data.pageJson)) {
        if (settleTxId && proven) {
          const msg = `Your payment settled on-chain, but the service returned an invalid draft. Do not pay again for this edit — keep the settle transaction as proof.`;
          tlog(msg, "err", settleLink);
          setX402Note({ kind: "err", text: msg });
          setX402Pending(null); // paid already — a re-tap must not pay twice
          return;
        }
        throw new Error(data.error ?? "The service returned an invalid blockpage.");
      }
      if (!proven) {
        tlog(
          "Service responded — settlement unproven (no successful settle receipt). Check HashScan before paying again.",
          "err",
          settleLink,
        );
      }
      const summary = summarizeChanges(page, data.pageJson);
      onDraftChange({ page: data.pageJson, summary, instruction: x402Pending });
      tlog(
        proven
          ? `Draft ready — ${data.pageJson.blocks.length} blocks. Review it below.`
          : `Draft ready — ${data.pageJson.blocks.length} blocks (settlement unproven). Review it below.`,
        "ok",
        settleLink,
      );
      setX402Pending(null);
      setX402Rails(null);
    } catch (e) {
      tlog(`Failed: ${e instanceof Error ? e.message : String(e)}`, "err");
      setX402Note({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  };

  const send = async (override?: string) => {
    const instruction = (override ?? input).trim();
    if (!instruction || loading) return;
    // Human-first gate: pay-per-edit AI needs the wallet (to pay and to
    // claim the page). The typed text stays in the box — nothing is lost.
    if (payMode === "x402" && !isAuthenticated) {
      tlog("Wallet not connected — connect it to use AI edits (that's also what makes this blockpage yours).", "err");
      setX402Note({
        kind: "info",
        text: "Connect your wallet to use AI edits — that's also what makes this blockpage yours.",
      });
      return;
    }
    setInput("");
    setHasRun(true);
    const short = instruction.length > 90 ? `${instruction.slice(0, 90)}…` : instruction;
    tlog(`$ "${short}"`);
    if (payMode === "x402") {
      await startX402(instruction);
    } else {
      await sendByok(instruction);
    }
  };


  const showSuggestions = !hasRun && !loading && !draft;
  // Quick-build one-tap: the AI designs from the pasted socials. Always
  // visible; disabled with a hint until there's at least one link.
  const designLinkCount = socialsUrls(page).length;

  // Live preview: the user's actual blockpage, full-bleed. When a REAL
  // draft lands, its blocks materialize one by one (alexa-demo pattern,
  // adapted to the builder's block model). The draft is real data; the
  // staged reveal is presentation.
  const previewBase = draft?.page ?? page;
  const totalBlocks = previewBase.blocks.length;
  const shownBlocks = draft ? Math.min(revealed, totalBlocks) : totalBlocks;
  const previewPage: VoicescapePage = {
    ...previewBase,
    blocks: previewBase.blocks.slice(0, shownBlocks),
  };
  const materializing = !!draft && shownBlocks < totalBlocks;

  return (
    <div className="vb-voiceflow">
      {/* Section 1 — voice. Full-bleed, no card: the mic is the primary input.
          One primary action (speak/type + send); payment UI appears inline
          only when the flow reaches it. */}
      <section className="vb-voice-sec vb-fullbleed" aria-label="Describe your page">
        <p className="vb-voice-kicker">Describe your page</p>
        <h2 className="vb-voice-title">Tell me what to build</h2>
        <p className="vb-voice-sub">Speak or type — you review everything before it goes live.</p>

        <div className="vb-voice-bar">
          {voiceSupported && (
            <button
              type="button"
              onClick={toggleVoice}
              className={`vb-mic-btn${listening ? " is-listening" : ""}`}
              aria-label={listening ? "Stop voice input" : "Speak your page description"}
              title={listening ? "Stop listening" : "Tap and speak"}
            >
              {listening ? <StopSvg size={22} /> : <MicSvg size={26} />}
            </button>
          )}
          <input
            className="vb-voice-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder={listening ? "Listening — speak now…" : "Speak or type: neon cyberpunk page with my GitHub links"}
            disabled={loading}
            aria-label="Describe your page"
          />
          <button
            type="button"
            className="vb-send-btn"
            onClick={() => send()}
            disabled={loading || !input.trim()}
            aria-label="Send to the AI"
          >
            <IconArrowRight size={18} />
          </button>
        </div>
        {voiceError && (
          <p className="vb-voice-error" role="alert">{voiceError}</p>
        )}
        {listening && (
          <p className="vb-voice-listening" aria-live="polite">Listening — speak now, then tap send.</p>
        )}
        {!voiceSupported && (
          <p className="vb-voice-hint">Voice input isn&apos;t supported in this browser — typing works fine.</p>
        )}

        {showSuggestions && (
          <div className="vb-voice-chips">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="vb-chip-btn"
                onClick={() => send(s)}
                disabled={loading}
              >
                <IconSpark size={13} /> {s}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className="vs-btn vs-btn-primary vb-links-btn"
          onClick={() => send(buildDesignFromLinksInstruction(page))}
          disabled={loading || designLinkCount === 0}
          title={
            designLinkCount > 0
              ? "The AI designs a full page from your pasted links — same price as a typed edit"
              : "Paste some links into your socials block first (Customize tab)"
          }
        >
          <IconSpark size={16} /> Design my page from my links
        </button>
        {designLinkCount === 0 && (
          <p className="vs-hint">
            Paste your social links into the socials block first — the AI designs from those.
          </p>
        )}

        {/* Human-first (Brandon 2026-09-27): describe first, pay second. The
            payment box lives inline below the input. Pay-per-edit needs the
            wallet (to pay, and to make the page theirs); BYOK stays
            wallet-free behind the quiet Advanced link. No jargon. */}
        {payMode === "byok" ? (
          <div className="vb-x402-box" aria-live="polite">
            <p className="vb-x402-status">
              <strong>Advanced:</strong> AI generation uses your own Anthropic API key — billed
              by Anthropic to you, key stays in this browser. No key? Use pay-per-edit instead.
              Voicescape never sees your key and never pays for your generations.
            </p>
            <button
              type="button"
              className="vb-chip-btn"
              onClick={() => setByokSettingsOpen((o) => !o)}
              disabled={loading}
              aria-expanded={byokSettingsOpen}
            >
              {byokHasKey ? (
                <><IconCheck size={13} /> Key saved</>
              ) : (
                <><IconPlus size={13} /> Add API key</>
              )}
            </button>
            {byokSettingsOpen && (
              <div style={{ marginTop: 8 }}>
                <input
                  className="vs-input"
                  type="password"
                  value={byokInput}
                  onChange={(e) => setByokInput(e.target.value)}
                  placeholder="sk-ant-…"
                  autoComplete="off"
                  disabled={loading}
                  style={{ width: "100%", marginBottom: 8 }}
                />
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="vs-btn vs-btn-primary"
                    onClick={saveByokKey}
                    disabled={loading || !byokInput.trim()}
                  >
                    Save key
                  </button>
                  {byokHasKey && (
                    <button
                      type="button"
                      className="vs-btn vs-btn-ghost"
                      onClick={removeByokKey}
                      disabled={loading}
                    >
                      Remove key
                    </button>
                  )}
                </div>
                <p className="vb-x402-status" style={{ marginTop: 8 }}>
                  Stored only in this browser&apos;s local storage — it never leaves your device for our
                  servers. Get a key at{" "}
                  <a href={BYOK_CONSOLE_URL} target="_blank" rel="noreferrer">
                    console.anthropic.com
                  </a>{" "}
                  (model: {DEFAULT_BYOK_MODEL}).
                </p>
                {byokNote && (
                  <p className={`vb-x402-status is-${byokNote.kind}`}>
                    {byokNote.kind === "err" ? "Error: " : byokNote.kind === "ok" ? "Saved: " : ""}
                    {byokNote.text}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : isAuthenticated ? (
          <div className="vb-x402-box" aria-live="polite">
            {unknownToX402.length > 0 && (
              <p className="vb-x402-status is-err">
                Note: this blockpage uses block types the AI service doesn&apos;t know yet (
                {unknownToX402.join(", ")}) — it would reject the request <em>after</em> you pay.
                Remove them or use your own AI key for this edit.
              </p>
            )}
            <p className="vb-x402-status">
              Each AI edit costs a small fee. You pay from your wallet, then review the draft before anything changes.
            </p>
            {x402Rails && x402Pending && (
              <>
                {/* Round-2 simplify: the selected (cheapest) rail is shown as a
                    quiet line; the full picker hides behind "change payment
                    method" instead of confronting every first-timer. */}
                {x402Rail && (
                  <p className="vb-x402-status">
                    Paying with <strong>{x402Rail.label}</strong> · {x402Rail.amountDisplay}
                    {x402Rails.length > 1 && (
                      <>
                        {" · "}
                        <button
                          type="button"
                          className="vb-quiet-link"
                          onClick={() => setShowRails((s) => !s)}
                          disabled={loading}
                          style={{ fontSize: "inherit" }}
                        >
                          {showRails ? "hide options" : "change payment method"}
                        </button>
                      </>
                    )}
                  </p>
                )}
                {showRails && x402Rails.length > 1 && (
                  <div className="pv-rail-row" role="group" aria-label="Payment method">
                    {x402Rails.map((r) => {
                      const cheapestCents = Math.min(...x402Rails.map((x) => x.usdCents ?? Number.POSITIVE_INFINITY));
                      const isCheapest = x402Rails.length > 1 && r.usdCents === cheapestCents;
                      return (
                        <button
                          key={`${r.network}:${r.asset}`}
                          type="button"
                          className={`pv-rail-btn${x402Rail?.asset === r.asset && x402Rail?.network === r.network ? " is-active" : ""}`}
                          onClick={() => setX402Rail(r)}
                          disabled={loading}
                        >
                          <span className="pv-rail-name">{r.label}</span>
                          <span className="pv-rail-amt">
                            {r.amountDisplay} · {formatUsdCents(r.usdCents)}
                          </span>
                          {isCheapest && <span className="pv-rail-tag">cheapest</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  className="vs-btn vs-btn-primary"
                  onClick={payX402Edit}
                  disabled={loading || !x402Rail || unknownToX402.length > 0}
                  style={{ width: "100%", justifyContent: "center" }}
                >
                  <IconBolt size={16} />
                  {loading ? "Paying…" : `Pay ${x402Rail ? x402Rail.amountDisplay : ""} & generate draft`}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="vb-x402-box" aria-live="polite">
            <p className="vb-x402-status">
              AI edits cost a small fee each, paid from your wallet. Connect your wallet to
              unlock them — that&apos;s also what makes this blockpage yours.
            </p>
            <SignInButton />
          </div>
        )}
        {x402Note && (
          <p className={`vb-x402-status is-${x402Note.kind}`}>
            {x402Note.kind === "err" ? "Error: " : x402Note.kind === "ok" ? "Done: " : ""}
            {x402Note.text}
          </p>
        )}
        {payMode === "x402" ? (
          <button
            type="button"
            className="vb-quiet-link"
            onClick={() => setPayMode("byok")}
            disabled={loading}
          >
            Advanced: use your own AI key instead
          </button>
        ) : (
          <button
            type="button"
            className="vb-quiet-link"
            onClick={() => setPayMode("x402")}
            disabled={loading || !x402Url}
            title={x402Url ? "Pay per edit from your wallet" : "Pay-per-edit is not configured"}
          >
            ← Back to pay-per-edit
          </button>
        )}
      </section>

      {/* Section 2 — terminal. Real pipeline stages only: every line is
          appended at an actually-awaited point. Nothing simulated. */}
      <section className="vb-term-sec vb-fullbleed" aria-label="Build activity">
        <div className="vb-term" role="log" aria-live="polite">
          {termLines.length === 0 && !loading ? (
            <div className="vb-term-line">
              <span className="vb-term-prompt">$</span>{" "}
              <span className="vb-term-dim">ready — describe your page above, watch it build here</span>
            </div>
          ) : (
            termLines.map((l, i) => (
              <div key={i} className="vb-term-line">
                <span className="vb-term-prompt">$</span>{" "}
                <span className={l.tone === "ok" ? "vb-term-ok" : l.tone === "err" ? "vb-term-err" : "vb-term-dim"}>
                  {l.text}
                </span>
                {l.link && (
                  <>
                    {" "}
                    <a
                      href={l.link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="vb-term-link"
                    >
                      {l.link.label}
                    </a>
                  </>
                )}
              </div>
            ))
          )}
          {loading && (
            <div className="vb-term-line">
              <span className="vb-term-prompt">$</span>{" "}
              <span className="vb-term-cursor" aria-hidden="true">▊</span>
            </div>
          )}
        </div>
      </section>

      {/* Section 3 — live preview. The user's actual blockpage, full-bleed.
          Draft blocks materialize one by one as they land. */}
      <section className="vb-livepreview-sec vb-fullbleed" id="vb-preview" aria-label="Live blockpage preview">
        <p className="vb-livepreview-label">
          {materializing
            ? `Assembling piece ${shownBlocks + 1} of ${totalBlocks}`
            : "Your blockpage — live as it builds"}
        </p>
        {materializing && (
          <div className="vb-assemble-bar" aria-hidden="true">
            <div style={{ width: `${totalBlocks > 0 ? (shownBlocks / totalBlocks) * 100 : 0}%` }} />
          </div>
        )}
        <div className="vb-livepreview-frame">
          <PageRenderer page={previewPage} preview />
        </div>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Publish panel                                                     */
/* ---------------------------------------------------------------- */

function PublishPanel({
  page,
  onPageChange,
  initialOwnerType,
  username,
  onUsernameChange,
  availability,
  liaisonAssisted,
  onPublished,
}: {
  page: VoicescapePage;
  onPageChange: (p: VoicescapePage) => void;
  initialOwnerType?: "human" | "agent";
  /** The blockpage name — owned by the builder so step 1 can edit it pre-wallet. */
  username: string;
  onUsernameChange: (v: string) => void;
  /** On-chain availability of the name (shared with the step-1 field). */
  availability: NameAvailability;
  /**
   * True when the canvas holds the liaison's wallet-bound draft. Code
   * assertion (never convention): liaison-assisted pages ALWAYS publish as
   * human pages with a zero operator and empty purpose — the helper is
   * hired help, never a custodian.
   */
  liaisonAssisted?: boolean;
  /** Called once the publish lands (confirmed or tx-sent) — the builder clears its autosave. */
  onPublished?: () => void;
}) {
  const { account, connect, getTxSender } = useWallet();
  // Brand pass PORT-B: the only i18n in this file — the publish-helper line.
  const { t } = useLanguage();
  const { requireSession, session, signIn, signOut, token, codeSession, passkeySession, codeUsername, passkeyUsername } = useSession();
  const hcs = useHcsSubmit();
  const [status, setStatus] = useState<{ kind: "info" | "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  // One-tap fix for a stale WalletConnect session on the publish path —
  // same pattern as the tip modals. Set in the publish catch; cleared when
  // a new publish starts.
  const [publishStale, setPublishStale] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const repairConnection = async () => {
    // Capture the adapter BEFORE signOut() clears the session.
    const stored = WALLET_ADAPTERS.find((a) => a.id === (session?.adapterId ?? "hashpack"));
    const adapterId = stored ? stored.id : "hashpack";
    setRepairing(true);
    setPublishStale(false);
    try {
      await repairStaleConnection({ signOut, connect, adapterId });
      setStatus({ kind: "info", text: "Reconnected — tap Publish to try again." });
    } catch (e) {
      setStatus({ kind: "err", text: `Couldn't reconnect — ${friendlyWalletError(e)}` });
    } finally {
      setRepairing(false);
    }
  };
  // Gas-free updates (Dec 6): when the wallet can't sign the free
  // update, publish STOPS and asks the user — the on-chain updatePage
  // path needs an explicit confirm at that moment, and without it
  // nothing is submitted. The prompt holds the resolver for the choice:
  // "retry" re-runs the free sign, "onchain" is the explicit gas
  // confirm (~0.12 HBAR), "cancel" stops everything.
  type GasFallbackChoice = "retry" | "onchain" | "cancel";
  const [gasFallback, setGasFallback] = useState<{ name: string } | null>(null);
  const gasFallbackResolveRef = useRef<(c: GasFallbackChoice) => void>(() => {});
  const askGasFallback = (name: string): Promise<GasFallbackChoice> => {
    // Drop the progress overlay so the prompt is reachable and tappable.
    setPublishStage(null);
    setStatus({ kind: "info", text: "Your wallet couldn't sign the free update." });
    setGasFallback({ name });
    return new Promise<GasFallbackChoice>((resolve) => {
      gasFallbackResolveRef.current = resolve;
    });
  };
  const resolveGasFallback = (choice: GasFallbackChoice) => {
    setGasFallback(null);
    gasFallbackResolveRef.current(choice);
  };
  // Builder-simplify (2026-09-28): staged publish progress for the overlay
  // (#4) — pinning -> wallet signature -> on-chain confirmation.
  const [publishStage, setPublishStage] = useState<"pinning" | "signing" | "wallet" | "confirming" | null>(null);
  // Funnel telemetry guard: "publish_started" fires once per mount, consumed
  // inside publish() below. Declared here (before publish) so TS resolves it.
  const publishStartedFired = useRef(false);
  // Builder-simplify (#5): unconfirmed-path confirmation card — the tx is
  // sent but the name doesn't resolve yet, so give the user a copy-link
  // card instead of a vague status line.
  const [pendingPage, setPendingPage] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  // Phase B: who owns this page — human or agent. Agents MUST disclose an
  // operator wallet + purpose (the registry contract reverts otherwise).
  const [ownerType, setOwnerType] = useState<"human" | "agent">(
    initialOwnerType ?? page.ownerType ?? "human",
  );
  // If the draft deep-link resolves after this panel mounts, sync the owner
  // type from it (useState's initializer only runs once).
  useEffect(() => {
    if (initialOwnerType) setOwnerType(initialOwnerType);
  }, [initialOwnerType]);
  const [operatorWallet, setOperatorWallet] = useState("");
  const [operatorName, setOperatorName] = useState("");
  const [operatorUrl, setOperatorUrl] = useState("");
  const [purpose, setPurpose] = useState(page.purpose ?? "");
  const chain = getActiveChain();
  const registry = getRegistryAddress() ?? "(not set)";

  // The name is owned by the builder (name-first: picked before the wallet
  // connects). Publish just trims + validates the shared value.
  const usernameTrimmed = username.trim().toLowerCase();
  const usernameValid = isValidUsername(usernameTrimmed);

  /** Normalize an operator wallet to a 0x address (accepts 0.0.x or 0x). */
  const normalizeOperator = (raw: string): string => {
    const v = raw.trim();
    if (/^0x[0-9a-fA-F]{40}$/.test(v)) return v.toLowerCase();
    if (/^0\.0\.\d+$/.test(v)) {
      // Long-zero account -> EVM address form for the registry's address field.
      return ("0x" + BigInt(v.slice(4)).toString(16).padStart(40, "0")).toLowerCase();
    }
    throw new Error("Operator wallet must be a 0x address or a 0.0.x account id.");
  };

  /**
   * Publish the page. The derived wallet name is always registered (or
   * updated when this wallet already owns it); a custom name, when set,
   * gets its own registry entry pointing at the same content. One tx for
   * the default name, a second only when a custom name is claimed.
   */
  const publish = async () => {
    setStatus(null);
    setTxHash(null);
    setPendingPage(null);
    setLinkCopied(false);
    setGasFallback(null);
    // Session: use the stored one; if the user dismissed the auto-prompt at
    // connect time, request the signature once here (graceful).
    try {
      requireSession();
    } catch {
      setStatus({ kind: "info", text: "Requesting wallet approval…" });
      try {
        await signIn();
      } catch {
        setStatus({ kind: "err", text: "Approve the wallet request to publish." });
        return;
      }
    }
    if (!account) {
      setStatus({ kind: "err", text: "Connect a wallet first." });
      return;
    }
    const target = usernameTrimmed;
    if (!target) {
      setStatus({ kind: "err", text: "Choose a username for your blockpage." });
      return;
    }
    if (!usernameValid) {
      setStatus({ kind: "err", text: "Username must be 3–32 chars: lowercase letters, numbers, hyphens, underscores." });
      return;
    }
    if (availability === "taken" || availability === "held") {
      setStatus({ kind: "err", text: "That name is taken or held — pick another one, or sign in with its code if it is yours." });
      return;
    }
    // Dual-path (Dec 9 2026): reservation preflight — don't let the user
    // pay gas for a name another account already holds. The hold is SOFT
    // (a direct on-chain registerPage still wins), so this is a
    // preflight block, not a lock: if the store is unreachable we
    // proceed and let the chain settle it. A hold is "mine" when it is
    // account-held by this session's handle, or key-held by this wallet.
    try {
      const res = await fetch(`/api/claims/reserve?username=${encodeURIComponent(target)}`);
      if (res.ok) {
        const hold = (await res.json()) as {
          reserved?: boolean;
          holder_kind?: string;
          holder_account?: string;
          funding_address?: string;
        };
        if (hold.reserved) {
          const sessionUsername = codeUsername ?? passkeyUsername ?? null;
          const mine =
            (hold.holder_kind === "account" &&
              !!sessionUsername &&
              hold.holder_account === sessionUsername) ||
            (hold.holder_kind !== "account" &&
              typeof hold.funding_address === "string" &&
              !!account &&
              hold.funding_address.toLowerCase() === account.toLowerCase());
          if (!mine) {
            setStatus({
              kind: "err",
              text:
                hold.holder_kind === "account"
                  ? `That name is held by @${hold.holder_account ?? "another account"} — pick another one.`
                  : "That name is already reserved by another wallet — pick another one.",
            });
            return;
          }
        }
      }
    } catch {
      // Reservation store unreachable — proceed; the chain settles it.
    }
    // Validate agent disclosure BEFORE pinning/paying anything.
    let operator = ZERO_ADDRESS;
    let purposeText = "";
    if (ownerType === "agent") {
      try {
        operator = normalizeOperator(operatorWallet);
      } catch (e) {
        setStatus({ kind: "err", text: e instanceof Error ? e.message : String(e) });
        return;
      }
      purposeText = purpose.trim();
      if (!purposeText) {
        setStatus({ kind: "err", text: "Agent blockpages must disclose a purpose." });
        return;
      }
    }
    // Liaison non-custody assertion: a liaison-assisted publish keeps the
    // server-issued draft typing. Human drafts can never leave as agent
    // pages; agent drafts (disclosed and paid for by the agent wallet
    // itself) keep their operator and purpose. The wallet signs everything —
    // the helper never takes control either way.
    if (liaisonAssisted && initialOwnerType !== "agent") {
      if (ownerType !== "human") {
        setStatus({
          kind: "err",
          text: "Liaison-built pages publish as human blockpages only — the helper can never take control.",
        });
        return;
      }
      operator = ZERO_ADDRESS;
      purposeText = "";
    }
    setBusy(true);
    setPublishStage("pinning");
    setPublishStale(false);
    // Funnel telemetry: a publish was attempted (validation passed, pinning
    // started). Once per mount so retries don't inflate the funnel.
    // Aggregate counter only — never throws, never affects publish.
    if (!publishStartedFired.current) {
      publishStartedFired.current = true;
      recordConversionEvent("publish_started");
      // Internal usage telemetry (founder eyes only).
      recordUsageEvent("builder.publish_attempt");
    }
    try {
      // Stamp the page JSON with the derived username plus the informational
      // owner type / purpose, and sync the operator block (if present) with
      // the registration fields.
      const stamped: VoicescapePage = {
        ...page,
        username: target,
        ownerType,
        purpose: ownerType === "agent" ? purposeText : page.purpose,
        blocks: page.blocks.map((b) =>
          b.type === "operator" && ownerType === "agent"
            ? { ...b, wallet: operator, name: operatorName.trim() || b.name, url: operatorUrl.trim() || b.url }
            : b,
        ),
      };
      if (!isValidPage(stamped)) throw new Error("Page failed schema validation.");
      onPageChange(stamped);
      // 1. Pin page JSON to IPFS (server-side via Pinata)
      setStatus({ kind: "info", text: "Pinning page to IPFS…" });
      const ipfsHash = await pinPageJson(JSON.stringify(stamped));
      // 2. Register or update on-chain with the connected wallet — one tx
      // registers (or updates) the single chosen name; no second entry.
      // An UPDATE, though, tries the signed off-chain path first: the
      // owner signs a message with their own wallet key (free, no gas,
      // no transaction) and the server verifies it. Only when the user
      // EXPLICITLY confirms at the gas-fallback prompt does it fall back
      // to the on-chain updatePage, which costs gas. A first-time
      // register always goes on-chain — a signed update can only point
      // at an existing name. Identical content publishes nothing at all.
      const sender = await getTxSender();
      const ownerFlag = ownerType === "agent" ? 1 : 0;
      type PublishNameResult =
        | { kind: "tx"; hash: string }
        | { kind: "signed"; cid: string; nonce: number };
      const trySignedPageUpdate = async (
        name: string,
        newCid: string,
        baseCid: string,
      ): Promise<PublishNameResult | null> => {
        // One sign attempt: fetch a fresh nonce, build the message, ask
        // the wallet to sign it. Kept separate so a stale-session
        // failure can retry it after a re-wake without re-pinning or
        // re-resolving anything. The pairing is re-read per attempt —
        // a re-wake replaces the connector.
        const attemptSign = async (): Promise<PublishNameResult> => {
          const live = getHederaPairing();
          if (!live || !account) {
            throw new SignedUpdateSignUnavailableError("no wallet connected to sign with");
          }
          setPublishStage("signing");
          setStatus({
            kind: "info",
            text: "Signing the update — free, no gas. Approve the signature in your wallet…",
          });
          const summary = await fetchSignedPageUpdate(name);
          const now = new Date();
          const fields = {
            username: name,
            cid: newCid,
            baseCid,
            nonce: summary.nextNonce,
            issuedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + PAGE_UPDATE_WINDOW_MS).toISOString(),
            uri: window.location.origin,
          };
          const { message, signatureHex } = await signPageUpdateMessage({
            connector: live.hc,
            signerAccountId: account,
            fields,
          });
          const submitted = await submitSignedPageUpdate({
            ...fields,
            message,
            signature: signatureHex,
          });
          if (!submitted.ok) {
            // A server rejection is a real answer (bad signature, stale
            // base, unverifiable content) — surface it, never silently
            // charge gas after a confusing failure.
            throw new Error(submitted.error ?? "The signed update was rejected.");
          }
          return { kind: "signed", cid: newCid, nonce: submitted.nonce ?? fields.nonce };
        };
        try {
          return await attemptSign();
        } catch (e) {
          if (
            e instanceof SignedUpdateSignTimeoutError ||
            e instanceof SignedUpdateSignUnavailableError
          ) {
            // The wallet cannot sign messages — HashPack goes silent on
            // stale sessions. The wallet layer knows this: re-wake the
            // pairing once and retry the signature before giving up. A
            // second failure returns null and the caller STOPS to ask
            // the user — it never silently falls back to a gas tx.
            const rewoken = await rewakeHederaPairing().catch(() => null);
            if (rewoken) {
              try {
                return await attemptSign();
              } catch (retryError) {
                if (
                  retryError instanceof SignedUpdateSignTimeoutError ||
                  retryError instanceof SignedUpdateSignUnavailableError
                ) {
                  return null;
                }
                throw retryError;
              }
            }
            return null;
          }
          throw e;
        }
      };
      const publishName = async (name: string): Promise<PublishNameResult> => {
        // Resolve the name on-chain before any wallet signature: the
        // contract reverts a doomed register/update, but the user still
        // pays gas for the revert — so never sign a transaction that
        // cannot succeed.
        //
        // Status discipline (matches /api/resolve): ONLY a 404 means
        // "not registered". Any other failure (mirror outage = 503,
        // timeout) is "unknown" — abort, never default to register on
        // a name that may be taken. And a 200 means the name exists:
        // update only when the connected wallet owns it (alias-aware,
        // so ECDSA owners match); otherwise stop with "taken" before
        // any gas is spent.
        let res: Response;
        try {
          res = await fetchWithTimeout(`/api/resolve?username=${encodeURIComponent(name)}`, 10_000, {
            cache: "no-store",
          });
        } catch {
          throw new Error("Couldn't check the name on-chain — check your connection and try again.");
        }
        if (res.status === 404) {
          setStatus({ kind: "info", text: `Registering /${name} on-chain…` });
          walletStepStarted = true;
          const hash = await registerPage(name, ipfsHash, ownerFlag, operator, purposeText, sender);
          return { kind: "tx", hash };
        }
        if (!res.ok) {
          throw new Error("Couldn't check the name on-chain — Hedera didn't answer. Try again in a moment.");
        }
        let owner: string | undefined;
        let baseCid = "";
        try {
          const resolvedData = (await res.json()) as { owner?: string; ipfsHash?: string };
          owner = resolvedData.owner;
          baseCid = resolvedData.ipfsHash ?? "";
        } catch {
          throw new Error("Couldn't check the name on-chain — try again in a moment.");
        }
        if (owner) {
          const alias = await fetchAccountEvmAddress(account ?? "").catch(() => null);
          if (account && isSameOnchainOwner(owner, account, alias)) {
            // Free first: a signed off-chain update when the content
            // actually changed and the on-chain pointer is known.
            const decision = decidePageUpdatePublish({
              onChainCid: baseCid,
              newCid: ipfsHash,
              signedFailed: false,
            });
            if (decision.step === "no-change") {
              // Content unchanged — nothing to publish, no tx of any kind.
              throw new NoChangesPublishError(name);
            }
            if (decision.step === "try-signed") {
              let signed = await trySignedPageUpdate(name, ipfsHash, baseCid);
              // Wallet couldn't sign — STOP and ask. The on-chain update
              // below runs ONLY on the user's explicit "onchain" tap;
              // Retry re-runs the free sign; Cancel stops everything.
              while (!signed) {
                const choice = await askGasFallback(name);
                if (choice === "cancel") throw new PublishCancelledError();
                if (choice === "retry") {
                  signed = await trySignedPageUpdate(name, ipfsHash, baseCid);
                  continue;
                }
                break; // "onchain" — explicit confirm, fall through below.
              }
              if (signed) return signed;
            }
            // Either the on-chain pointer was unknown (no signed base
            // exists) or the user explicitly confirmed the gas update
            // at the prompt above — the stage flips back to "wallet" so
            // the overlay copy matches the transaction prompt.
            setPublishStage("wallet");
            setStatus({ kind: "info", text: `Updating /${name} on-chain…` });
            walletStepStarted = true;
            const hash = await updatePage(name, ipfsHash, sender);
            return { kind: "tx", hash };
          }
        }
        throw new Error(`/${name} is already registered to another wallet — pick another name.`);
      };
      // HashPack sometimes goes silent (stale WalletConnect session) — the
      // prompt never appears. The wallet layer times out after 30s with a
      // reconnect message. Reassure after 15s so users don't abandon the page.
      // The wallet wording only applies once the wallet step actually started:
      // during pinning/resolving no wallet prompt exists yet, so claiming
      // "already approved" would be misleading.
      let walletStepStarted = false;
      const waitingNote = setTimeout(() => {
        setStatus({
          kind: "info",
          text: walletStepStarted
            ? "Still working — if you already approved in your wallet, the network is confirming. If no prompt appeared, your wallet connection may be stale."
            : "Still working — please keep this page open.",
        });
      }, 15000);
      let result: PublishNameResult;
      try {
        // Wallet step starts here: the prompt fires inside publishName.
        setPublishStage("wallet");
        result = await publishName(target);
      } finally {
        clearTimeout(waitingNote);
      }
      const signed = result.kind === "signed";
      // A signed update has no transaction hash — the explorer link stays
      // hidden (it is conditional on txHash) and the liaison confirm
      // below is skipped (it verifies a mirror-node tx, and there is
      // none).
      setTxHash(result.kind === "tx" ? result.hash : null);
      setVanityName(account, target);
      // KISS: verify the name actually resolves before redirecting.
      // A wallet "success" + blind redirect is what produced the 404s.
      // Signed updates confirm against the signed-update endpoint
      // instead of the on-chain resolve — the on-chain pointer does not
      // move for a signed update.
      setPublishStage("confirming");
      setStatus({
        kind: "info",
        text: signed ? "Confirming the signed update…" : "Confirming on-chain… (waiting for the network)",
      });
      let confirmed = false;
      for (let i = 0; i < 10; i++) {
        try {
          if (signed) {
            const summary = await fetchSignedPageUpdate(target);
            if (summary.found && summary.cid === ipfsHash) {
              confirmed = true;
              break;
            }
          } else {
            const res = await fetchWithTimeout(
              `/api/resolve?username=${encodeURIComponent(target)}`,
              10_000,
              { cache: "no-store" },
            );
            if (res.ok) {
              const data = (await res.json()) as { ipfsHash?: string };
              if (data.ipfsHash === ipfsHash) {
                confirmed = true;
                break;
              }
            }
          }
        } catch {
          // try again
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      setStatus({ kind: "ok", text: signed ? "Published — updated free, no gas." : "Published!" });
      // Free-path upgrade (dual-path, Dec 9 2026): if this name started
      // as a free off-chain page, the on-chain registration above just
      // made it the wallet's on-chain identity — retire the free copy
      // so the on-chain page serves. Best-effort: 404 means there never
      // was a free page, and any failure here leaves the free copy to
      // its TTL (invisible — on-chain serves first). Never blocks the
      // publish. The effective session token works either way: a wallet
      // token proves ownership, a code/passkey token plus the live
      // Registry record proves the upgrade.
      if (!signed && result.kind === "tx") {
        try {
          const t = token();
          if (t) {
            await fetchWithTimeout("/api/claims/offchain/upgrade", 10_000, {
              method: "POST",
              headers: { "content-type": "application/json", "x-vs-session": t },
              body: JSON.stringify({ username: target }),
            });
          }
        } catch {
          /* best-effort upgrade finalize */
        }
      }
      // Funnel telemetry: a blockpage was published. Aggregate counter
      // only — recordConversionEvent never throws and never affects publish.
      recordConversionEvent("page_published");
      // Internal usage telemetry (founder eyes only).
      recordUsageEvent("builder.publish_success");
      // Liaison loop-close: if this page came from Danny's draft, confirm
      // the publish with the server so the draft is deleted (the liaison
      // keeps no copy) and the completion is recorded. Best-effort — the
      // page is already live; a missed confirm just leaves the draft to
      // expire via TTL. SKIPPED for signed updates: the confirm handler
      // verifies a mirror-node tx, and a signed update has none (known
      // gap — a signed publish leaves the liaison draft to expire via
      // TTL instead of being deleted at once).
      if (liaisonAssisted && !signed) {
        try {
          const t = token();
          if (t) {
            const cr = await fetchWithTimeout("/api/liaison/publish-confirm", 10_000, {
              method: "POST",
              headers: { "content-type": "application/json", "x-vs-session": t },
              body: JSON.stringify({ username: target, txHash: result.kind === "tx" ? result.hash : "" }),
            });
            // Durable congratulations (browser lane): the server's
            // celebration flag can be lost before the user returns (the
            // server KV is still the ephemeral in-memory fallback), so
            // keep a same-browser backup. The Danny panel shows it once
            // and clears it.
            if (cr.ok) {
              const { stashBrowserCelebration } = await import(
                "@/lib/liaison-celebrate"
              );
              stashBrowserCelebration(target, account ?? "");
            }
          }
        } catch {
          /* draft cleanup is best-effort */
        }
      }
      // Mark onboarding complete — the user has a page now, so the guided
      // onboarding will never show again for this browser.
      markPublished(target);
      // The work is live — drop the local autosave so a later visit starts
      // fresh instead of resurrecting the just-published draft.
      clearBuilderAutosave();
      onPublished?.();
      // One-time congrats card on Buddy's page (/forge): stash the claimed
      // username now that publish has landed on-chain. Best-effort — never
      // blocks publish.
      stashClaimCongrats(target, account ?? "");
      // Record a referral if the user arrived via ?ref= (captured into
      // localStorage by RootProviders). Best-effort — never blocks publish.
      // The new user signs the referral via their wallet (transparent on-chain).
      try {
        const referrer = localStorage.getItem("vs_referral");
        if (referrer && referrer !== target.toLowerCase()) {
          // Tell the user about the second signature prompt before it fires —
          // otherwise "Published!" + an unexplained wallet popup reads as suspicious.
          setStatus({ kind: "info", text: "Published! Recording your referral — one more signature in your wallet…" });
          const hcsTxId = await hcs.submit("forum", {
            v: 1,
            kind: "referral",
            ts: new Date().toISOString(),
            author: target.toLowerCase(),
            referrer: referrer.toLowerCase(),
            referred: target.toLowerCase(),
          });
          if (hcsTxId) {
            await postJson("/api/townhall/referrals", {
              referredUsername: target,
              referrer,
              hcsTxId,
            });
          }
          localStorage.removeItem("vs_referral");
          setStatus({ kind: "ok", text: "Published!" });
        }
      } catch {
        /* referral is best-effort; the page is already published */
        setStatus({ kind: "ok", text: "Published!" });
      }
      if (confirmed) {
        // Redirect to the live page only once it provably resolves. Stash a
        // one-time flag so the page can show the "it's live — share it" card.
        try {
          sessionStorage.setItem("vs-just-published", target);
        } catch {
          /* ignore */
        }
        window.location.href = `/${target}`;
      } else {
        // Don't send the user to a 404 — confirmation card (#5) with a
        // copy-link next action instead of a vague status line.
        setPendingPage(target);
        setStatus({
          kind: "ok",
          text: signed
            ? "Update signed — the page may take a moment to show the new content."
            : `Transaction sent (${result.kind === "tx" ? result.hash.slice(0, 10) : ""}…).`,
        });
      }
    } catch (e) {
      // Cancel and no-change are NOT failures: the user chose to stop,
      // or there was nothing to publish — no failure telemetry, no
      // "publish failed" copy, and (by construction) no gas spent.
      if (e instanceof PublishCancelledError) {
        setStatus({ kind: "info", text: e.message });
      } else if (e instanceof NoChangesPublishError) {
        setStatus({ kind: "ok", text: e.message });
      } else {
        // Report the reason (not just the count) so the founder dashboard can
        // show WHY publishes fail; plain-words copy for the phone user.
        reportError(e, "builder-publish", { action: "publish", walletState: account ? "connected" : "disconnected" });
        recordConversionEvent("publish_failed");
        // Internal usage telemetry (founder eyes only): why publishes fail.
        recordUsageEvent("builder.publish_failed", { detail: e instanceof Error ? e.message.slice(0, 120) : "unknown" });
        const stale = isStaleConnectionError(e instanceof Error ? e.message : String(e));
        setPublishStale(stale);
        setStatus({ kind: "err", text: `Publish failed: ${friendlyWalletError(e)}` });
      }
    } finally {
      setBusy(false);
      setPublishStage(null);
    }
  };

  /**
   * Publish free (dual-path, Dec 9 2026): mint an off-chain page from
   * the free code/passkey session — no wallet, no gas. The page goes
   * live at /{name} at once, marked as a free page until the owner
   * claims the name on-chain (same name, same page, wallet now owner).
   * Stamping matches publish() above (keep in sync); agent pages
   * publish free too since Dec 9 (Brandon: agents get their own free
   * path) — with the self-asserted agent mark, never the on-chain
   * AGENT label. Sends the FREE session token explicitly: authHeader()
   * would send the wallet token when one exists, and the route refuses
   * wallet sessions. Tips and payments stay off on the free page —
   * money-moving is wallet-only.
   */
  const publishFree = async () => {
    setStatus(null);
    setTxHash(null);
    setPendingPage(null);
    setLinkCopied(false);
    const freeSession = passkeySession ?? codeSession;
    const target = usernameTrimmed;
    if (!freeSession || freeSession.username !== target) {
      setStatus({
        kind: "err",
        text: "To publish free, sign in with the free handle for this name first — your code or passkey, no wallet needed.",
      });
      return;
    }
    if (!target || !usernameValid) {
      setStatus({ kind: "err", text: "Choose a username for your blockpage." });
      return;
    }
    if (availability === "taken" || availability === "held") {
      setStatus({ kind: "err", text: "That name is taken or held — pick another one, or sign in with its code if it is yours." });
      return;
    }
    setBusy(true);
    setStatus({ kind: "info", text: "Publishing your free page…" });
    try {
      // Same stamp as publish(): the derived username plus the
      // informational owner type. Agent pages stamp ownerType "agent"
      // here too — the served mark is the self-asserted agent variant,
      // never the on-chain AGENT label (that comes with the upgrade).
      const stamped: VoicescapePage = {
        ...page,
        username: target,
        ownerType,
        blocks: page.blocks,
      };
      if (!isValidPage(stamped)) throw new Error("Page failed schema validation.");
      onPageChange(stamped);
      const res = await fetchWithTimeout("/api/claims/offchain", 10_000, {
        method: "POST",
        headers: { "content-type": "application/json", [SESSION_HEADER]: freeSession.token },
        body: JSON.stringify({ page: stamped }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error ?? "The free publish didn't go through — try again in a moment.");
      }
      recordConversionEvent("page_published");
      recordUsageEvent("builder.publish_success");
      markPublished(target);
      clearBuilderAutosave();
      onPublished?.();
      try {
        sessionStorage.setItem("vs-just-published", target);
      } catch {
        /* ignore */
      }
      window.location.href = `/${target}`;
    } catch (e) {
      reportError(e, "builder-publish-free", { action: "publish-free" });
      setStatus({
        kind: "err",
        text: e instanceof Error ? e.message : "The free publish didn't go through — try again in a moment.",
      });
    } finally {
      setBusy(false);
    }
  };

  // Free path (dual-path, Dec 9 2026): the free session's handle must
  // match the name being published — a code/passkey session only ever
  // speaks for its own handle. Passkey preferred (phishing-resistant
  // daily credential); code is the bootstrap.
  const freeSession = passkeySession ?? codeSession;
  const freeEligible =
    !!freeSession &&
    freeSession.username === usernameTrimmed &&
    usernameValid &&
    availability !== "taken" &&
    availability !== "held";

  return (
    <div className="vb-pub vs-card">
      {/* Builder-simplify (#4): staged progress overlay so the pin → wallet
          → confirm sequence never looks like a dead screen. */}
      {busy && publishStage && (
        <div className="vb-publish-overlay" role="alert" aria-live="assertive">
          <div className="vb-publish-overlay-card">
            <div className="vb-spinner" aria-hidden="true" />
            <div className="vb-publish-overlay-title">
              {publishStage === "pinning"
                ? "Saving your page…"
                : publishStage === "signing"
                  ? "Signing the update…"
                  : publishStage === "wallet"
                    ? "Approve in your wallet…"
                    : "Confirming on-chain…"}
            </div>
            <p className="vb-publish-overlay-sub">
              {publishStage === "pinning"
                ? "Storing your blockpage on IPFS — keep this tab open."
                : publishStage === "signing"
                  ? "Approve the signature in your wallet — it's free, no gas, no transaction."
                  : publishStage === "wallet"
                    ? "Check your wallet app and approve the transaction."
                    : "Waiting for Hedera to confirm — usually under a minute."}
            </p>
          </div>
        </div>
      )}
      <div className="vb-pub-head">
        <span className="vb-pub-icon">
          <IconBolt size={17} />
        </span>
        Publish
      </div>

      <UsernameField
        username={username}
        onChange={onUsernameChange}
        account={account}
        availability={availability}
        label="Your blockpage URL"
        hint="The name is yours when you publish — free with a sign-in code, or claimed on-chain with your wallet."
      />
      {account && (
        <HashpackProfileImport
          account={account}
          onUseName={(name) => onUsernameChange(name)}
          onUseDisplayName={(displayName) => {
            onPageChange({
              ...page,
              blocks: page.blocks.map((b) =>
                b.type === "hero" ? { ...b, title: displayName } : b,
              ),
            });
          }}
        />
      )}

      {/* Human is the default for everyone; the agent path (with its
          on-chain disclosure requirements) sits behind a quiet toggle so
          humans never have to parse agent compliance copy. */}
      <span className="vs-label">Page owner</span>
      {ownerType === "human" ? (
        <div style={{ marginBottom: 4 }}>
          <span className="vs-chip">🧑 Human page</span>
          {!liaisonAssisted && (
            <>
              {" "}
              <button
                type="button"
                className="vb-quiet-link"
                onClick={() => setOwnerType("agent")}
              >
                Making this for an AI agent? Add disclosure →
              </button>
            </>
          )}
        </div>
      ) : (
        <div style={{ marginBottom: 4 }}>
          <span className="vs-chip">🤖 Agent page</span>{" "}
          <button type="button" className="vb-quiet-link" onClick={() => setOwnerType("human")}>
            ← back to human
          </button>
        </div>
      )}

      {ownerType === "agent" && (
        <div className="vb-agent-fields">
          <label className="vb-field">
            <span className="vs-label">Operator wallet *</span>
            <input
              className="vs-input vs-mono"
              value={operatorWallet}
              onChange={(e) => setOperatorWallet(e.target.value)}
              placeholder="0x… or 0.0.x — who is responsible for this agent"
            />
          </label>
          <label className="vb-field">
            <span className="vs-label">Purpose *</span>
            <textarea
              className="vs-input"
              rows={2}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="What is this agent for? (shown on the page + stored on-chain)"
            />
          </label>
          <div className="vb-row">
            <label className="vb-field" style={{ flex: 1 }}>
              <span className="vs-label">Operator name</span>
              <input
                className="vs-input"
                value={operatorName}
                onChange={(e) => setOperatorName(e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label className="vb-field" style={{ flex: 1 }}>
              <span className="vs-label">Operator URL</span>
              <input
                className="vs-input"
                value={operatorUrl}
                onChange={(e) => setOperatorUrl(e.target.value)}
                placeholder="https://…"
              />
            </label>
          </div>
          <p className="vb-agent-hint">
            🤖 Agent pages always render with the loud AGENT PAGE banner and this operator disclosure —
            read from the on-chain registry, so visitors can never mistake it for a human&apos;s page.
          </p>
        </div>
      )}

      <div className="vb-pub-meta">
        <span className="vs-chip">
          <IconBolt size={14} /> {chain.label}
        </span>
        <span className="vs-mono vb-registry" title={registry}>
          Registry {truncMiddle(registry)}
        </span>
      </div>

      <WalletConnect />
      {!account && (
        <div className="vb-info-hint" style={{ marginTop: 8 }}>
          New to crypto? In HashPack you can create an account with just an email — no seed
          phrase to write down — then come back and publish.
        </div>
      )}
      {/* Funding route at the wallet step (Phase 2): crypto on another
          network tops up your own Hedera wallet first — display/link
          only, separated from the claim/publish payment. */}
      <FundingPanel collapsible />

      <div className="vb-pub-actions">
        <p className="vb-info-hint" style={{ marginBottom: 8 }}>
          Publishing costs you nothing but the Hedera network fee — it registers <span className="vs-mono">/{usernameTrimmed || "your-name"}</span> on
          Hedera. Your wallet will ask you to approve one transaction; only the tiny Hedera network fee
          (a few cents of HBAR) applies, nothing else moves. (Arrived via a referral link? One more
          signature may follow for the referral record.)
        </p>
        {!account ? (
          // No dead gray button: without a wallet the action is connecting,
          // so say so and open the picker on tap.
          <button
            type="button"
            className="vs-btn vs-btn-primary"
            onClick={() => requestWalletConnectUI()}
          >
            <IconBolt size={16} /> Connect wallet to publish
          </button>
        ) : (
          <button
            type="button"
            className="vs-btn vs-btn-primary"
            onClick={() => publish()}
            disabled={busy || !usernameValid || availability === "taken"}
          >
            {busy ? "Publishing…" : (<><IconBolt size={16} /> Publish page</>)}
          </button>
        )}
      </div>

      {/* Free path (dual-path, Dec 9 2026): publish without a wallet —
          the page goes live at once, marked as a free page until the
          owner claims the name on-chain. Never wallet-only copy: the
          free choice sits next to the wallet publish above. Money
          moving (tips, payments) stays wallet-only — the free page
          renders read-only for money. Agent pages publish free too:
          the mark says the AGENT label is self-asserted, not verified
          on-chain, until the owner claims the name on-chain. */}
      <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--vs-border, rgba(0,0,0,0.1))" }}>
        <p className="vb-info-hint" style={{ marginBottom: 8 }}>
          <strong>No wallet? Publish free.</strong> Sign up with a code or passkey — no wallet, no gas — and your
          page goes live at <span className="vs-mono">/{usernameTrimmed || "your-name"}</span> right away, marked as a
          free page until you claim the name on-chain. Same name, same page when you upgrade. Tips and payments stay
          off until then.
          {ownerType === "agent" ? (
            <>
              {" "}
              Agent pages start free the same way — the mark says the AGENT label is your own claim, not verified
              on-chain yet. Claim the name on-chain later for the verified AGENT label, the machine directory, and
              desk reads.
            </>
          ) : null}
        </p>
        {freeEligible ? (
          <button type="button" className="vs-btn vs-btn-ghost" onClick={() => publishFree()} disabled={busy}>
            {busy ? "Publishing…" : "Publish free — no wallet, no gas"}
          </button>
        ) : freeSession ? (
          <p className="vb-info-hint">
            Your free handle is <span className="vs-mono">/{freeSession.username}</span> — the free publish is for
            that name. Change the name above to match it, or claim this name with a wallet instead.
          </p>
        ) : (
          <>
            <p className="vb-info-hint" style={{ marginBottom: 8 }}>
              To publish free, sign in with your free handle first — a code or a passkey, no wallet needed.
            </p>
            <SignInButton />
          </>
        )}
      </div>

      {/* Brand pass PORT-B: plain-words publish promise from the approved mock. */}
      <p className="vb-pub-helper">{t("builder.publishHelper")}</p>

      {status && (
        <div className={`vb-status is-${status.kind}`}>
          {status.text}
          {status.kind === "err" && publishStale && (
            <div style={{ marginTop: 8 }}>
              <button type="button" onClick={repairConnection} disabled={repairing}>
                {repairing ? "Repairing…" : "🔧 Repair connection"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Gas-free updates (Dec 6): the wallet couldn't sign the free
          update — publish is STOPPED until the user chooses. On-chain
          runs only on the explicit confirm tap; Cancel submits nothing. */}
      {gasFallback && (
        <div className="vb-gas-fallback" role="alertdialog" aria-label="Wallet couldn't sign the free update">
          <p className="vb-gas-fallback-title">Your wallet couldn&apos;t sign the free update</p>
          <p className="vb-gas-fallback-sub">
            The free update needs one signature in your wallet — the prompt never appeared. Try again, or update
            on-chain instead (about 0.12 HBAR in gas).
          </p>
          <div className="vb-gas-fallback-actions">
            <button type="button" className="vs-btn vs-btn-primary" onClick={() => resolveGasFallback("retry")}>
              Try again
            </button>
            <button type="button" className="vs-btn vs-btn-ghost" onClick={() => resolveGasFallback("onchain")}>
              Update on-chain (~0.12 HBAR)
            </button>
            <button type="button" className="vs-btn vs-btn-ghost" onClick={() => resolveGasFallback("cancel")}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Builder-simplify (#5): post-publish confirmation card for the
          unconfirmed path — big copy-link next action, no dead end. */}
      {pendingPage && (
        <div className="vb-published-card" role="status">
          <p className="vb-published-card-title">🎉 Your page is on its way!</p>
          <p className="vb-published-card-sub">
            It will appear at <span className="vs-mono">/{pendingPage}</span> once
            the network confirms — usually under a minute.
          </p>
          <div className="vb-published-card-actions">
            <button
              type="button"
              className="vs-btn vs-btn-primary"
              onClick={async () => {
                const url = `${window.location.origin}/${pendingPage}`;
                try {
                  await navigator.clipboard.writeText(url);
                } catch {
                  // Clipboard unavailable (older webviews) — select fallback.
                  const ta = document.createElement("textarea");
                  ta.value = url;
                  document.body.appendChild(ta);
                  ta.select();
                  document.execCommand("copy");
                  document.body.removeChild(ta);
                }
                setLinkCopied(true);
                setTimeout(() => setLinkCopied(false), 2500);
              }}
            >
              {linkCopied ? "✅ Copied!" : "🔗 Copy link"}
            </button>
            <a className="vs-btn vs-btn-ghost" href={`/${pendingPage}`}>
              View page →
            </a>
          </div>
          {/* Sign-in code, offered right after the on-chain publish
              completes: the owner can now sign in and post without the
              wallet. Content updates stay wallet-only. autoIssue mints
              the code once here and shows it once (rotating when one
              already exists — the screen says it replaces the old code),
              instead of a second, separate code step. */}
          <SigninCodeCard username={pendingPage} autoIssue />
        </div>
      )}

      {txHash && (
        <div className="vb-tx">
          <span className="vs-label">Transaction</span>
          <a
            className="vs-mono vb-tx-link"
            href={`${chain.blockExplorer}/transaction/${txHash}`}
            target="_blank"
            rel="noreferrer"
          >
            {truncMiddle(txHash, 10, 8)} <IconExternal size={14} />
          </a>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Builder page — stepped flow (2026-10-18, Brandon: "don't try to force
   every section on 1 page"). One step per screen instead of the old
   three-tab cram: the visitor first picks a path (self-serve vs AI),
   then walks a short sequence with Back / Continue. AI agents get
   their own door (the MCP server) instead of the human screens.      */

/** Which build path the visitor chose. */
type BuilderPath = "undecided" | "self" | "ai";
/** Self-serve path steps: template → customize → preview → wallet → publish. */
type SelfStep = "template" | "customize" | "preview" | "wallet" | "publish";
/** AI path steps: chat → review the draft → publish. */
type AiStep = "chat" | "review" | "publish";

const SELF_STEPS: SelfStep[] = ["template", "customize", "preview", "wallet", "publish"];
const AI_STEPS: AiStep[] = ["chat", "review", "publish"];

const SELF_STEP_LABELS: Record<SelfStep, string> = {
  template: "Pick a template",
  customize: "Make it yours",
  preview: "Preview",
  wallet: "Keep your name",
  publish: "Publish",
};
const AI_STEP_LABELS: Record<AiStep, string> = {
  chat: "Describe it",
  review: "Review",
  publish: "Publish",
};

/* ---------------------------------------------------------------- */
/* Stepped-flow screens (2026-10-18): one step per screen.           */
/* ---------------------------------------------------------------- */

/** First screen: the two-path choice + the AI-agent door. */
function PathChoice({ onPick }: { onPick: (p: BuilderPath) => void }) {
  return (
    <div className="vb-pathchoice">
      <h1 className="vb-pathchoice-title">How do you want to build?</h1>
      <p className="vb-pathchoice-lede">
        Two ways to build — same finish line: a blockpage that&apos;s yours.
      </p>
      <p className="vb-pathchoice-cost">
        Building is free — your draft saves on this device as you go.
        Publishing is free too: sign in with a code (no wallet, no gas) and
        <code>/your-name</code> is yours, marked not on-chain yet. Connect a
        wallet when you want the unlock — name claimed on Hedera, directory
        listing, and earning (you keep 98% of what settles to your page).
      </p>
      <div className="vb-path-cards">
        <button type="button" className="vb-path-card" onClick={() => onPick("self")}>
          <span className="vb-path-emoji" aria-hidden="true">
            <IconGrid size={30} />
          </span>
          <strong>Build it myself</strong>
          <span>Free — pick a template, add your blocks, make it yours.</span>
        </button>
        <button type="button" className="vb-path-card" onClick={() => onPick("ai")}>
          <span className="vb-path-emoji" aria-hidden="true">
            <IconSpark size={30} />
          </span>
          <strong>Help me build it</strong>
          <span>AI-assisted — describe your page, review the draft, publish.</span>
        </button>
      </div>
      <a className="vb-path-agent" href="/mcp">
        I&apos;m an AI agent → build with the MCP server
      </a>
    </div>
  );
}

/** Progress rail for the stepped flow — steps are freely navigable. */
function StepProgress({
  path,
  selfStep,
  aiStep,
  onSelfStep,
  onAiStep,
  onRestart,
}: {
  path: BuilderPath;
  selfStep: SelfStep;
  aiStep: AiStep;
  onSelfStep: (s: SelfStep) => void;
  onAiStep: (s: AiStep) => void;
  onRestart: () => void;
}) {
  const steps: string[] = path === "self" ? SELF_STEPS : AI_STEPS;
  const labels: Record<string, string> = path === "self" ? SELF_STEP_LABELS : AI_STEP_LABELS;
  const current: string = path === "self" ? selfStep : aiStep;
  const go = (s: string) => {
    if (path === "self") onSelfStep(s as SelfStep);
    else onAiStep(s as AiStep);
  };
  return (
    <nav className="vb-progress" aria-label="Build progress">
      <button type="button" className="vb-progress-restart" onClick={onRestart}>
        ← Start over
      </button>
      <ol>
        {steps.map((s, i) => (
          <li key={s} className={s === current ? "is-current" : ""} aria-current={s === current ? "step" : undefined}>
            <button type="button" onClick={() => go(s)}>
              <span className="vb-progress-num">{i + 1}</span> {labels[s]}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Back / Continue footer used by every step. */
function StepNav({
  onBack,
  onNext,
  nextLabel = "Continue",
  backLabel = "Back",
  nextDisabled = false,
  hideNext = false,
}: {
  onBack: () => void;
  onNext?: () => void;
  nextLabel?: string;
  backLabel?: string;
  nextDisabled?: boolean;
  hideNext?: boolean;
}) {
  return (
    <div className="vb-stepnav">
      <button type="button" className="vs-btn vs-btn-ghost" onClick={onBack}>
        {backLabel}
      </button>
      {!hideNext && onNext && (
        <button
          type="button"
          className="vs-btn vs-btn-primary"
          onClick={onNext}
          disabled={nextDisabled}
        >
          {nextLabel}
        </button>
      )}
    </div>
  );
}

/** Sign-in step (renamed/ungated Dec 11 2026): keep your name before
    publish. Free code sign-in is first-class; a wallet is the unlock
    (directory + payments), never the gate. Continue is never disabled
    here — PublishPanel states plainly what each path needs. */
function WalletStep({
  account,
  freeUsername,
  onBack,
  onNext,
}: {
  account: string | null | undefined;
  freeUsername: string | null;
  onBack: () => void;
  onNext: () => void;
}) {
  return (
    <div className="vb-step">
      <div className="vb-step-head">
        <h2 className="vb-step-title">Keep your name</h2>
        <p className="vb-step-lede">
          Sign in so the name is yours when you publish. Free account first:
          pick a name, get a sign-in code, no wallet and no gas — your page
          publishes free, marked not on-chain yet. A wallet is the unlock:
          it claims the name on Hedera (tiny network fee, well under a
          dollar), puts you in the directory, and lets you earn — you keep
          98% of what settles to your page.
        </p>
      </div>
      <div className="vb-wallet-card vs-card">
        {freeUsername ? (
          <p className="vb-wallet-ok">
            <span aria-hidden="true">✅</span> Signed in free as{" "}
            <code>/{freeUsername}</code> — publish free on the next step, or
            connect a wallet there to claim on-chain.
          </p>
        ) : account ? (
          <p className="vb-wallet-ok">
            <span aria-hidden="true">✅</span> Wallet connected: <code>{account}</code>
          </p>
        ) : (
          <>
            <SignInButton variant="free" />
            <p className="vs-hint">
              Save your sign-in code like a password — it is shown once.
              New to crypto? <a href="/new-to-web3">Start here →</a>
            </p>
          </>
        )}
      </div>
      <StepNav onBack={onBack} onNext={onNext} nextLabel="Continue to publish" />
    </div>
  );
}

function BuilderInner() {
  const chain = getActiveChain();
  const { account } = useWallet();
  // Brand pass PORT-B: the only i18n in this component — the header chrome.
  const { t } = useLanguage();
  // No wallet session required to design: preview mode lets anyone build and
  // preview. The publish flow asks for the wallet signature when it matters.
  const { isAuthenticated, token, codeUsername, passkeyUsername } = useSession();
  const [templateId, setTemplateId] = useState<string>(
    () => readBuilderAutosave()?.templateId ?? TEMPLATES[0].id,
  );
  const [page, setPage] = useState<VoicescapePage>(() => {
    const saved = readBuilderAutosave()?.page;
    return saved
      ? (JSON.parse(JSON.stringify(saved)) as VoicescapePage)
      : (JSON.parse(JSON.stringify(TEMPLATES[0].page)) as VoicescapePage);
  });
  const [addType, setAddType] = useState<BlockType>("bio");
  // Stepped flow (2026-10-18): path first, then one step per screen.
  // Restored from autosave so a killed tab resumes mid-flow.
  const [path, setPath] = useState<BuilderPath>(() => readBuilderAutosave()?.path ?? "undecided");
  const [selfStep, setSelfStep] = useState<SelfStep>("template");
  const [aiStep, setAiStep] = useState<AiStep>("chat");
  // One-tap "Remix with AI": the customize step hands the AI chat a
  // prefilled restyle prompt; VibecodeChat auto-sends it on mount.
  const [remixPrompt, setRemixPrompt] = useState<string | null>(null);

  // Voice mic handoff: the dapp mic's "Help me build it" chip dispatches
  // vs:open-builder-ai — jump to the AI path's chat step and bring the
  // voice section into view. Decoupled by event so the mic never
  // imports the builder's step state.
  useEffect(() => {
    const openAi = () => {
      setPath("ai");
      setAiStep("chat");
      // The voice section mounts after the step switch — scroll once it's there.
      setTimeout(() => {
        document.querySelector(".vb-voice-sec")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 150);
    };
    window.addEventListener("vs:open-builder-ai", openAi);
    return () => window.removeEventListener("vs:open-builder-ai", openAi);
  }, []);

  // Internal usage telemetry (founder eyes only): when the user reaches
  // the Publish step, snapshot the draft page so the founder dashboard can
  // render exactly what their preview looked like. Anonymous — no wallet,
  // IP, or username attached. Once per visit to the step.
  const previewSentRef = useRef(false);
  const atPublishStep =
    (path === "self" && selfStep === "publish") || (path === "ai" && aiStep === "publish");
  useEffect(() => {
    if (!atPublishStep) {
      previewSentRef.current = false;
      return;
    }
    if (previewSentRef.current) return;
    previewSentRef.current = true;
    // Privacy: the snapshot must stay anonymous per the comment above —
    // strip the username before sending. The dashboard renders the design;
    // the chosen name isn't needed for that.
    const { username: _anonymous, ...previewPage } = page;
    recordUsageEvent("builder.preview", undefined, previewPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atPublishStep]);
  const [aiDraft, setAiDraft] = useState<AiDraft | null>(null);

  // Name-first claim (2026-09-28): the blockpage name is picked in step 1,
  // before any wallet connects. The wallet-derived name (or a remembered
  // vanity name) only auto-fills while the visitor hasn't typed their own —
  // connecting a wallet never clobbers a chosen name.
  const [username, setUsernameRaw] = useState(() => readBuilderAutosave()?.username ?? "");
  const nameTouchedRef = useRef(false);
  // A username restored from autosave counts as user-chosen — the wallet
  // auto-fill must never clobber it.
  useEffect(() => {
    if (username) nameTouchedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // B5: debounced autosave — a killed tab never loses canvas work.
  // Local-only, never publishes. Stopped + cleared on successful publish.
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveStopped = useRef(false);
  useEffect(() => {
    if (autosaveStopped.current) return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      try {
        const payload: BuilderAutosave = { v: 1, savedAt: Date.now(), templateId, username, page, path };
        localStorage.setItem(BUILDER_AUTOSAVE_KEY, JSON.stringify(payload));
        setDraftSavedAt(Date.now());
      } catch {
        /* storage unavailable — builder works, just no autosave */
      }
    }, 1000);
    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    };
  }, [page, templateId, username, path]);
  const setUsername = useCallback((v: string) => {
    nameTouchedRef.current = true;
    setUsernameRaw(v);
  }, []);
  const usernameTrimmed = username.trim().toLowerCase();
  const usernameValid = isValidUsername(usernameTrimmed);
  const nameAvailability = useUsernameAvailability(usernameTrimmed, account, codeUsername ?? passkeyUsername);

  // Human-first claim flow (Brandon 2026-09-27): no-wallet visitors get a
  // 3-step tutorial; the wallet connect is framed as "make it yours".
  const TUTORIAL_DISMISS_KEY = "vs-builder-tutorial-dismissed";
  const [tutorialDismissed, setTutorialDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TUTORIAL_DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  // "It's yours now" flash: fires once when an anonymous builder visitor
  // completes the wallet sign-in (the claim moment).
  const [claimedFlash, setClaimedFlash] = useState(false);
  // Builder-simplify (2026-09-28, Brandon: "Do all"): slim "have Buddy build
  // it" banner under the header — 1 HBAR, human reviews before publish.
  // Dismissable; the choice persists per browser.
  const BUDDY_BANNER_DISMISS_KEY = "vs-buddy-banner-dismissed";
  const [buddyBannerDismissed, setBuddyBannerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(BUDDY_BANNER_DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const wasAuthenticated = useRef(isAuthenticated);
  useEffect(() => {
    if (isAuthenticated && !wasAuthenticated.current) {
      setClaimedFlash(true);
      const t = setTimeout(() => setClaimedFlash(false), 9000);
      wasAuthenticated.current = true;
      return () => clearTimeout(t);
    }
    wasAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);

  // Funnel telemetry: the builder was opened. Once per mount — aggregate
  // counter only, never throws, never blocks the builder.
  const builderOpenedFired = useRef(false);
  useEffect(() => {
    if (builderOpenedFired.current) return;
    builderOpenedFired.current = true;
    recordConversionEvent("builder_opened");
  }, []);

  // Liaison slice-1: the wallet-bound premade blockpage Danny built for this
  // user. Fetched with their session — invisible to every other wallet.
  const [liaisonDraftMeta, setLiaisonDraftMeta] = useState<{
    draftId: string;
    usernameHint: string | null;
    templateId: string;
  } | null>(null);
  const [liaisonDraftId, setLiaisonDraftId] = useState<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated) {
      setLiaisonDraftMeta(null);
      return;
    }
    const t = token();
    if (!t) return;
    let live = true;
    fetchWithTimeout("/api/liaison/draft", 10_000, {
      headers: { "x-vs-session": t },
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const d = j?.draft;
        if (live && d && typeof d.draftId === "string") {
          setLiaisonDraftMeta({
            draftId: d.draftId,
            usernameHint: typeof d.usernameHint === "string" ? d.usernameHint : null,
            templateId: typeof d.templateId === "string" ? d.templateId : "",
          });
        }
      })
      .catch(() => {
        /* No draft (or offline) — the "Made for you" card simply stays hidden. */
      });
    return () => {
      live = false;
    };
  }, [isAuthenticated, token]);

  /** Load the liaison draft into the canvas. The page becomes
      liaison-assisted: PublishPanel keeps the server-issued draft typing
      (human drafts publish as human pages only). */
  const pickLiaisonDraft = async () => {
    const t = token();
    if (!t) return;
    try {
      const res = await fetchWithTimeout("/api/liaison/draft", 10_000, {
        headers: { "x-vs-session": t },
        cache: "no-store",
      });
      if (!res.ok) return;
      const j = await res.json();
      const d = j?.draft;
      if (!d?.pageJson || !isValidPage(d.pageJson)) return;
      // The server issues the draft's typing. Human drafts stay human
      // (belt and suspenders client-side); agent drafts keep their
      // operator disclosure.
      const fresh = JSON.parse(JSON.stringify(d.pageJson)) as VoicescapePage;
      const draftIsAgent = fresh.ownerType === "agent";
      if (!draftIsAgent) fresh.ownerType = "human";
      const tmpl = TEMPLATES.find((x) => x.id === d.templateId);
      if (tmpl) setTemplateId(tmpl.id);
      setLiaisonDraftId(typeof d.draftId === "string" ? d.draftId : "liaison");
      setDraftOwnerType(draftIsAgent ? "agent" : "human");
      if (typeof d.usernameHint === "string" && d.usernameHint) {
        setDraftVanity(d.usernameHint);
      }
      setAiDraft(null);
      setPage(fresh);
      setPath("self");
      setSelfStep("customize");
    } catch {
      /* keep the current canvas on failure */
    }
  };

  const template: Template = useMemo(
    () => TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0],
    [templateId],
  );

  // Any manual edit invalidates a pending AI draft so the preview never lies.
  // Funnel telemetry: the first manual edit per mount — "they didn't just
  // look, they built something." Aggregate counter only, never throws.
  const builderEditedFired = useRef(false);
  const editPage = (next: VoicescapePage | ((p: VoicescapePage) => VoicescapePage)) => {
    if (!builderEditedFired.current) {
      builderEditedFired.current = true;
      recordConversionEvent("builder_edited");
    }
    setAiDraft(null);
    setPage(next);
  };

  const pickTemplate = (t: Template) => {
    setTemplateId(t.id);
    // A different template means the canvas is no longer the liaison's
    // draft — drop the liaison-assisted publish assertion.
    setLiaisonDraftId(null);
    // Deep-clone so edits don't mutate the template definition.
    const fresh = JSON.parse(JSON.stringify(t.page)) as VoicescapePage;
    // Generative templates (2026-10-18): every pick mints a fresh seeded
    // variant of the template's design system — no two blockpages look
    // identical from the same template. The variant rides in theme.variant
    // so it autosaves and publishes with the page.
    const seed = Math.floor(Math.random() * 2 ** 31);
    fresh.theme = {
      ...fresh.theme,
      variant: createThemeVariant(fresh.theme, getTemplateDesign(t), seed),
    };
    editPage(fresh);
  };

  // Free re-roll: a new unique variant of the current template, no AI
  // involved and no cost. Used by the "Surprise me" button in customize.
  const rerollVariant = () => {
    const t = TEMPLATES.find((x) => x.id === templateId);
    if (!t) return;
    const seed = Math.floor(Math.random() * 2 ** 31);
    const variant = createThemeVariant(t.page.theme, getTemplateDesign(t), seed);
    editPage((p) => ({ ...p, theme: { ...p.theme, variant } }));
    recordUsageEvent("builder.variant_reroll");
  };

  // Intelligent remix (2026-10-18): one tap hands the AI chat a prefilled
  // restyle prompt drawn from the page's own content/links. It goes
  // through the normal Vibecode flow — same 25¢/edit economics, wallet
  // pays, the human reviews everything before anything applies.
  const remixWithAi = () => {
    const links = socialsUrls(page).slice(0, 6);
    const prompt =
      "Give my blockpage a bespoke, one-of-a-kind visual restyle — new theme, new energy, unmistakably mine. " +
      (links.length > 0
        ? `Draw inspiration from my links: ${links.join(", ")}. `
        : "") +
      "Keep all my blocks and content exactly as they are; change only the design.";
    setRemixPrompt(prompt);
    setPath("ai");
    setAiStep("chat");
  };

  // Buddy draft: if the visitor tapped "Open in Builder" in the Buddy chat,
  // load their complete Buddy-built page. Consumed once — the draft is
  // cleared from localStorage on read. Runs before the onboarding effect so
  // an explicit Buddy handoff wins over onboarding pre-fill.
  const buddyDraftApplied = useRef(false);
  useEffect(() => {
    const draft = consumeBuddyDraft();
    if (!draft) return;
    buddyDraftApplied.current = true;
    // Deep-clone so edits don't mutate the parsed draft object.
    editPage(JSON.parse(JSON.stringify(draft)) as VoicescapePage);
    setDraftOwnerType("human");
    // Offer the draft's username as the vanity claim in the PublishPanel.
    if (typeof draft.username === "string" && isValidUsername(draft.username)) {
      setDraftVanity(draft.username.toLowerCase());
    }
    // "Publish page" from the chat widget: open the builder on its Publish
    // step so the visitor signs and publishes through the existing flow.
    // A Buddy draft is AI-assisted work, so it lands on the AI path.
    if (consumeBuddyPublishIntent()) {
      setPath("ai");
      setAiStep("publish");
    }
    // Internal usage telemetry (founder eyes only): builder opened.
    recordUsageEvent("builder.open");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep link: /builder?tab=publish selects the Publish step (used after a
  // Buddy draft handoff when the widget goes straight to publishing).
  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).get("tab") === "publish") {
        setPath("ai");
        setAiStep("publish");
      }
    } catch {
      /* URL unavailable — keep the default tab */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Onboarding draft: if the user just completed the guided onboarding,
  // pre-fill the builder with their template + identity fields. Consumed
  // once — the draft is cleared from localStorage on read.
  const [draftOwnerType, setDraftOwnerType] = useState<"human" | "agent" | null>(null);
  // A ?draft= link can also suggest a custom page name (its username), which
  // the PublishPanel offers as the vanity claim.
  const [draftVanity, setDraftVanity] = useState<string | null>(null);
  // ?draft=<name> deep-link: load a pre-built page draft from /drafts/<name>.json.
  const searchParams = useSearchParams();
  const [urlDraft, setUrlDraft] = useState<{ name: string; ok: boolean; error?: string } | null>(null);
  useEffect(() => {
    if (buddyDraftApplied.current) return; // Buddy handoff already won.
    const draft = consumeOnboardDraft();
    if (!draft) return;
    const t = TEMPLATES.find((x) => x.id === draft.templateId);
    if (t) {
      setTemplateId(t.id);
      const fresh = JSON.parse(JSON.stringify(t.page)) as VoicescapePage;
      fresh.blocks = fresh.blocks.map((b) => {
        if (b.type === "hero") {
          return {
            ...b,
            title: draft.displayName || b.title,
            subtitle: draft.heroTitle || b.subtitle,
          };
        }
        if (b.type === "bio" && draft.bio) {
          return { ...b, text: draft.bio };
        }
        return b;
      });
      // Pre-fill username from display name (slugified) if it looks valid.
      const slug = draft.displayName
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 24);
      if (/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/.test(slug)) {
        fresh.username = slug;
      }
      // Quick-build (2026-09-29): pre-fill the socials block from the
      // onboarding sheet's pasted links (pure helper — see lib/quickbuild).
      const withSocials = applyOnboardSocials(fresh, draft.socials);
      setPage(withSocials);
    }
    setDraftOwnerType(draft.ownerType === 1 ? "agent" : "human");
  }, []);

  // ?draft=<name> deep-link: load a pre-built page draft from /drafts/<name>.json
  // and validate it with isValidPage() before applying. Declared after the
  // onboarding-draft effect so an explicit shared link wins when both exist.
  useEffect(() => {
    const raw = searchParams.get("draft");
    if (raw == null || raw === "") return;
    const name = sanitizeDraftName(raw);
    if (!name) {
      setUrlDraft({ name: raw, ok: false, error: "Invalid draft name." });
      return;
    }
    let live = true;
    fetchWithTimeout(draftFileUrl(name), 15_000)
      .then((r) => {
        if (!r.ok) throw new Error("not found");
        return r.json();
      })
      .then((data: unknown) => {
        if (!live) return;
        if (!isValidPage(data)) {
          setUrlDraft({ name, ok: false, error: `Draft "${name}" is not a valid page.` });
          return;
        }
        editPage(JSON.parse(JSON.stringify(data)) as VoicescapePage);
        setDraftOwnerType(data.ownerType === "agent" ? "agent" : "human");
        // A draft can suggest a custom page name via its username — offered
        // as the vanity claim in the PublishPanel (the wallet-derived name
        // is always the default). Brandon's draft carries "0xcreator".
        const draftUsername = (data as VoicescapePage).username;
        if (typeof draftUsername === "string" && isValidUsername(draftUsername)) {
          setDraftVanity(draftUsername.toLowerCase());
        }
        // If the draft names its source template, sync the template picker so
        // it doesn't show a stale selection (tapping a template replaces the
        // whole page, including the draft's pre-filled username).
        const draftTemplateId = (data as { templateId?: unknown }).templateId;
        if (
          typeof draftTemplateId === "string" &&
          TEMPLATES.some((t) => t.id === draftTemplateId)
        ) {
          setTemplateId(draftTemplateId);
        }
        setUrlDraft({ name, ok: true });
      })
      .catch(() => {
        if (live) setUrlDraft({ name, ok: false, error: `Could not load draft "${name}".` });
      });
    return () => {
      live = false;
    };
    // Mount-only: the draft param is read once, like the onboarding draft above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?ownerType=agent deep-link: the "Onboard your agent" CTAs across the
  // agents pages land here. Pre-select the agent storefront template and
  // agent mode in the publish panel so onboarding is one flow, not docs.
  useEffect(() => {
    if (searchParams.get("ownerType") !== "agent") return;
    const t = TEMPLATES.find((x) => x.id === "agent-storefront");
    if (t) {
      setTemplateId(t.id);
      editPage(JSON.parse(JSON.stringify(t.page)) as VoicescapePage);
    }
    setDraftOwnerType("agent");
    // Mount-only: the param is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?create=nft deep-link: the Voicescape NFT Builder shop page (/nfts)
  // links here. Skip the generic page-building flow entirely — land on the
  // Publish step, where the NFT drop creator lives at the top. A visitor
  // without a page yet sees the creator's own "set your username first"
  // guidance instead of a blank canvas, and the Publish panel below it is
  // the way to claim that page. One-shot: later step navigation is the
  // user's own, and it never fires alongside the ?draft= / ?ownerType=
  // flows (those params are absent on the shop link).
  const nftDeepLinkApplied = useRef(false);
  useEffect(() => {
    if (nftDeepLinkApplied.current) return;
    if (searchParams.get("create") !== "nft") return;
    nftDeepLinkApplied.current = true;
    setPath("self");
    setSelfStep("publish");
    // Mount-only: the param is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the wallet's published page for editing: when the connected wallet
  // owns a registered page on-chain and no draft is pending (no ?draft= link,
  // no just-completed onboarding draft), hydrate the editor with the
  // published page JSON from IPFS (via /api/resolve). Republishing then
  // calls updatePage on-chain — never a duplicate registration. Runs once
  // the wallet account is known; fails open (blank template stays editable).
  const [loadedPublished, setLoadedPublished] = useState(false);
  const [publishedUsername, setPublishedUsername] = useState<string | null>(null);
  // Published-page load state for the owner banner (Dec 9 2026, Brandon's
  // phone): while the wallet's page is being looked up the banner must say
  // so — never the "isn't yours yet" new-page pitch for a wallet that owns
  // a registered page. "none" = wallet owns no page (genuine new visitor).
  // "failed" keeps the builder usable (fail-open) with an honest retry.
  const [publishedLoad, setPublishedLoad] = useState<
    "idle" | "loading" | "loaded" | "failed" | "none"
  >("idle");
  const [publishedLoadNonce, setPublishedLoadNonce] = useState(0);
  const retryPublishedLoad = () => {
    setPublishedLoad("loading");
    setPublishedLoadNonce((n) => n + 1);
  };
  useEffect(() => {
    if (!account) return;
    if (searchParams.get("draft")) return; // explicit shared link wins
    if (searchParams.get("ownerType") === "agent") return; // agent onboarding wins
    try {
      if (localStorage.getItem(ONBOARD_DRAFT_KEY)) return; // onboarding draft wins
    } catch {
      /* storage unavailable — fall through to the on-chain check */
    }
    setPublishedLoad("loading");
    let live = true;
    (async () => {
      try {
        const username = await fetchRegisteredUsername(account);
        if (!live) return;
        if (!username) {
          setPublishedLoad("none");
          return;
        }
        const res = await fetchWithTimeout(
          `/api/resolve?username=${encodeURIComponent(username)}`,
          10_000,
          { cache: "no-store" },
        );
        if (!live) return;
        if (!res.ok) {
          setPublishedLoad("failed");
          return;
        }
        const data = (await res.json()) as { ipfsHash?: unknown };
        if (!live) return;
        if (typeof data?.ipfsHash !== "string" || !data.ipfsHash) {
          setPublishedLoad("failed");
          return;
        }
        const pageJson = JSON.parse(await fetchPageJson(data.ipfsHash)) as unknown;
        if (!live) return;
        if (!isValidPage(pageJson)) {
          setPublishedLoad("failed");
          return;
        }
        const loaded = JSON.parse(JSON.stringify(pageJson)) as VoicescapePage;
        editPage(loaded);
        setDraftOwnerType(loaded.ownerType === "agent" ? "agent" : "human");
        if (isValidUsername(loaded.username)) {
          setPublishedUsername(loaded.username.toLowerCase());
        }
        setLoadedPublished(true);
        setPublishedLoad("loaded");
        // Owner landing: the loaded page already has its design — jump
        // straight to editing it. The path choice + template step would
        // make the owner start over, and picking a template replaces the
        // loaded page outright.
        if (path === "undecided") {
          setPath("self");
          setSelfStep("customize");
        }
      } catch {
        // Fail open: the blank template stays editable — but say so, so
        // the owner knows the load failed instead of seeing new-page copy.
        if (live) setPublishedLoad("failed");
      }
    })();
    return () => {
      live = false;
    };
    // Runs when the wallet account becomes known, or on an explicit retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, publishedLoadNonce]);

  // Name auto-fill (name-first, 2026-09-28): draft suggestions (?draft=
  // link, Buddy handoff, or this wallet's already-published name) win until
  // the visitor types their own name; then the remembered vanity name or
  // the wallet-derived name fills in. A typed name is never clobbered.
  useEffect(() => {
    if (nameTouchedRef.current) return;
    if (draftVanity && isValidUsername(draftVanity)) {
      setUsernameRaw(draftVanity);
      return;
    }
    if (publishedUsername && isValidUsername(publishedUsername)) {
      setUsernameRaw(publishedUsername);
      return;
    }
    if (!account) return;
    const stored = getVanityName(account);
    if (stored) {
      setUsernameRaw(stored);
      return;
    }
    const derived = deriveUsername(account) ?? deriveUsernameFromEvm(account);
    if (derived) setUsernameRaw(derived);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, draftVanity, publishedUsername]);

  const updateTheme = (key: keyof VoicescapePage["theme"], value: string) =>
    editPage((p) => ({ ...p, theme: { ...p.theme, [key]: value } }));

  // Apply calls onPageUpdate(pending); Discard drops the draft.
  const applyDraft = () => {
    if (!aiDraft) return;
    const pending = aiDraft.page;
    setAiDraft(null);
    setPage(pending);
  };
  const discardDraft = () => setAiDraft(null);

  return (
    <div className="vb-shell">
      {/* Header */}
      <header className="vb-header">
        <Link href="/" className="vb-logo-link" aria-label="Voicescape home">
          <Logo size={30} withWordmark />
        </Link>
        {draftSavedAt && (
          <span
            className="vs-chip"
            title={`Draft auto-saved ${new Date(draftSavedAt).toLocaleTimeString()} — safe to switch apps; your work is stored in this browser only and never published automatically.`}
          >
            <IconCheck size={14} />
            <span className="vb-draft-chip-full">Draft saved</span>
            <span className="vb-draft-chip-short">Saved</span>
          </span>
        )}
        {urlDraft?.ok && (
          <span
            className="vs-chip vb-draft-chip"
            title={`Pre-built draft "${urlDraft.name}" loaded — review it and publish when ready.`}
          >
            <IconCheck size={14} />
            <span className="vb-draft-chip-full">Draft loaded: {urlDraft.name}</span>
            <span className="vb-draft-chip-short">Draft</span>
          </span>
        )}
        {loadedPublished && (
          <span
            className="vs-chip vb-draft-chip"
            title="Your published page loaded from the network — edit it and republish to update it on-chain."
          >
            <IconCheck size={14} />
            <span className="vb-draft-chip-full">Published page loaded — edit & republish to update</span>
            <span className="vb-draft-chip-short">Published</span>
          </span>
        )}
        {urlDraft && !urlDraft.ok && (
          <span className="vs-chip vb-draft-chip is-error" title={urlDraft.error}>
            <IconClose size={14} />
            <span className="vb-draft-chip-full">{urlDraft.error}</span>
            <span className="vb-draft-chip-short">Draft error</span>
          </span>
        )}
        <div className="vb-header-spacer" />
        <span className="vs-chip">
          <IconBolt size={14} /> {chain.label}
        </span>
      </header>

      {/* Brand pass PORT-B: the mock's header chrome (eyebrow + title +
          lede) replaces the old "Blockpage Builder" toolbar title. It sits
          below the sticky toolbar so the 64px sticky offsets stay exact. */}
      <div className="vb-brand">
        <span className="vs-eyebrow">{t("builder.brandEyebrow")}</span>
        <h1 className="vb-brand-title">{t("builder.brandTitle")}</h1>
        <p className="vb-brand-lede">{t("builder.brandLede")}</p>
      </div>

      {/* Builder-simplify (2026-09-28): don't want to DIY? Buddy builds the
          whole page for 1 HBAR — the human reviews before anything publishes.
          Opens the Buddy chat widget (tap "Build with me" there). */}
      {!buddyBannerDismissed && (
        <div className="vb-buddy-banner" role="note" aria-label="Have Buddy build it">
          <span className="vb-buddy-banner-icon" aria-hidden="true">🦎</span>
          <p className="vb-buddy-banner-text">
            <strong>Don&apos;t want to DIY?</strong> Describe your page to Buddy and
            he&apos;ll build it for <strong>1 HBAR</strong> — you review before anything
            publishes.
          </p>
          <button
            type="button"
            className="vs-btn vs-btn-primary vb-buddy-banner-cta"
            onClick={() => window.dispatchEvent(new CustomEvent("vs-open-buddy", { detail: { intent: "build" } }))}
          >
            Ask Buddy to build it
          </button>
          <button
            type="button"
            className="vb-buddy-banner-dismiss"
            aria-label="Dismiss"
            onClick={() => {
              try {
                localStorage.setItem(BUDDY_BANNER_DISMISS_KEY, "1");
              } catch {
                /* storage unavailable — dismiss for this visit only */
              }
              setBuddyBannerDismissed(true);
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Preview mode: anyone can describe + design + preview; the wallet
          connect is the claim ("make it yours"). Tutorials replace the old
          sign-in-first wall. Hidden on the AI path (2026-10-18): the
          voice-native Describe step carries its own inline wallet CTA —
          no stacked banners. */}
      {!isAuthenticated && !tutorialDismissed && path !== "ai" && (
        <div className="vb-tutorial" role="note" aria-label="How this works">
          <div className="vb-tutorial-steps">
            <div className="vb-tutorial-step">
              <span className="vb-tutorial-num">1</span>
              <div>
                <strong>Name it</strong>
                <span>Pick your blockpage name — see instantly if it&apos;s available.</span>
              </div>
            </div>
            <div className="vb-tutorial-step">
              <span className="vb-tutorial-num">2</span>
              <div>
                <strong>Preview it</strong>
                <span>See it live. Nothing publishes until you say so.</span>
              </div>
            </div>
            <div className="vb-tutorial-step">
              <span className="vb-tutorial-num">3</span>
              <div>
                <strong>Make it yours</strong>
                <span>Connect your wallet to claim it, then publish.</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            className="vb-quiet-link"
            onClick={() => {
              try {
                localStorage.setItem(TUTORIAL_DISMISS_KEY, "1");
              } catch {
                /* storage unavailable — dismiss for this visit only */
              }
              setTutorialDismissed(true);
            }}
          >
            Got it
          </button>
        </div>
      )}
      {/* Owner banner (Dec 9 2026, Brandon's phone): the "isn't yours yet"
          pitch must never show for a wallet that owns a registered page.
          While the lookup runs the banner says so; once the published page
          is loaded it says so; a failed load says so with a retry. The
          new-page pitch below only shows once we know the wallet owns
          nothing ("none") or no lookup ran ("idle"). */}
      {!isAuthenticated && path !== "ai" && publishedLoad === "loading" && (
        <div className="vb-preview-banner" role="note">
          <div className="vb-preview-banner-text">
            <strong>Loading your published page…</strong>{" "}
            <span>Checking whether this wallet already owns a blockpage — one moment.</span>
          </div>
          <SignInButton />
        </div>
      )}
      {!isAuthenticated && path !== "ai" && loadedPublished && (
        <div className="vb-preview-banner" role="note">
          <div className="vb-preview-banner-text">
            <strong>Your published page is loaded.</strong>{" "}
            <span>Edit it below, then sign in to publish your updates. Signing in costs nothing.</span>
          </div>
          <SignInButton />
        </div>
      )}
      {!isAuthenticated && path !== "ai" && publishedLoad === "failed" && (
        <div className="vb-preview-banner" role="note">
          <div className="vb-preview-banner-text">
            <strong>We couldn&apos;t load your published page.</strong>{" "}
            <span>Check your connection and try again — you can still design freely below.</span>
          </div>
          <button type="button" className="vs-btn vs-btn-ghost" onClick={retryPublishedLoad}>
            Try again
          </button>
          <SignInButton />
        </div>
      )}
      {!isAuthenticated &&
        path !== "ai" &&
        publishedLoad !== "loading" &&
        !loadedPublished &&
        publishedLoad !== "failed" && (
        <div className="vb-preview-banner" role="note">
          <div className="vb-preview-banner-text">
            <strong>Preview mode — this blockpage isn&apos;t yours yet.</strong>{" "}
            <span>Design it freely. Make it yours two ways: publish free with a code or passkey — no wallet, no gas —
              or connect your wallet and claim it on-chain. Signing in costs nothing. New to crypto?{" "}
              <a href="/new-to-web3" style={{ color: "var(--vs-soft-link)", textDecoration: "underline" }}>
                Start here →
              </a>
            </span>
          </div>
          <SignInButton />
        </div>
      )}
      {claimedFlash && (
        <div className="vb-claimed-note" role="status">
          <div className="vb-preview-banner-text">
            <strong>✅ It&apos;s yours now.</strong>{" "}
            <span>This blockpage is claimed to your wallet — publish when you&apos;re ready.</span>
          </div>
          <button type="button" className="vb-quiet-link" onClick={() => setClaimedFlash(false)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="vb-steps">
        {/* Stepped flow (2026-10-18, Brandon: "don't try to force every
            section on 1 page"): one step per screen. */}
        {path !== "undecided" && (
          <StepProgress
            path={path}
            selfStep={selfStep}
            aiStep={aiStep}
            onSelfStep={setSelfStep}
            onAiStep={setAiStep}
            onRestart={() => setPath("undecided")}
          />
        )}

        {path === "undecided" && <PathChoice onPick={setPath} />}

        {path === "self" && (
          <>
            {selfStep === "template" && (
              <div className="vb-step">
                <div className="vb-step-head">
                  <h2 className="vb-step-title">Pick a template</h2>
                  <p className="vb-step-lede">A starting point, not a copy — every pick mints a one-of-a-kind variant of the design.</p>
                </div>
            {loadedPublished && (
              <p className="vb-step-lede" role="note">
                Your published page is loaded — picking a template replaces it. Stay on Customize to keep your design.
              </p>
            )}
            <TemplatePicker
              activeId={templateId}
              onPick={pickTemplate}
              account={account}
              liaisonDraft={liaisonDraftMeta}
              onPickLiaisonDraft={pickLiaisonDraft}
              />
                <StepNav onBack={() => setPath("undecided")} onNext={() => setSelfStep("customize")} nextLabel="Continue" />
              </div>
            )}
            {selfStep === "customize" && (
              <div className="vb-step">
                <div className="vb-step-head">
                  <h2 className="vb-step-title">Make it yours</h2>
                  <p className="vb-step-lede">Name it, add your blocks, tune the theme. Nothing publishes until you say so.</p>
                </div>
              <>
                {/* Name-first (2026-09-28): the blockpage name is picked here in
                    step 1 — no wallet needed. Same shared state as publish. */}
                <UsernameField
                  username={username}
                  onChange={setUsername}
                  account={account}
                  availability={nameAvailability}
                  label="Your blockpage name"
                  hint="Pick it now — claim it on-chain when you publish. No wallet needed yet."
                />
                <ChecklistCard
                  nameDone={usernameValid && nameAvailability !== "taken"}
                  walletDone={!!account}
                  publishedDone={!!publishedUsername}
                />

                <div>
                  <div className="vb-panel-title">Blocks</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {page.blocks.map((block, i) => (
                      <BlockEditor
                        key={i}
                        block={block}
                        index={i}
                        onChange={(next) => editPage((p) => ({ ...p, blocks: setBlock(p.blocks, i, next) }))}
                        onRemove={() =>
                          editPage((p) => ({
                            ...p,
                            // Drop the profile-song ref if its music block is removed.
                            profileSong:
                              p.profileSong && p.profileSong.blockIndex === i
                                ? undefined
                                : p.profileSong &&
                                    p.profileSong.blockIndex > i
                                  ? { ...p.profileSong, blockIndex: p.profileSong.blockIndex - 1 }
                                  : p.profileSong,
                            blocks: p.blocks.filter((_, j) => j !== i),
                          }))
                        }
                        profileSong={page.profileSong}
                        onProfileSongChange={(ref) =>
                          editPage((p) => ({ ...p, profileSong: ref }))
                        }
                      />
                    ))}
                  </div>
                  <div className="vb-add-row">
                    <select
                      className="vs-input"
                      value={addType}
                      onChange={(e) => setAddType(e.target.value as BlockType)}
                      aria-label="Block type to add"
                    >
                      {PICKER_BLOCK_TYPES.filter(
                        // One "What I want next" field per page — hide it
                        // from the picker once the page already has one.
                        (bt) => bt !== "want-next" || !page.blocks.some((b) => b.type === "want-next"),
                      ).map((bt) => (
                        <option key={bt} value={bt}>
                          {PICKER_LABELS[bt] ?? bt}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="vs-btn vs-btn-primary"
                      onClick={() => {
                        if (addType === "want-next" && page.blocks.some((b) => b.type === "want-next")) {
                          return;
                        }
                        editPage((p) => ({ ...p, blocks: [...p.blocks, createDefaultBlock(addType, p.username)] }));
                        // Internal usage telemetry: block added (type only, no content).
                        recordUsageEvent("builder.block_add", { detail: addType });
                      }}
                    >
                      <IconPlus size={16} /> Add block
                    </button>
                  </div>
                  {addType === "socials" && (
                    <p className="vs-hint" style={{ marginTop: 6 }}>
                      Paste any link — social profiles get their platform icon automatically.
                    </p>
                  )}
                  {addType === "services" && (
                    <p className="vs-hint" style={{ marginTop: 6 }}>
                      Sell a service by the call: add a name, a price, and your service&apos;s web
                      address. Visitors tap “Pay per call” and pay per use from their wallet — you
                      keep 98% of every payment.
                    </p>
                  )}
                </div>

                {/* Quick-build audit (2026-09-29): theme sits below content —
                    first-timers style a page that exists, not a blank canvas. */}
                <ThemeEditor theme={page.theme} onChange={updateTheme} />
              </>
                <div className="vb-remix-row">
                  <button type="button" className="vs-btn vs-btn-ghost" onClick={rerollVariant}>
                    <span style={{ display: "inline-flex", verticalAlign: "-2px", marginRight: 4 }}>
                      <IconSpark size={16} />
                    </span>Surprise me — new unique look
                  </button>
                  <button type="button" className="vs-btn vs-btn-primary" onClick={remixWithAi}>
                    <IconSpark size={16} /> Remix with AI
                  </button>
                </div>
                <p className="vs-hint">Surprise me is free and instant. Remix with AI goes through the normal AI edit flow — your wallet pays per edit, you review everything first.</p>
                <StepNav onBack={() => setSelfStep("template")} onNext={() => setSelfStep("preview")} nextLabel="Continue" />
              </div>
            )}
            {selfStep === "preview" && (
              <div className="vb-step">
                <div className="vb-step-head">
                  <h2 className="vb-step-title">Preview</h2>
                  <p className="vb-step-lede">Exactly what visitors will see.</p>
                </div>
                <div className="vb-preview vb-preview-step" id="vb-preview">
                  <PageRenderer page={page} preview />
                </div>
                <StepNav onBack={() => setSelfStep("customize")} onNext={() => setSelfStep("wallet")} nextLabel="Continue" />
              </div>
            )}
            {selfStep === "wallet" && (
              <WalletStep
                account={account}
                freeUsername={codeUsername ?? passkeyUsername}
                onBack={() => setSelfStep("preview")}
                onNext={() => setSelfStep("publish")}
              />
            )}
            {selfStep === "publish" && (
              <div className="vb-step">
              <NftDropCreator
                username={username}
                onAttachGallery={(tokenId, title) =>
                  editPage({
                    ...page,
                    blocks: [...page.blocks, { type: "nftGallery", token_id: tokenId, title }],
                  })
                }
              />
              <PublishPanel
                page={page}
                onPageChange={(p) => editPage(p)}
                initialOwnerType={draftOwnerType ?? undefined}
                // Name-first: the shared name state (picked in step 1) flows
                // into publish; the wallet-derived default is applied in the
                // builder's auto-fill effect, not here.
                username={username}
                onUsernameChange={setUsername}
                availability={nameAvailability}
                liaisonAssisted={liaisonDraftId !== null}
                onPublished={() => {
                  // Stop the debounced autosave — the work is live.
                  autosaveStopped.current = true;
                  if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
                }}
              />
                <StepNav onBack={() => setSelfStep("wallet")} hideNext />
              </div>
            )}
          </>
        )}

        {path === "ai" && (
          <>
            {aiStep === "chat" && (
              <div className="vb-step vb-step-voiceflow">
                {/* Voice-native Describe (2026-10-18, Brandon: full-bleed):
                    the step head lives inside section 1 — the page is
                    exactly three full-width sections. */}
                <VibecodeChat
                  page={page}
                  draft={aiDraft}
                  onDraftChange={setAiDraft}
                  initialPrompt={remixPrompt}
                  onInitialPromptConsumed={() => setRemixPrompt(null)}
                />
                {aiDraft && (
                  <button type="button" className="vs-btn vs-btn-primary vb-review-cta" onClick={() => setAiStep("review")}>
                    Review changes →
                  </button>
                )}
                <StepNav onBack={() => setPath("undecided")} hideNext backLabel="← Back" />
              </div>
            )}
            {aiStep === "review" && (
              <div className="vb-step">
                {aiDraft ? (
                  <>
                    <div className="vb-draft-bar vs-glass" role="status">
                      <span className="vb-draft-bar-text">
                        <IconSpark size={16} /> Previewing AI changes
                      </span>
                      <div className="vb-draft-bar-actions">
                        <button type="button" className="vs-btn vs-btn-ghost" onClick={() => { discardDraft(); setAiStep("chat"); }}>
                          <IconClose size={14} /> Discard
                        </button>
                      </div>
                    </div>
                    <div className="vb-preview vb-preview-step">
                      <PageRenderer page={aiDraft.page} preview />
                    </div>
                    <StepNav onBack={() => setAiStep("chat")} onNext={() => { applyDraft(); setAiStep("publish"); }} nextLabel="Apply & continue" />
                  </>
                ) : (
                  <>
                    <p className="vs-hint">No draft to review yet — describe your page first.</p>
                    <StepNav onBack={() => setAiStep("chat")} hideNext />
                  </>
                )}
              </div>
            )}
            {aiStep === "publish" && (
              <div className="vb-step">
              <PublishPanel
                page={page}
                onPageChange={(p) => editPage(p)}
                initialOwnerType={draftOwnerType ?? undefined}
                // Name-first: the shared name state (picked in step 1) flows
                // into publish; the wallet-derived default is applied in the
                // builder's auto-fill effect, not here.
                username={username}
                onUsernameChange={setUsername}
                availability={nameAvailability}
                liaisonAssisted={liaisonDraftId !== null}
                onPublished={() => {
                  // Stop the debounced autosave — the work is live.
                  autosaveStopped.current = true;
                  if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
                }}
              />
                <StepNav onBack={() => setAiStep("chat")} hideNext />
              </div>
            )}
          </>
        )}
      </div>

      {/* Mobile only (≤960px, CSS-gated): the controls stack above the
          preview on phones, so this jump button takes the user straight to
          the live preview instead of editing blind. */}
      <button
        type="button"
        className="vb-preview-jump"
        onClick={() =>
          document.getElementById("vb-preview")?.scrollIntoView({ behavior: "smooth", block: "start" })
        }
        aria-label="Jump to live preview"
      >
        <IconChevronDown size={15} /> See preview
      </button>
    </div>
  );
}

export default function BuilderPage() {
  // No session gate: anyone can open the builder and preview their
  // blockpage. The wallet signature is requested at publish time.
  return (
    <Suspense
      fallback={
        <div className="vb-shell" style={{ padding: 32, color: "var(--vs-muted)" }}>
          Loading builder…
        </div>
      }
    >
      <BuilderInner />
    </Suspense>
  );
}
