/**
 * AgentChat — the unified Buddy widget (nav simplification Phase 4,
 * Dec 5 2026: the mic widget and the Buddy widget are ONE widget).
 *
 * One floating button, one conversation surface. Voice is an input
 * mode, not a separate widget: the panel's input row has a mic button
 * (Web Speech recognition + synthesis, transcript visible while
 * listening, spoken answers for voice-originated replies). Buddy
 * answers in both modes; navigate intents ("take me to Explore",
 * "find an agent who…") run from voice AND typed text through the
 * local deterministic router — never a backend round trip for a local
 * route change.
 *
 * Routing per message (after the local navigate check):
 *   - a Buddy flow is active (tweak/preview/build state, or an
 *     explicit Buddy chip/banner) → POST /api/agent/chat (unchanged:
 *     paywall metering, build jobs, drafts, proposals, dashboard).
 *   - on a blockpage otherwise → POST /api/page-voice with the page
 *     username: answers come from the page's live blocks (scroll to a
 *     block, open the tip box). The page-voice AI fallback there is
 *     unmetered, like the old mic.
 *   - everywhere else → Buddy.
 *
 * Mounted once in the root layout, inside RootProviders (it needs
 * LanguageProvider for the voice language). Never mounts on Town Hall
 * routes (own chat UI), /embed (no floating chrome in iframes),
 * /admin, /alexa-demo, short-link redirects, or inside a third-party
 * iframe. /builder stays mounted: the builder's "Ask Buddy" banner
 * opens this chat, and the panel's mic button never covers step
 * content the way the old floating mic did.
 *
 * Talks to POST /api/agent/chat. Degrades gracefully when the backend
 * is unavailable (503) or rate-limited (429).
 *
 * For owners of an AI agent blockpage the chat doubles as mission control:
 * a compact dashboard (live registration status, recent on-chain tips,
 * pending proposals) pinned above the thread. Agent proposals also arrive
 * as inline one-tap approval cards in the thread itself — the human never
 * leaves the chat. The human's ONLY action is the Approve tap: the tap
 * fires a signature request through their own wallet's DAppConnector
 * pairing, and the agent does everything after. Buddy itself never signs,
 * spends, or publishes — and no keys are ever handled here.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { IconBolt, IconClose, IconSpark, IconWallet } from "@/components/icons";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import type { Lang } from "@/lib/i18n/dictionaries";
import { useVoiceInput } from "./useVoiceInput";
import {
  CHAT_FAILED as FAILED,
  CHAT_RATE_LIMITED as RATE_LIMITED,
  CHAT_TIMED_OUT as TIMED_OUT,
  chatFailureMessage,
} from "@/lib/agent-chat-errors";
import { extractFindAgentQuery, matchNavigateIntent, type DappIntentId } from "@/lib/voice-intent";
import { SEASON_FACTS, formatSeasonEndDate, isSeasonActive } from "@/lib/season";
import { isBlockpageRoute } from "@/lib/nav-destinations";

/** Buddy's build-tool icons — custom SVG, no emoji (Lucide-style paths). */
function HammerSvg({ size = 22 }: { size?: number }) {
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
      style={{ verticalAlign: "-3px" }}
      aria-hidden="true"
    >
      <path d="M15 12l-8.5 8.5a2.12 2.12 0 1 1-3-3L12 9" />
      <path d="M17.64 15L22 10.64" />
      <path d="M20.91 11.7l-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91" />
    </svg>
  );
}

function PencilSvg({ size = 14 }: { size?: number }) {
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
      style={{ verticalAlign: "-3px" }}
      aria-hidden="true"
    >
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

function EyeSvg({ size = 14 }: { size?: number }) {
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
      style={{ verticalAlign: "-3px" }}
      aria-hidden="true"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** Mic / stop icons for the voice input button in the panel's input row
 * (same shapes the old docked mic used; voice is an input mode now). */
function MicSvg({ size = 18 }: { size?: number }) {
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

function StopSvg({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}
import { BUDDY_CELEBRATE_KEY } from "./OnboardingTrigger";
import { type VoicescapePage, isValidPage, normalizeBlockForRender } from "@/lib/schema";
import { extractPageDraft, stripPageDraft } from "@/lib/buddy-draft";
import BuddyDraftPreview from "./BuddyDraftPreview";
import PreviewErrorBoundary from "./PreviewErrorBoundary";
import BuddyPayButton from "./BuddyPayButton";
import BuddyActionCard from "./BuddyActionCard";
import BuddyDashboard from "./BuddyDashboard";
import { submitPreparedTx, type SubmitPreparedTxResult } from "@/lib/prepared-tx";
import { recordUsageEvent } from "@/lib/usage";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { startVisiblePoll } from "@/lib/visible-poll";
import { finalizeClaimPackage, ClaimLinkError } from "@/lib/claim-link";
import { finalizePageUpdate, PageUpdateError } from "@/lib/page-updates";
import { approveSignedPageUpdate } from "@/lib/signed-proposal-approve";
import type { AgentOverview } from "@/lib/server/agent-overview";
import type { PendingAction } from "@/lib/server/pending-actions";
import { BUDDY_PUBLISH_INTENT_KEY, saveBuddyDraft } from "./Onboarding";
import { restoreSession, SESSION_HEADER } from "@/lib/session-message";
import { SESSION_STORAGE_KEY } from "@/lib/session";
import {
  identityCssVars,
  identityPalette,
} from "@/lib/identity-palette";

/** Buddy's identity palette (sorting-colors UI): the assistant speaking
 *  in this chat is Blockpage Buddy, an AI agent — his messages carry his
 *  own deterministic agent-band palette, same colors everywhere Buddy
 *  appears. Computed once at module load (pure function). */
const BUDDY_PALETTE = identityPalette("buddy", "agent");
import { recordConversionEvent } from "@/lib/metrics";
import { TIP_PANEL_EVENT } from "@/lib/tip-currency";

/** Floating Buddy button: draggable so it never has to sit on top of
 *  content. Position (viewport left/top px) persists across visits. */
const FAB_SIZE = 56;
const FAB_DEFAULT_GAP = 18;
const FAB_POS_KEY = "vs-buddy-fab-pos";

type FabPos = { x: number; y: number };

function readFabPos(): FabPos | null {
  try {
    const raw = window.localStorage.getItem(FAB_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<FabPos>;
    if (typeof p.x === "number" && typeof p.y === "number") return { x: p.x, y: p.y };
  } catch {
    /* storage unavailable — fall back to the default corner */
  }
  return null;
}

function clampFabPos(x: number, y: number): FabPos {
  const maxX = Math.max(8, window.innerWidth - FAB_SIZE - 8);
  // Keep the FAB clear of the iPhone home indicator when dragged low.
  const maxY = Math.max(8, window.innerHeight - FAB_SIZE - 8 - safeAreaBottom());
  return {
    x: Math.min(Math.max(x, 8), maxX),
    y: Math.min(Math.max(y, 8), maxY),
  };
}

/**
 * iPhone home-indicator height, read from the real CSS env() value (not a
 * guess). Cached — the indicator height only changes with orientation.
 */
let cachedSafeBottom: number | null = null;
function safeAreaBottom(): number {
  if (cachedSafeBottom != null) return cachedSafeBottom;
  try {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;bottom:env(safe-area-inset-bottom);visibility:hidden;pointer-events:none;";
    document.body.appendChild(probe);
    cachedSafeBottom = parseFloat(getComputedStyle(probe).bottom) || 0;
    probe.remove();
  } catch {
    cachedSafeBottom = 0;
  }
  return cachedSafeBottom;
}
function resetSafeAreaCache() {
  cachedSafeBottom = null;
}

type Msg = {
  role: "user" | "assistant";
  content: string;
  failed?: boolean;
  fallback?: boolean;
  /** Set on the agent's proposal message: renders the inline one-tap approval card. */
  actionCard?: PendingAction;
};

/**
 * Onboarding: two short sequenced messages instead of one long monologue
 * (chatbot UX consensus: 1–2 short sentences, one invited response), with
 * quick-reply chips as the entry points. The read-only trust line ships
 * in the first message — Ada's no-human-pretense pattern for crypto trust.
 */
const GREETING_MSGS: Msg[] = [
  {
    role: "assistant",
    content:
      "Hey, welcome to Voicescape! 👋 I'm Buddy. I look things up on-chain for you — I never sign, spend, or publish, so your wallet stays yours.",
  },
  {
    role: "assistant",
    content: "Want the quick tour, or ready to build your page?",
  },
];
/** Greeting quick-reply chips: tapping one posts it as the user's message.
 *  Labels are plain text (the agent understands them); icons are SVG. */
const GREETING_CHIPS: { label: string; icon: "spark" | "bolt" | "wallet" }[] = [
  { label: "Quick tour", icon: "spark" },
  { label: "Build with me", icon: "bolt" },
  { label: "Check my wallet", icon: "wallet" },
];

/** Seasonal greeting chip (Christmas, Dec 6 2026): one extra chip while
 * the season is active, rendered only then. Tapping it posts its label
 * as the user's message, which the local navigate matcher routes to the
 * `christmas` intent — $0, no paywall hit, same as the other chips. It
 * dismisses after the first user turn like the rest. Copy is widget copy
 * (the base plan's copy=none covers homepage copy, not the widget). */
const SEASONAL_CHIP = { label: "What's new for Christmas?", icon: "spark" } as const;

function ChipIcon({ icon }: { icon: "spark" | "bolt" | "wallet" }) {
  const size = 14;
  if (icon === "spark") return <IconSpark size={size} />;
  if (icon === "bolt") return <IconBolt size={size} />;
  return <IconWallet size={size} />;
}

/** Assistant replies, rendered as styled markdown for a narrow chat bubble. */
function BuddyMarkdown({ content }: { content: string }) {
  return (
    <div className="buddy-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ node, ...props }) => <p style={{ margin: "0 0 8px" }} {...props} />,
          h1: ({ node, ...props }) => <h1 style={{ margin: "10px 0 6px", fontSize: 15 }} {...props} />,
          h2: ({ node, ...props }) => <h2 style={{ margin: "10px 0 6px", fontSize: 14.5 }} {...props} />,
          h3: ({ node, ...props }) => <h3 style={{ margin: "10px 0 6px", fontSize: 14 }} {...props} />,
          h4: ({ node, ...props }) => <h4 style={{ margin: "10px 0 6px", fontSize: 13.5 }} {...props} />,
          ul: ({ node, ...props }) => <ul style={{ margin: "0 0 8px", paddingLeft: 18 }} {...props} />,
          ol: ({ node, ...props }) => <ol style={{ margin: "0 0 8px", paddingLeft: 18 }} {...props} />,
          li: ({ node, ...props }) => <li style={{ margin: "2px 0" }} {...props} />,
          a: ({ node, ...props }) => (
            <a style={{ color: "#c4b5fd", textDecoration: "underline" }} target="_blank" rel="noreferrer" {...props} />
          ),
          code: ({ node, ...props }) => (
            <code
              style={{
                background: "rgba(255,255,255,0.12)",
                padding: "1px 5px",
                borderRadius: 5,
                fontSize: 12.5,
                fontFamily: "ui-monospace, monospace",
              }}
              {...props}
            />
          ),
          pre: ({ node, ...props }) => (
            <pre
              style={{
                background: "rgba(0,0,0,0.35)",
                padding: 10,
                borderRadius: 10,
                overflowX: "auto",
                fontSize: 12.5,
                margin: "0 0 8px",
              }}
              {...props}
            />
          ),
          blockquote: ({ node, ...props }) => (
            <blockquote
              style={{ borderLeft: "3px solid rgba(167,139,250,0.5)", paddingLeft: 10, margin: "0 0 8px", opacity: 0.92 }}
              {...props}
            />
          ),
          hr: ({ node, ...props }) => <hr style={{ borderColor: "rgba(255,255,255,0.15)", margin: "10px 0" }} {...props} />,
          table: ({ node, ...props }) => (
            <table style={{ width: "100%", borderCollapse: "collapse", margin: "0 0 8px", fontSize: 12.5 }} {...props} />
          ),
          th: ({ node, ...props }) => (
            <th style={{ border: "1px solid rgba(255,255,255,0.14)", padding: "4px 8px", textAlign: "left" }} {...props} />
          ),
          td: ({ node, ...props }) => (
            <td style={{ border: "1px solid rgba(255,255,255,0.14)", padding: "4px 8px" }} {...props} />
          ),
          img: ({ node, ...props }) => <img style={{ maxWidth: "100%", borderRadius: 8 }} {...props} />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

/** One-tap handoff: save the Buddy-built page and open the builder with it. */
function openInBuilder(page: VoicescapePage) {
  saveBuddyDraft(page);
  window.location.href = "/builder";
}

/**
 * Publish path: save the draft and open the builder straight on its
 * Publish tab (via BUDDY_PUBLISH_INTENT_KEY). The builder's own publish
 * flow does the signing — the widget never duplicates wallet logic.
 */
function publishDraft(page: VoicescapePage) {
  saveBuddyDraft(page);
  try {
    sessionStorage.setItem(BUDDY_PUBLISH_INTENT_KEY, "1");
  } catch {
    /* storage unavailable — builder opens normally */
  }
  window.location.href = "/builder";
}

/** One-time greeting after the visitor publishes their blockpage. */
function celebrationMsg(username: string | null): Msg {
  return {
    role: "assistant",
    content:
      "🎉 Your blockpage is live!" +
      (username
        ? ` Take a bow — it's up at /${username}. What's next: share it, or keep polishing?`
        : " Take a bow. What's next: share it, or keep polishing?"),
  };
}

/** Header tagline + input placeholder: hard-coded English — Buddy's
 * script is English. The voice language (mic input + spoken replies)
 * follows the app language via useLanguage(). */
const HEADER_TAGLINE = "Ask me anything — I check the chain";
const INPUT_PLACEHOLDER = "Ask Buddy…";

/** Client-side cap: never leave "Buddy is thinking" hanging forever. */
const CLIENT_TIMEOUT_MS = 60_000;

/** Surfaces where the unified widget never mounts. Town Hall routes have
 * their own chat UI; /embed must not leak floating chrome into iframes;
 * /admin and /alexa-demo stay pristine; short links are redirects. */
const WIDGET_EXCLUDED_PREFIXES = ["/embed", "/admin", "/alexa-demo", "/api", "/c/", "/v/", "/t/", "/p/"];
const TOWNHALL_FIRST_SEGMENTS = new Set([
  "forum",
  "chat",
  "events",
  "polls",
  "marketplace",
  "leaderboard",
  "analytics",
  "mod",
]);

function widgetVisibleOn(pathname: string): boolean {
  if (WIDGET_EXCLUDED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p))) return false;
  const first = pathname.split("/").filter(Boolean)[0];
  return first === undefined || !TOWNHALL_FIRST_SEGMENTS.has(first);
}

/**
 * VoiceAction — the action half of a /api/page-voice reply. The route is
 * the source of truth (app/api/page-voice/route.ts `VoiceAction`); this
 * mirrors its shape so the widget doesn't import a route module.
 */
type VoiceAction = {
  scrollTo?: string;
  openTip?: boolean;
  builderAi?: boolean;
  /** C9 navigate intent: a local router path ("/explore?q=…&tab=agents"). */
  navigateTo?: string;
};

/** Page-voice suggestion chips, derived from the block types actually
 * rendered on this blockpage (read off the DOM — no network, no store).
 * The same chips the old docked mic showed; the page's live blocks are
 * the source of truth for what can be asked about. */
const PAGE_CHIP_ORDER: { type: string; label: string }[] = [
  { type: "music", label: "What music do you offer?" },
  { type: "livestream", label: "What livestreams do you offer?" },
  { type: "bio", label: "Tell me about this page" },
  { type: "gallery", label: "Show me the gallery" },
  { type: "links", label: "What links do you have?" },
  { type: "booking", label: "What can I book here?" },
  { type: "tipJar", label: "How do tips work?" },
];

function pageChipsFor(blockTypes: Set<string>): string[] {
  return PAGE_CHIP_ORDER.filter((c) => blockTypes.has(c.type)).map((c) => c.label).slice(0, 4);
}

// Exported for the unit test (the derivation is pure; the DOM read that
// feeds it is covered by the source assertion in PageVoiceMic.test.tsx).
export { pageChipsFor };

/**
 * The wallet session header, when the visitor is signed in. This widget
 * mounts outside SessionProvider, so it reads the persisted session
 * directly (same storage the provider uses). Lets the server enforce the
 * 5-HBAR build entitlement on build turns; anonymous visitors simply send
 * no header and are stopped at the paywall when a build starts.
 */
function sessionHeader(): Record<string, string> {
  try {
    const { session } = restoreSession(
      window.localStorage.getItem(SESSION_STORAGE_KEY)
    );
    if (session?.token) return { [SESSION_HEADER]: session.token };
  } catch {
    /* storage unavailable — anonymous */
  }
  return {};
}

/**
 * Server-signed build-progress token persistence. The token carries the
 * authoritative build state (username/bio/vibe collected so far); it used
 * to live only in a useRef, so closing/reopening the chat wiped progress
 * and the model flailed on stripped history. sessionStorage survives a
 * close/reload within the tab session; the in-memory ref stays the hot
 * path. Seen live 2026-09-17: reopened chat lost track of the build.
 */
const BUILD_STATE_STORAGE_KEY = "buddy_build_state";

function readStoredBuildState(): string {
  try {
    return window.sessionStorage.getItem(BUILD_STATE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredBuildState(token: string): void {
  try {
    window.sessionStorage.setItem(BUILD_STATE_STORAGE_KEY, token);
  } catch {
    /* storage unavailable — in-memory ref still works this session */
  }
}

export default function AgentChat() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>(GREETING_MSGS);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Server-signed build-progress token (opaque): echoed back each turn so
  // Buddy can track the multi-turn blockpage flow. Never displayed.
  // Initialized from sessionStorage so closing/reopening the chat keeps
  // the server-tracked progress; written back on every new token.
  const buildStateRef = useRef<string>(readStoredBuildState());

  // --- Unified widget: routing, page context, voice (Phase 4) ---
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const { lang } = useLanguage();
  // Blockpage context: the first segment is the page username on
  // blockpage routes ("/danny/godseye" → "danny"). Null elsewhere.
  const pageUsername = isBlockpageRoute(pathname)
    ? (pathname.split("/").filter(Boolean)[0] ?? null)
    : null;
  // Which path the last user message took — the retry button re-sends
  // through the same path (a failed Buddy build message must not
  // re-route to page-voice on retry).
  const lastPathRef = useRef<"buddy" | "page">("buddy");
  // Voice input: the mic button in the panel's input row. The final
  // transcript is sent as a message; replies are spoken only for
  // voice-originated messages (typed replies stay silent).
  const voice = useVoiceInput({
    lang,
    onFinal: (text) => {
      void sendVoiceMessage(text);
    },
  });
  // Page chips: the block types actually rendered on this blockpage,
  // read off the DOM when the panel opens. [] while the page loads.
  const [pageChips, setPageChips] = useState<string[]>([]);
  useEffect(() => {
    if (!open || !pageUsername) {
      setPageChips([]);
      return;
    }
    const types = new Set(
      [...document.querySelectorAll("[data-pv-block]")].map(
        (el) => el.getAttribute("data-pv-block") ?? "",
      ),
    );
    setPageChips(pageChipsFor(types));
  }, [open, pageUsername]);
  // Free off-topic messages remaining (null = unknown / not metered).
  // Voicescape & blockchain questions are always free and never count.
  // Anonymous visitors start at the documented allowance so the pill is
  // visible from message one; the server corrects it on the first metered
  // turn (report's "show the countdown from the start" win).
  const [freeLeft, setFreeLeft] = useState<number | null>(() =>
    Object.keys(sessionHeader()).length === 0 ? 5 : null
  );
  // Mission control: for wallets that own an AI agent blockpage, the chat
  // doubles as the agent's dashboard. overview = live registration status
  // + profile pin status + recent on-chain tips (polled ~60s, heavier
  // mirror-node reads); proposals = the pending-approval inbox (polled
  // ~15s, cheap KV read). Both are session-gated and strictly per-owner.
  const [overview, setOverview] = useState<AgentOverview | null>(null);
  const [proposals, setProposals] = useState<PendingAction[]>([]);
  // Proposal ids already rendered as inline cards — the inbox poll is
  // idempotent, the thread must not duplicate.
  const seenProposalIds = useRef<Set<string>>(new Set());
  // Build-paywall state (from the server's machine-readable `build.paywall`
  // field): "anon" = builds need a connected wallet, "unpaid" = signed-in
  // wallet has no 5-HBAR credit yet. null = no paywall on this turn.
  const [paywall, setPaywall] = useState<"anon" | "unpaid" | null>(null);
  // Latest build-credit check (GET /api/agent/chat/build-credit): answers
  // only about the caller's own session wallet.
  const [credit, setCredit] = useState<{
    signedIn: boolean;
    hasCredit: boolean;
  } | null>(null);
  const creditTimer = useRef<number | null>(null);
  // The draft currently being refined ("tweak" flow): echoed to the server
  // as refine_draft so follow-ups revise THIS draft, and validated there.
  const [tweakDraft, setTweakDraft] = useState<VoicescapePage | null>(null);
  // The current FREE visual mock (from the server's machine-readable
  // `build.preview`): rendered in-chat with BuddyDraftPreview. This is a
  // mock with placeholder art — never the paid build, so it gets no
  // "Open in Builder" / "Publish" buttons; those stay on the paid draft.
  const [previewDraft, setPreviewDraft] = useState<VoicescapePage | null>(null);
  // Free previews remaining for this build (null = previews don't apply).
  const [previewsLeft, setPreviewsLeft] = useState<number | null>(null);
  // Explicit "tweak the mock" mode: while on, the current mock is echoed
  // as preview_draft so the next message revises it (preview 2 of 2).
  const [tweakingPreview, setTweakingPreview] = useState(false);
  // Async paid build in flight: the server can't finish a paid build
  // inside one serverless turn, so the "go" reply carries a signed
  // job-start token and the widget drives start -> poll -> deliver via
  // /api/agent/chat/build-job. While set, this renders the live progress
  // bubble below the messages. The 5-HBAR payment is consumed only when a
  // valid draft is delivered — failed builds never charge.
  const [buildJob, setBuildJob] = useState<{
    progress: number;
    note: string;
  } | null>(null);
  const buildJobAbort = useRef<AbortController | null>(null);

  // Funnel telemetry: fire "buddy_preview_shown" once per assistant message
  // that renders a page draft (the "Open in Builder" path). Message indices
  // are append-only, so a Set of fired indices is a stable once-per-draft
  // guard. Aggregate counter only — never throws, never affects chat.
  const previewFiredRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    msgs.forEach((m, i) => {
      if (m.role !== "assistant" || previewFiredRef.current.has(i)) return;
      if (extractPageDraft(m.content) != null) {
        previewFiredRef.current.add(i);
        recordConversionEvent("buddy_preview_shown");
      }
    });
  }, [msgs]);
  // Draggable floating-button position (null = default bottom-right corner).
  // Clamp the stored position on mount: a drag saved on a wider viewport
  // (desktop-site, landscape, a bigger phone) lands mid-screen — or
  // off-viewport entirely — on a narrower one, and the button then sits
  // on top of whatever scrolls under it (Dec 7 2026 phone test: parked
  // over the hero 98/2 explainer and the blockpage cards). The resize
  // effect below re-clamps on rotation; this covers the first paint.
  const [fabPos, setFabPos] = useState<FabPos | null>(() => {
    if (typeof window === "undefined") return null;
    const p = readFabPos();
    return p ? clampFabPos(p.x, p.y) : null;
  });
  // Idle fade: a dragged FAB can rest over body text, so after a few
  // seconds without interaction it fades to 35% — the text underneath
  // stays readable — and returns to full opacity on hover, focus, or
  // any pointer contact. Opacity only: the button stays tappable.
  const [fabIdle, setFabIdle] = useState(false);
  const fabIdleTimer = useRef<number | null>(null);
  const pokeFab = useCallback(() => {
    setFabIdle(false);
    if (fabIdleTimer.current !== null) window.clearTimeout(fabIdleTimer.current);
    fabIdleTimer.current = window.setTimeout(() => setFabIdle(true), 4000);
  }, []);
  // A tip panel is open somewhere — hide the button so it can't cover it.
  const [tipOpen, setTipOpen] = useState(false);
  // (Re)start the idle-fade timer whenever the FAB's visibility or
  // position changes — placed after `open`/`tipOpen` so the effect can
  // depend on them.
  useEffect(() => {
    pokeFab();
    return () => {
      if (fabIdleTimer.current !== null) window.clearTimeout(fabIdleTimer.current);
    };
  }, [pokeFab, fabPos, open, tipOpen]);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
    pos: FabPos | null;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const onTip = (e: Event) => setTipOpen((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(TIP_PANEL_EVENT, onTip);
    return () => window.removeEventListener(TIP_PANEL_EVENT, onTip);
  }, []);

  // Mission-control + approval-inbox polling. Anonymous visitors have no
  // session, so both polls stay silent for them — the chat is unchanged.
  // proposals (~15s, cheap KV read): each unseen proposal is appended to
  // the thread as the agent's proposal message with its inline one-tap
  // approval card — the approval lives where the proposal lives, the human
  // never leaves the chat. overview (~60s, mirror-node reads): live
  // registration status, profile pin status, recent on-chain tips for the
  // dashboard. Both degrade silently; the inbox and the panel are a
  // courtesy — chat must never break because of them.
  useEffect(() => {
    let stop = false;
    const authed = (): Record<string, string> | null => {
      const h = sessionHeader();
      return h[SESSION_HEADER] ? h : null;
    };
    const pollProposals = async () => {
      const headers = authed();
      if (!headers) return;
      try {
        const res = await fetchWithTimeout("/api/agents/proposals", 10_000, { headers });
        if (!res.ok || stop) return;
        const data = (await res.json()) as { proposals?: PendingAction[] };
        const list = Array.isArray(data.proposals) ? data.proposals : [];
        setProposals(list);
        for (const p of list) {
          if (!p || typeof p.id !== "string" || seenProposalIds.current.has(p.id)) continue;
          seenProposalIds.current.add(p.id);
          setMsgs((cur) => [
            ...cur,
            {
              role: "assistant",
              content: "Your agent has a proposal for you — one tap to approve:",
              actionCard: p,
            },
          ]);
        }
      } catch {
        /* inbox is a courtesy */
      }
    };
    const pollOverview = async () => {
      const headers = authed();
      if (!headers) return;
      try {
        const res = await fetchWithTimeout("/api/agents/overview", 10_000, { headers });
        if (!res.ok || stop) return;
        const data = (await res.json()) as AgentOverview;
        if (data && typeof data === "object") setOverview(data);
      } catch {
        /* dashboard is a courtesy */
      }
    };
    // Visible tab only (Dec 11 2026 cost diet): a hidden tab must not
    // keep invoking the proposals/overview routes.
    const stopProposals = startVisiblePoll(pollProposals, 15_000, { immediate: true });
    const stopOverview = startVisiblePoll(pollOverview, 60_000, { immediate: true });
    return () => {
      stop = true;
      stopProposals();
      stopOverview();
    };
  }, []);

  // One-tap approve: claims finalize their claim package first (pins the
  // starter page, builds the frozen registerPage tx with the session owner
  // as payer — whoever pairs owns it), then run the whole post-tap
  // pipeline in submitPreparedTx. Page updates finalize to the SIGNED
  // off-chain path instead: the owner signs a free message (no gas, no
  // tx) and the client submits it — same one tap, same authorization.
  // Silent pairing restore + liveness probe, the signature request
  // through the existing DAppConnector pairing, then confirmation. The
  // human's only action is the tap.
  const approveProposal = useCallback(
    async (action: PendingAction): Promise<SubmitPreparedTxResult> => {
      const owner = overview?.ownerAccountId;
      if (!owner) throw new Error("Sign in with your wallet to approve proposals.");
      // Finalize per proposal kind: claims finalize their claim package
      // (on-chain first registration); keyless-agent page updates pin
      // the proposed page and return the signed path. Both end in the
      // human's single wallet signature — the tap is the authorization.
      if (action.kind === "agent-page-update") {
        const h = sessionHeader();
        if (!h[SESSION_HEADER]) throw new Error("Sign in with your wallet to approve proposals.");
        const fin = await finalizePageUpdate(action.id, h).catch((e) => {
          throw new Error(
            e instanceof PageUpdateError ? e.message : "Couldn't prepare the update — try again in a moment.",
          );
        });
        return approveSignedPageUpdate(fin, { expectedOwnerAccountId: owner });
      }
      let prepared: { unsignedTxBytes: string; signerAccountId: string; transactionId: string; ownerAccountId: string };
      if (!action.claimPackageId) {
        throw new Error("This proposal is missing its claim package — ask your agent to prepare it again.");
      }
      prepared = await finalizeClaimPackage(action.claimPackageId, owner).catch((e) => {
        throw new Error(
          e instanceof ClaimLinkError ? e.message : "Couldn't prepare the transaction — try again in a moment.",
        );
      });
      return submitPreparedTx(
        {
          transactionList: prepared.unsignedTxBytes,
          signerAccountId: prepared.signerAccountId,
          transactionId: prepared.transactionId,
        },
        {
          restoreIfMissing: true,
          expectedOwnerAccountId: prepared.ownerAccountId,
        },
      );
    },
    [overview?.ownerAccountId],
  );

  // A proposal settled (approved, or errored terminally): dismiss the
  // inbox slot so it doesn't reappear. The thread keeps the card as the
  // receipt — history, not a live proposal.
  const settleProposal = useCallback((id: string) => {
    const h = sessionHeader();
    if (!h[SESSION_HEADER]) return;
    void fetch("/api/agents/proposals", {
      method: "POST",
      headers: { ...h, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dismiss", id }),
    }).catch(() => {});
  }, []);

  // Builder banner handoff (2026-09-28): the builder's "Ask Buddy to build
  // it" banner dispatches this to open the chat. With { intent: "build" }
  // the banner jumps straight into build mode — same as tapping the
  // "Build with me" chip — instead of leaving the user to find it.
  const buildIntentRef = useRef(false);
  useEffect(() => {
    const onOpenBuddy = (e: Event) => {
      buildIntentRef.current =
        (e as CustomEvent<{ intent?: string }>).detail?.intent === "build";
      setOpen(true);
    };
    window.addEventListener("vs-open-buddy", onOpenBuddy);
    return () => window.removeEventListener("vs-open-buddy", onOpenBuddy);
  }, []);
  useEffect(() => {
    if (open && buildIntentRef.current && !busy) {
      buildIntentRef.current = false;
      void sendMessage("Build with me", undefined, false, true);
    }
  });

  // Keep a saved position on-screen across rotation/resize.
  useEffect(() => {
    const onResize = () => {
      resetSafeAreaCache();
      setFabPos((p) => (p ? clampFabPos(p.x, p.y) : p));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const onFabPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      moved: false,
      pos: null,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* older browsers — dragging still works without capture */
    }
  };

  const onFabPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 8) d.moved = true;
    if (d.moved) {
      const pos = clampFabPos(d.origX + dx, d.origY + dy);
      d.pos = pos;
      setFabPos(pos);
    }
  };

  const onFabPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.moved) {
      // It was a drag, not a tap: don't toggle the chat, and remember
      // where the visitor dropped the button — snapped to the nearest
      // horizontal edge, so it can never be left parked in the middle
      // of a card or a paragraph (Dec 7 2026 phone test). The snap
      // keeps the drop height the visitor chose.
      suppressClickRef.current = true;
      if (d.pos) {
        const edgeX =
          d.pos.x + FAB_SIZE / 2 < window.innerWidth / 2
            ? 8
            : window.innerWidth - FAB_SIZE - 8;
        const snapped = clampFabPos(edgeX, d.pos.y);
        setFabPos(snapped);
        try {
          window.localStorage.setItem(FAB_POS_KEY, JSON.stringify(snapped));
        } catch {
          /* storage unavailable — position still holds for this visit */
        }
      }
      pokeFab();
    }
  };

  const onFabClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setOpen((v) => !v);
  };

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, busy, open]);

  // Focus the input when the panel opens. Esc closes the panel, Tab is
  // trapped inside while open, and focus returns to the launcher on
  // close — Intercom's verified-live accessible-dialog pattern.
  const everOpenedRef = useRef(false);
  // Element that had focus when the chat opened — restored on close.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) {
      // Closing the panel ends the voice turn too: stop listening and
      // cancel any spoken reply in flight.
      voice.stopListening();
      voice.stopSpeaking();
      // Return focus to whatever opened the chat — don't strand keyboard users.
      if (everOpenedRef.current) {
        (returnFocusRef.current ?? launcherRef.current)?.focus();
        returnFocusRef.current = null;
      }
      return;
    }
    everOpenedRef.current = true;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    // Internal usage telemetry (founder eyes only): widget opened.
    recordUsageEvent("buddy.open");
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !panel.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    // Lock background scroll while the chat is open — on mobile, gestures
    // can otherwise scroll the page behind the panel. Restore on close.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open ]);

  // One-time "🎉 Your blockpage is live!" greeting after a publish.
  // The builder sets BUDDY_CELEBRATE_KEY via markPublished(); we consume
  // and clear it here so it shows exactly once.
  useEffect(() => {
    try {
      if (localStorage.getItem(BUDDY_CELEBRATE_KEY) === "true") {
        localStorage.removeItem(BUDDY_CELEBRATE_KEY);
        const username = localStorage.getItem("vs_published_username");
        setMsgs([celebrationMsg(username)]);
      }
    } catch {
      /* storage unavailable — keep the default greeting */
    }
  }, []);

  // Build-credit status (GET /api/agent/chat/build-credit): answers only
  // about the caller's own session wallet. Called when the paywall shows
  // and polled after the visitor pays (mirror-node discovery lags).
  function stopCreditPoll() {
    if (creditTimer.current != null) {
      window.clearInterval(creditTimer.current);
      creditTimer.current = null;
    }
  }
  async function queryCredit(): Promise<boolean> {
    try {
      const res = await fetchWithTimeout("/api/agent/chat/build-credit", 10_000, {
        headers: { ...sessionHeader() },
        // The endpoint is read-only but answers about a live payment —
        // never serve it from cache.
        cache: "no-store",
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => null)) as {
        signedIn?: boolean;
        hasCredit?: boolean;
      } | null;
      if (data && typeof data.signedIn === "boolean") {
        const found = data.signedIn && !!data.hasCredit;
        setCredit({ signedIn: data.signedIn, hasCredit: found });
        return found;
      }
    } catch {
      /* keep the last known state */
    }
    return false;
  }
  function startCreditPoll() {
    stopCreditPoll();
    setCredit(null);
    let tries = 0;
    const tick = () => {
      tries += 1;
      void queryCredit().then((found) => {
        if (found || tries >= 6) stopCreditPoll();
      });
    };
    tick();
    creditTimer.current = window.setInterval(tick, 20_000);
  }
  useEffect(() => {
    stopCreditPoll();
    // Abandon any in-flight paid build when the widget unmounts. The job
    // itself stays resumable server-side; the payment is untouched until a
    // valid draft is delivered.
    return () => {
      buildJobAbort.current?.abort();
      buildJobAbort.current = null;
    };
  }, []);

  // Drive an async paid build: POST start (idempotent per wallet+username),
  // then poll step until the server delivers a valid draft. Each step call
  // runs one bounded build step server-side; a timed-out step just retries.
  // The payment is consumed server-side only on valid draft delivery.
  async function driveBuildJob(token: string) {
    const abort = new AbortController();
    buildJobAbort.current = abort;
    setBusy(true);
    setPaywall(null);
    stopCreditPoll();
    setPreviewDraft(null);
    setPreviewsLeft(null);
    setTweakingPreview(false);
    setBuildJob({ progress: 0.05, note: "Starting your build…" });
    const call = async (
      payload: Record<string, unknown>
    ): Promise<Record<string, any> | null> => {
      const res = await fetch("/api/agent/chat/build-job", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...sessionHeader(),
        },
        body: JSON.stringify(payload),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`build-job HTTP ${res.status}`);
      return (await res.json().catch(() => null)) as Record<string, any> | null;
    };
    try {
      const started = await call({ action: "start", token });
      const jobId =
        started && typeof started.jobId === "string" ? started.jobId : "";
      if (!started || !jobId) throw new Error("build job did not start");
      if (typeof started.progress === "number") {
        setBuildJob({
          progress: started.progress,
          note:
            typeof started.note === "string"
              ? started.note
              : "Starting your build…",
        });
      }
      // Poll: each call runs one bounded step server-side. Forty rounds at
      // ~3s cadence plus up to 45s per step comfortably covers copy +
      // artwork + finalize.
      for (let i = 0; i < 40; i++) {
        const r = await call({ action: "step", jobId });
        if (!r) throw new Error("build job lost");
        if (r.error) {
          const reason =
            typeof r.reason === "string" && r.reason
              ? r.reason
              : "The build hit a snag — nothing was charged.";
          setBuildJob(null);
          setMsgs((prev) => [
            ...prev,
            {
              role: "assistant",
              content: `⚠️ ${reason} Say "go" again and I'll restart the build.`,
            },
          ]);
          return;
        }
        if (r.done && r.draft && isValidPage(r.draft)) {
          const draft = r.draft as VoicescapePage;
          setBuildJob(null);
          // Same states as a synchronous paid draft: paywall and mocks
          // cleared, tweaks chain onto the newest draft.
          setPaywall(null);
          stopCreditPoll();
          setPreviewDraft(null);
          setPreviewsLeft(null);
          setTweakingPreview(false);
          setTweakDraft((cur) => (cur ? draft : cur));
          // Deliver as prose + the fenced page draft the renderer already
          // understands: inline preview, "Open in Builder", Publish, Tweak.
          setMsgs((prev) => [
            ...prev,
            {
              role: "assistant",
              content: `🎉 Your page is ready — here's your custom build with real AI artwork.\n\n\`\`\`json\n${JSON.stringify(draft)}\n\`\`\``,
            },
          ]);
          return;
        }
        if (typeof r.progress === "number") {
          setBuildJob({
            progress: Math.min(0.99, r.progress),
            note: typeof r.note === "string" ? r.note : "Building…",
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      throw new Error("build job timed out");
    } catch {
      if (abort.signal.aborted) return;
      setBuildJob(null);
      setMsgs((prev) => [
        ...prev,
        {
          role: "assistant",
          content:
            '⚠️ The build ran long and I lost track of it — nothing was charged. Say "go" again and I\'ll pick it back up.',
        },
      ]);
    } finally {
      if (buildJobAbort.current === abort) buildJobAbort.current = null;
      setBusy(false);
    }
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    await sendMessage(text);
  }

  /** Re-sends the most recent user message (tap-to-retry on a failed bubble). */
  function retryLast() {
    if (busy) return;
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    // Drop the failed/fallback bubble(s) and the user message being re-sent,
    // then re-send against the trimmed list (sendMessage appends one copy).
    const trimmed = [...msgs];
    while (trimmed.length > 0) {
      const tail = trimmed[trimmed.length - 1];
      if (tail.role === "assistant" && (tail.failed || tail.fallback))
        trimmed.pop();
      else break;
    }
    if (
      trimmed.length > 0 &&
      trimmed[trimmed.length - 1].role === "user" &&
      trimmed[trimmed.length - 1].content === lastUser.content
    ) {
      trimmed.pop();
    }
    setMsgs(trimmed);
    void sendMessage(lastUser.content, trimmed, false, lastPathRef.current === "buddy");
  }

  /** Voice-originated message: the same pipeline as typed text, plus
   * the reply is spoken (navigate confirmations and page answers too). */
  async function sendVoiceMessage(text: string) {
    await sendMessage(text, undefined, true);
  }

  /** Run a page-voice action from a /api/page-voice reply (the same
   * actions the old docked mic ran): scroll to a block, open the tip
   * box, switch the builder to its AI tab, or navigate locally. */
  const runPageVoiceAction = useCallback(
    (action?: VoiceAction) => {
      if (!action) return;
      if (action.scrollTo) {
        document
          .querySelector(`[data-pv-block="${action.scrollTo}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (action.openTip && pageUsername) {
        const hasTip = [...document.querySelectorAll("[data-pv-block]")].some(
          (el) => el.getAttribute("data-pv-block") === "tipJar",
        );
        if (hasTip) {
          setOpen(false);
          const nonce = Date.now().toString(36);
          router.push(`/${pageUsername}?tip=1&nonce=${nonce}`);
        }
      }
      if (action.builderAi) {
        window.dispatchEvent(new CustomEvent("vs:open-builder-ai"));
      }
      if (action.navigateTo) router.push(action.navigateTo);
    },
    [pageUsername, router],
  );

  /** Ask the page (blockpage context only): POST /api/page-voice with
   * the page username; the answer comes from the page's live blocks.
   * Appends the assistant reply to the thread and speaks it when the
   * question was voiced. */
  async function askPageVoice(text: string, viaVoice: boolean) {
    setBusy(true);
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), CLIENT_TIMEOUT_MS);
    try {
      const res = await fetch("/api/page-voice", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transcript: text, lang, username: pageUsername }),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        speak?: string;
        action?: VoiceAction;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? "page voice failed");
      const speakText = data.speak ?? "";
      runPageVoiceAction(data.action);
      setMsgs((prev) => [...prev, { role: "assistant", content: speakText }]);
      if (viaVoice) void voice.speak(speakText);
      lastPathRef.current = "page";
      recordUsageEvent("buddy.message_sent");
    } catch {
      recordUsageEvent("buddy.message_failed", {
        detail: ctrl.signal.aborted ? "timeout" : "network",
      });
      setMsgs((prev) => [
        ...prev,
        {
          role: "assistant",
          content: ctrl.signal.aborted ? TIMED_OUT : FAILED,
          failed: true,
          fallback: true,
        },
      ]);
    } finally {
      clearTimeout(timeout);
      setBusy(false);
    }
  }

  /** Local navigate intent (C9): speak a confirmation line and push the
   * route — a deterministic router action, never a backend call.
   * "Find an agent who <capability>" fetches the count from
   * /api/agents/search, speaks it, then lands on Explore with the
   * search applied. */
  async function handleNavigateIntent(
    id: DappIntentId,
    text: string,
    viaVoice: boolean,
  ) {
    const say = (line: string, dest: string) => {
      setMsgs((prev) => [
        ...prev,
        { role: "user", content: text } as Msg,
        { role: "assistant", content: line },
      ]);
      if (viaVoice) void voice.speak(line);
      router.push(dest);
    };
    const es = lang === "es";
    if (id === "nav-home")
      return say(es ? "Te llevo a inicio." : "Taking you home.", "/");
    if (id === "nav-explore")
      return say(es ? "Te llevo a Explorar." : "Taking you to Explore.", "/explore");
    if (id === "nav-agents")
      return say(
        es ? "Te llevo al directorio de agentes." : "Taking you to the agent directory.",
        "/agents",
      );
    // Seasonal intents (Christmas): the stream intents check the Bublé
    // livestream live before navigating — a link to a page with no live
    // stream is a broken promise in spirit. On not-live or an
    // inconclusive check, answer only, no navigation. Same pattern as
    // find-agent (fetch, then navigate).
    if (id === "christmas-office")
      return say(
        es
          ? "Te llevo a la oficina — está en la página principal."
          : "Taking you to the office — it's on the homepage.",
        SEASON_FACTS.officeAnchor,
      );
    if (id === "christmas-music" || id === "christmas") {
      const sayOnly = (line: string) => {
        setMsgs((prev) => [
          ...prev,
          { role: "user", content: text } as Msg,
          { role: "assistant", content: line },
        ]);
        if (viaVoice) void voice.speak(line);
      };
      const end = formatSeasonEndDate(es ? "es" : "en");
      setBusy(true);
      try {
        let live: boolean | null = null;
        try {
          const res = await fetchWithTimeout(
            `/api/youtube-live?channel=${SEASON_FACTS.streamChannel}`,
            10_000,
          );
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            live?: boolean;
          } | null;
          if (data && data.ok === true) live = data.live === true;
        } catch {
          live = null;
        }
        if (live === true) {
          return say(
            id === "christmas-music"
              ? es
                ? "La música navideña está sonando en vivo en la página de Brandon — te llevo allí. Toca una vez para el sonido."
                : "The Christmas music is playing live on Brandon's page — taking you there. Tap once for sound."
              : es
                ? `Es Navidad en Voicescape hasta el ${end} — hay música navideña en vivo las 24 horas en la página de Brandon, el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. Te llevo a la música — toca una vez para el sonido.`
                : `It's Christmas on Voicescape until ${end} — a 24/7 Christmas music stream is playing on Brandon's page, the office has its December tree, and the stars on the homepage are real agents. Taking you to the music — tap once for sound.`,
            SEASON_FACTS.streamPage,
          );
        }
        if (live === false) {
          return sayOnly(
            id === "christmas-music"
              ? es
                ? "La música navideña no está en vivo ahora mismo — vive en la página de Brandon cuando lo está. El árbol de la oficina está en la página principal si quieres verlo."
                : "The Christmas music stream isn't live right now — it lives on Brandon's page when it is. The office tree is on the homepage if you want a look."
              : es
                ? `Es Navidad en Voicescape hasta el ${end} — el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. La música navideña en la página de Brandon no está en vivo ahora mismo, vuelve pronto.`
                : `It's Christmas on Voicescape until ${end} — the office has its December tree and the stars on the homepage are real agents. The Christmas music stream on Brandon's page isn't live right now, so check back soon.`,
          );
        }
        return sayOnly(
          id === "christmas-music"
            ? es
              ? "No pude confirmar si la música navideña está en vivo ahora mismo — vive en la página de Brandon."
              : "I couldn't confirm whether the Christmas music is live right now — it lives on Brandon's page."
            : es
              ? `Es Navidad en Voicescape hasta el ${end} — el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. No pude confirmar si la música navideña está en vivo ahora mismo — vive en la página de Brandon.`
              : `It's Christmas on Voicescape until ${end} — the office has its December tree and the stars on the homepage are real agents. I couldn't confirm whether the Christmas music stream is live right now — it lives on Brandon's page.`,
        );
      } finally {
        setBusy(false);
      }
    }
    if (id !== "find-agent") return;
    const q = extractFindAgentQuery(text);
    if (!q) {
      return say(
        es
          ? "Aquí está el directorio de agentes — dime qué necesitas y te busco quién lo hace."
          : "Here's the agent directory — tell me what you need and I'll find who does it.",
        "/agents",
      );
    }
    setBusy(true);
    const dest = `/explore?q=${encodeURIComponent(q)}&tab=agents`;
    try {
      const res = await fetchWithTimeout(
        `/api/agents/search?q=${encodeURIComponent(q)}&limit=5`,
        10_000,
      );
      const data = (await res.json().catch(() => null)) as { count?: number } | null;
      const count = typeof data?.count === "number" ? data.count : 0;
      const line =
        count > 0
          ? es
            ? `Encontré ${count} agente${count === 1 ? "" : "s"} para "${q}" — te llevo a Explorar.`
            : `Found ${count} agent${count === 1 ? "" : "s"} for "${q}" — taking you to Explore.`
          : es
            ? `Ningún agente coincide con "${q}" todavía — aquí tienes Explorar con tu búsqueda aplicada.`
            : `No agents match "${q}" yet — here's Explore with your search applied.`;
      say(line, dest);
    } catch {
      say(
        es
          ? "No pude consultar la búsqueda de agentes — aquí tienes Explorar con tu búsqueda aplicada."
          : "I couldn't reach the agent search — here's Explore with your search applied.",
        dest,
      );
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(text: string, base?: Msg[], viaVoice = false, forceBuddy = false) {
    if (!text || busy) return;
    // 1. Local navigate intents first (C9) — instant, no backend, the
    // same matcher the server route uses, so voice and typed text agree.
    const nav = matchNavigateIntent(text);
    if (nav) {
      await handleNavigateIntent(nav.id, text, viaVoice);
      return;
    }
    const next = [...(base ?? msgs), { role: "user", content: text } as Msg];
    setMsgs(next);
    // 2. Page mode: on a blockpage, free-form questions go to page-voice
    // (answers from the page's live blocks, unmetered like the old mic)
    // — unless a Buddy flow is active (tweak/preview/build in progress)
    // or the message came from an explicit Buddy chip/banner.
    const pageMode =
      !forceBuddy && !tweakDraft && !tweakingPreview && !buildStateRef.current && pageUsername;
    if (pageMode) {
      await askPageVoice(text, viaVoice);
      return;
    }
    setBusy(true);
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), CLIENT_TIMEOUT_MS);
    try {
      const history = next
        .filter((m) => !GREETING_MSGS.includes(m))
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content }));
      const res = await fetch("/api/agent/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...sessionHeader(),
        },
        body: JSON.stringify({
          message: text,
          history,
          build_state: buildStateRef.current || undefined,
          // "Tweak" flow: echo the current draft so the server revises THIS
          // draft. Validated server-side against the page schema.
          refine_draft: tweakDraft ? JSON.stringify(tweakDraft) : undefined,
          // Free-mock revision flow: echo the current mock so the next
          // message revises it (preview 2 of 2). Only in explicit
          // tweak-the-mock mode, so unrelated questions never burn a
          // preview.
          preview_draft:
            tweakingPreview && previewDraft
              ? JSON.stringify(previewDraft)
              : undefined,
        }),
        signal: ctrl.signal,
      });
      let reply: string;
      let failed = false;
      let fallback = false;
      if (res.status === 429) {
        reply = RATE_LIMITED;
        fallback = true;
      } else if (!res.ok) {
        // Named failure (G11): the server distinguishes quota, timeout,
        // and retryable 5xx — show the named reason in plain words,
        // not one generic string for every failure. 429 and the
        // no-key 503 stay non-"failed": retrying them is futile, and
        // the old behavior spoke the nap message aloud.
        const errBody = (await res.json().catch(() => null)) as {
          error?: unknown;
          reply?: unknown;
        } | null;
        const code = typeof errBody?.error === "string" ? errBody.error : null;
        reply = chatFailureMessage(
          res.status,
          code,
          typeof errBody?.reply === "string" ? errBody.reply : null,
        );
        failed = !(res.status === 429 || code === "chat_unavailable");
        fallback = true;
      } else {
        const data = await res.json().catch(() => null);
        reply =
          data && typeof data.reply === "string" && data.reply
            ? data.reply
            : FAILED;
        failed = reply === FAILED;
        fallback = failed;
        // Keep the signed build token for the next turn (opaque string),
        // persisted so the build survives chat close/reload.
        if (data && typeof data.build_state === "string") {
          buildStateRef.current = data.build_state;
          writeStoredBuildState(data.build_state);
        }
        // Free-message countdown for off-topic chat (on-topic Q&A is free
        // and never counts). The paywall reply clears it to zero.
        const chat = data?.chat as
          | { metered?: boolean; kind?: string; left?: number }
          | undefined;
        if (chat?.metered && typeof chat.left === "number") {
          setFreeLeft(chat.kind === "free" ? Math.max(0, chat.left) : null);
        } else if (chat?.metered) {
          setFreeLeft(0);
        }
        // Machine-readable build signal: paywall ("anon" | "unpaid" | null)
        // drives the in-chat payment panel; preview carries the free visual
        // mock. Start polling the credit endpoint so "Payment detected"
        // appears when the on-chain tip lands.
        const b = (
          data as {
            build?: {
              paywall?: string;
              preview?: unknown;
              previewsLeft?: number;
              previewSource?: string | null;
              buildJob?: { token?: unknown };
            };
          } | null
        )?.build;
        const pw = b?.paywall;
        if (pw === "anon" || pw === "unpaid") {
          setPaywall(pw);
          startCreditPoll();
        }
        // Async paid build: the "go" turn returns a signed job-start token
        // instead of a synchronous build. Drive start -> poll -> deliver.
        const jobToken = b?.buildJob?.token;
        if (typeof jobToken === "string" && jobToken) {
          recordUsageEvent("buddy.build_started");
          void driveBuildJob(jobToken);
        }
        // A free mock arrived: validate client-side too, then show it in
        // the preview panel — never as a paid draft. Normalize once more
        // client-side (belt and suspenders: the server already normalized,
        // but a malformed mock must never reach the renderer), and the
        // error boundary below contains any residual render throw.
        if (b && isValidPage(b.preview)) {
          const incoming = b.preview as VoicescapePage;
          const safe: VoicescapePage = {
            ...incoming,
            blocks: incoming.blocks
              .map(normalizeBlockForRender)
              .filter(
                (blk): blk is NonNullable<ReturnType<typeof normalizeBlockForRender>> =>
                  blk !== null
              ),
          };
          setPreviewDraft(safe);
          setPreviewsLeft(
            typeof b.previewsLeft === "number" ? b.previewsLeft : null
          );
          // Not user-visible: which server path served the mock (live debugging).
          if (typeof b.previewSource === "string") {
            console.debug(`[buddy] preview served via ${b.previewSource}`);
          }
          setTweakingPreview(false);
        }
      }
      const newDraft = extractPageDraft(reply);
      if (newDraft) {
        // A draft arrived — the paid build is live. Clear the paywall panel
        // and the free mock (superseded), and chain tweaks onto the newest
        // draft.
        setPaywall(null);
        stopCreditPoll();
        setPreviewDraft(null);
        setPreviewsLeft(null);
        setTweakingPreview(false);
        setTweakDraft((cur) => (cur ? newDraft : cur));
      }
      setMsgs((prev) => [
        ...prev,
        {
          role: "assistant",
          content: reply,
          failed: failed || undefined,
          fallback: fallback || undefined,
        },
      ]);
      // Voice-originated messages get a spoken reply; typed replies
      // stay silent (a spoken answer to a typed question is a surprise).
      if (viaVoice && !failed) void voice.speak(reply);
      lastPathRef.current = "buddy";
      // Internal usage telemetry: message outcome.
      recordUsageEvent(failed ? "buddy.message_failed" : "buddy.message_sent");
    } catch {
      const timedOut = ctrl.signal.aborted;
      recordUsageEvent("buddy.message_failed", { detail: timedOut ? "timeout" : "network" });
      setMsgs((prev) => [
        ...prev,
        {
          role: "assistant",
          content: timedOut ? TIMED_OUT : FAILED,
          failed: true,
          fallback: true,
        },
      ]);
    } finally {
      clearTimeout(timeout);
      setBusy(false);
    }
  }

  // FAB clearance (Christmas fix pass, Dec 6 2026): the floating Buddy
  // button sits on top of page content — on routes without the bottom
  // bar it rests 18px above the viewport bottom, so the page tail can
  // end up trapped under it with no way to scroll clear. Mark the body
  // so CSS can give those pages the same tail room the bar pages get
  // via .vs-has-bar. Spacing only: no change to the FAB, Buddy's
  // prompt, tools, or paywall.
  useEffect(() => {
    const visible =
      typeof window !== "undefined" &&
      window.self === window.top &&
      widgetVisibleOn(pathname);
    document.body.classList.toggle("vs-has-fab", visible);
    return () => {
      document.body.classList.remove("vs-has-fab");
    };
  }, [pathname]);

  // Never render inside a third-party iframe (e.g. the embeddable tip
  // widget): the Buddy widget belongs to voicescape.vercel.app pages, and
  // a floating chat button would sit on top of someone else's embed.
  // Never on Town Hall routes (own chat UI), /embed, /admin,
  // /alexa-demo, or short-link redirects — the mic's exclusions now
  // apply to the one widget. Placed after all hooks so hook order stays
  // stable.
  if (typeof window !== "undefined" && window.self !== window.top) return null;
  if (!widgetVisibleOn(pathname)) return null;

  return (
    <>
      {/* Floating button: draggable, and hidden while the chat or a tip
          panel is open (both have their own close affordance). */}
      {!open && !tipOpen && (
        <button
          type="button"
          aria-label="Open Blockpage Buddy chat"
          onClick={onFabClick}
          onPointerDown={(e) => { pokeFab(); onFabPointerDown(e); }}
          onPointerMove={onFabPointerMove}
          onPointerUp={onFabPointerUp}
          onPointerCancel={onFabPointerUp}
          onPointerEnter={pokeFab}
          onFocus={pokeFab}
          style={{
            position: "fixed",
            ...(fabPos
              ? { left: fabPos.x, top: fabPos.y }
              // Clear the iPhone home indicator; no-op on Android.
              // --vs-fab-bottom (nav simplification, Dec 5 2026): the
              // mobile bottom bar lifts the default rest position
              // above the bar (body.vs-has-bar sets it); inline
              // styles can't be overridden by the sheet, so the
              // offset rides a CSS variable instead.
              : { right: FAB_DEFAULT_GAP, bottom: `calc(var(--vs-fab-bottom, ${FAB_DEFAULT_GAP}px) + env(safe-area-inset-bottom))` }),
            zIndex: 60,
            width: FAB_SIZE,
            height: FAB_SIZE,
            borderRadius: "50%",
            border: "none",
            cursor: "grab",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 24,
            color: "#fff",
            background: "linear-gradient(118deg, #8259ef 0%, #4f46e5 44%, #0031ff 100%)",
            boxShadow: "0 8px 28px rgba(80, 60, 220, 0.45)",
            touchAction: "none",
            // Idle fade (Dec 7 2026 phone test): a dragged FAB can rest
            // over body text — after 4s idle it fades so the text under
            // it stays readable; any hover, focus, or touch wakes it.
            opacity: fabIdle ? 0.35 : 1,
            transition: "opacity 0.3s ease",
          }}
        >
          <HammerSvg size={24} />
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Blockpage Buddy chat"
          ref={panelRef}
          style={{
            position: "fixed",
            zIndex: 60,
            right: 12,
            bottom: 86,
            width: "min(380px, calc(100vw - 24px))",
            height: "min(520px, calc(100dvh - 120px))",
            display: "flex",
            flexDirection: "column",
            borderRadius: 20,
            overflow: "hidden",
            background: "linear-gradient(160deg, #181d2a, #12151f)",
            border: "1px solid rgba(255, 255, 255, 0.09)",
            boxShadow: "0 24px 70px rgba(0, 0, 0, 0.42)",
            color: "#e8eaf0",
          }}
        >
          {/* Header */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "13px 15px",
              borderBottom: "1px solid rgba(255, 255, 255, 0.09)",
            }}
          >
            <span
              role="img"
              aria-label="Online"
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                background: "#3ddc84",
                boxShadow: "0 0 8px #3ddc84",
                flex: "none",
              }}
            />
            <div>
              {/* Buddy's blockpage: the one-time claim congrats card lives
                  here — without this link nothing in the app points at
                  /forge, so the card would be undiscoverable. */}
              <a
                href="/forge"
                title="Visit Blockpage Buddy's blockpage"
                style={{
                  fontWeight: 700,
                  fontSize: 14,
                  color: "inherit",
                  textDecoration: "none",
                }}
              >
                <span
                  style={{ display: "inline-flex", verticalAlign: "-2px", marginRight: 6, color: "#ffb14e" }}
                >
                  <IconBolt size={16} />
                </span>
                Blockpage Buddy
              </a>
              <div style={{ fontSize: 11.5, color: "rgba(232, 234, 240, 0.6)" }}>{HEADER_TAGLINE}</div>
            </div>
            <button
              type="button"
              aria-label="Close Blockpage Buddy chat"
              onClick={() => setOpen(false)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                marginLeft: "auto",
                flex: "none",
                width: 44,
                height: 44,
                minWidth: 44,
                minHeight: 44,
                borderRadius: "50%",
                border: "1px solid rgba(255, 255, 255, 0.14)",
                background: "transparent",
                color: "rgba(232, 234, 240, 0.75)",
                fontSize: 14,
                cursor: "pointer",
                lineHeight: 1,
              }}
            >
              <IconClose size={15} />
            </button>
          </div>

          {/* Mission control: owners of an AI agent blockpage get the compact
              dashboard (status, activity, proposals) pinned above the thread.
              Everyone else sees an unchanged chat. */}
          {overview?.ownsAgentPage === true && (
            <BuddyDashboard
              overview={overview}
              proposals={proposals}
              onApprove={approveProposal}
              onProposalSettled={settleProposal}
            />
          )}

          {/* Messages */}
          <div
            ref={listRef}
            role="log"
            aria-label="Chat with Blockpage Buddy"
            style={{
              flex: 1,
              overflowY: "auto",
              padding: "12px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {msgs.map((m, i) => {
              const draft = m.role === "assistant" ? extractPageDraft(m.content) : null;
              // The raw page JSON is machine handoff, not reading material —
              // hide it and show the inline preview plus the one-tap builder
              // button ("tweak it" path) instead.
              const visible = draft != null ? stripPageDraft(m.content) : m.content;
              const failedBubble = m.role === "assistant" && m.failed === true;
              return (
                <div
                  key={i}
                  onClick={failedBubble ? retryLast : undefined}
                  onKeyDown={
                    failedBubble
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            retryLast();
                          }
                        }
                      : undefined
                  }
                  title={failedBubble ? "Tap to retry" : undefined}
                  role={failedBubble ? "button" : undefined}
                  tabIndex={failedBubble ? 0 : undefined}
                  aria-label={failedBubble ? "Retry sending message" : undefined}
                  style={{
                    alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "85%",
                    padding: "10px 12px",
                    borderRadius: m.role === "user" ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                    border: "1px solid",
                    borderColor:
                      m.role === "user"
                        ? "rgba(130, 89, 239, 0.4)"
                        : "rgba(255, 255, 255, 0.09)",
                    fontSize: 13.5,
                    lineHeight: 1.55,
                    wordBreak: "break-word",
                    background:
                      m.role === "user"
                        ? "rgba(130, 89, 239, 0.22)"
                        : "rgba(255, 255, 255, 0.055)",
                    color: "#fff",
                    cursor: failedBubble ? "pointer" : undefined,
                  }}
                >
                  {m.role === "assistant" ? (
                    <>
                      {/* Identity header (sorting-colors UI): every
                          assistant bubble names its speaker and wears
                          Buddy's own agent-band palette — the chat avatar
                          for the agent on the other end. */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          marginBottom: 6,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className="vs-identity-avatar"
                          style={{
                            ...identityCssVars(BUDDY_PALETTE),
                            width: 22,
                            height: 22,
                            borderRadius: "50%",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 12,
                            fontWeight: 800,
                            color: "#fff",
                            flex: "none",
                          }}
                        >
                          B
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            // Dark chat panel: the AA-safe dark-surface
                            // variant (8.3–11.9:1 on dark) — NOT
                            // palette.primary, which failed AA as small
                            // text at the deep end of the agent band
                            // (Dec 7 vibe pass).
                            color: BUDDY_PALETTE.textOnDark,
                          }}
                        >
                          Buddy · AI agent
                        </span>
                      </div>
                      <BuddyMarkdown content={visible} />
                      {/* The agent's proposal message carries its inline
                          one-tap approval card — the approval lives where
                          the proposal lives; the human never leaves the chat. */}
                      {m.actionCard && (
                        <BuddyActionCard
                          label={m.actionCard.label}
                          title={m.actionCard.title}
                          summary={m.actionCard.summary}
                          costEstimate={m.actionCard.costEstimate}
                          action={m.actionCard}
                          onApprove={approveProposal}
                          onSettled={() => {
                            if (m.actionCard) settleProposal(m.actionCard.id);
                          }}
                        />
                      )}
                      {draft != null && (
                        <>
                          <BuddyDraftPreview page={draft} />
                          <button
                            type="button"
                            onClick={() => openInBuilder(draft)}
                            style={{
                              marginTop: 8,
                              width: "100%",
                              padding: "10px 12px",
                              borderRadius: 10,
                              border: "none",
                              cursor: "pointer",
                              fontWeight: 700,
                              fontSize: 14,
                              color: "#fff",
                              background: "linear-gradient(135deg, #8259ef, #b45cf0)",
                            }}
                          >
                            Open in Builder →
                          </button>
                          <div
                            style={{
                              display: "flex",
                              gap: 8,
                              marginTop: 8,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => publishDraft(draft)}
                              style={{
                                flex: 1,
                                padding: "10px 12px",
                                borderRadius: 10,
                                border: "1px solid rgba(130, 89, 239, 0.4)",
                                cursor: "pointer",
                                fontWeight: 700,
                                fontSize: 13,
                                color: "#fff",
                                background: "rgba(130, 89, 239, 0.18)",
                              }}
                            >
                              Publish page
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTweakDraft(draft);
                                inputRef.current?.focus();
                              }}
                              style={{
                                flex: 1,
                                padding: "10px 12px",
                                borderRadius: 10,
                                border: "1px solid rgba(255, 255, 255, 0.18)",
                                cursor: "pointer",
                                fontWeight: 700,
                                fontSize: 13,
                                color: "#fff",
                                background: "rgba(255, 255, 255, 0.07)",
                              }}
                            >
                              <PencilSvg size={13} /> Tweak
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => inputRef.current?.focus()}
                            style={{
                              marginTop: 6,
                              width: "100%",
                              padding: "8px 12px",
                              borderRadius: 10,
                              border: "1px solid rgba(255, 255, 255, 0.16)",
                              cursor: "pointer",
                              fontWeight: 600,
                              fontSize: 13,
                              color: "#d9ccff",
                              background: "transparent",
                            }}
                          >
                            Keep editing in chat
                          </button>
                        </>
                      )}
                      {m.fallback === true && draft == null && (
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            marginTop: 8,
                          }}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              retryLast();
                            }}
                            style={{
                              flex: 1,
                              padding: "10px 12px",
                              borderRadius: 10,
                              border: "1px solid rgba(130, 89, 239, 0.4)",
                              cursor: "pointer",
                              fontWeight: 700,
                              fontSize: 13,
                              color: "#fff",
                              background: "rgba(130, 89, 239, 0.18)",
                            }}
                          >
                            Try again
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              window.location.href = "/builder";
                            }}
                            style={{
                              flex: 1,
                              padding: "10px 12px",
                              borderRadius: 10,
                              border: "1px solid rgba(255, 255, 255, 0.18)",
                              cursor: "pointer",
                              fontWeight: 700,
                              fontSize: 13,
                              color: "#fff",
                              background: "rgba(255, 255, 255, 0.07)",
                            }}
                          >
                            Open the builder →
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <span style={{ whiteSpace: "pre-wrap" }}>{m.content}</span>
                  )}
                </div>
              );
            })}
            {busy && (
              <div
                style={{
                  alignSelf: "flex-start",
                  padding: "10px 12px",
                  borderRadius: "14px 14px 14px 4px",
                  border: "1px solid rgba(255, 255, 255, 0.09)",
                  background: "rgba(255, 255, 255, 0.055)",
                  color: "#fff",
                  fontSize: 13.5,
                }}
                aria-label="Buddy is thinking"
              >
                <span className="agent-chat-dots" aria-hidden="true">
                  ● ● ●
                </span>
                <span className="agent-chat-sr">Buddy is typing.</span>
              </div>
            )}
            {/* Async paid build in flight: live progress while the widget
                drives start -> poll -> deliver. The payment is consumed only
                when the finished draft is delivered below. */}
            {buildJob && (
              <div
                style={{
                  alignSelf: "flex-start",
                  maxWidth: "92%",
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: "14px 14px 14px 4px",
                  border: "1px solid rgba(130, 89, 239, 0.45)",
                  background: "rgba(130, 89, 239, 0.12)",
                  color: "#fff",
                  fontSize: 13.5,
                }}
                role="status"
                aria-label="Building your page"
              >
                <div style={{ fontWeight: 700, marginBottom: 8 }}>
                  <HammerSvg size={15} /> Building your page…
                </div>
                <div
                  style={{
                    height: 8,
                    borderRadius: 4,
                    background: "rgba(255, 255, 255, 0.12)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.round(buildJob.progress * 100)}%`,
                      height: "100%",
                      borderRadius: 4,
                      background:
                        "linear-gradient(118deg, #8259ef, #b45cf0)",
                      transition: "width 0.6s ease",
                    }}
                  />
                </div>
                <div
                  style={{
                    marginTop: 7,
                    fontSize: 12,
                    color: "rgba(232, 234, 240, 0.75)",
                  }}
                >
                  {buildJob.note}
                </div>
              </div>
            )}
          </div>

          {/* Free visual-mock preview (placeholder art — not the paid build).
              The mock renders with BuddyDraftPreview but never gets the
              "Open in Builder" / "Publish" buttons: those stay on the paid
              draft's card. */}
          {previewDraft && (
            <div
              style={{
                padding: "10px 12px",
                borderTop: "1px solid rgba(61, 220, 132, 0.25)",
                background: "rgba(61, 220, 132, 0.06)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  <EyeSvg size={13} /> Preview{" "}
                  <span
                    style={{
                      fontWeight: 400,
                      color: "rgba(232, 234, 240, 0.6)",
                      fontSize: 12,
                    }}
                  >
                    {previewsLeft != null && previewsLeft > 0
                      ? `· ${previewsLeft} free ${
                          previewsLeft === 1 ? "tweak" : "tweaks"
                        } left`
                      : "· free previews used"}
                  </span>
                </strong>
                <button
                  type="button"
                  aria-label="Dismiss preview"
                  onClick={() => {
                    setPreviewDraft(null);
                    setPreviewsLeft(null);
                    setTweakingPreview(false);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "none",
                    border: "none",
                    color: "rgba(232, 234, 240, 0.6)",
                    cursor: "pointer",
                    fontSize: 14,
                    padding: 4,
                  }}
                >
                  <IconClose size={15} />
                </button>
              </div>
              <PreviewErrorBoundary>
                <BuddyDraftPreview page={previewDraft} />
              </PreviewErrorBoundary>
              {previewsLeft != null && previewsLeft > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setTweakingPreview(true);
                    inputRef.current?.focus();
                  }}
                  style={{
                    marginTop: 8,
                    width: "100%",
                    padding: "10px 12px",
                    borderRadius: 10,
                    border: "1px solid rgba(255, 255, 255, 0.18)",
                    cursor: "pointer",
                    fontWeight: 700,
                    fontSize: 13,
                    color: "#fff",
                    background: "rgba(255, 255, 255, 0.07)",
                  }}
                >
                  <PencilSvg size={13} /> Tweak this preview
                </button>
              ) : (
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 12.5,
                    color: "rgba(232, 234, 240, 0.75)",
                    lineHeight: 1.5,
                  }}
                >
                  This mock uses placeholder art. Pay 1 HBAR below and
                  I&apos;ll build the real page with custom AI artwork.
                </div>
              )}
            </div>
          )}

          {/* Quick-reply chips: greeting entry points. Tapping one posts
              it as the user's message; they dismiss after the first
              user turn (Skype pattern — no stale taps). Free text always
              stays available. On a blockpage the page's own chips come
              first (questions about this page, answered from its live
              blocks); Buddy's chips are explicit Buddy flows. */}
          {!msgs.some((m) => m.role === "user") && (
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                padding: "10px 12px 0",
              }}
            >
              {pageChips.map((label) => (
                <button
                  key={label}
                  type="button"
                  disabled={busy}
                  onClick={() => void sendMessage(label)}
                  style={{
                    padding: "8px 14px",
                    minHeight: 44,
                    borderRadius: 999,
                    border: "1px solid rgba(255, 255, 255, 0.18)",
                    background: "rgba(255, 255, 255, 0.06)",
                    color: "#e8eaf0",
                    fontSize: 13,
                    cursor: busy ? "default" : "pointer",
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  {label}
                </button>
              ))}
              {GREETING_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy}
                  onClick={() => void sendMessage(chip.label, undefined, false, true)}
                  style={{
                    padding: "8px 14px",
                    minHeight: 44,
                    borderRadius: 999,
                    border: "1px solid rgba(130, 89, 239, 0.55)",
                    background: "rgba(130, 89, 239, 0.14)",
                    color: "#d9ccff",
                    fontSize: 13,
                    cursor: busy ? "default" : "pointer",
                    opacity: busy ? 0.5 : 1,
                    alignItems: "center",
                    gap: 7,
                  }}
                >
                  <ChipIcon icon={chip.icon} />
                  {chip.label}
                </button>
              ))}
              {/* Seasonal chip: only while the season is active. Same
                  contract as the rest — posts its label, dismisses
                  after the first user turn. */}
              {isSeasonActive() && (
                <button
                  key={SEASONAL_CHIP.label}
                  type="button"
                  disabled={busy}
                  onClick={() => void sendMessage(SEASONAL_CHIP.label, undefined, false, true)}
                  style={{
                    padding: "8px 14px",
                    minHeight: 44,
                    borderRadius: 999,
                    border: "1px solid rgba(47, 174, 106, 0.55)",
                    background: "rgba(47, 174, 106, 0.14)",
                    color: "#c9f2d8",
                    fontSize: 13,
                    cursor: busy ? "default" : "pointer",
                    opacity: busy ? 0.5 : 1,
                    alignItems: "center",
                    gap: 7,
                  }}
                >
                  <ChipIcon icon={SEASONAL_CHIP.icon} />
                  {SEASONAL_CHIP.label}
                </button>
              )}
            </div>
          )}

          {/* Input */}
          {paywall && (
            <div
              style={{
                padding: "10px 12px",
                borderTop: "1px solid rgba(130, 89, 239, 0.2)",
                background: "rgba(130, 89, 239, 0.08)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <strong style={{ fontSize: 13 }}><IconWallet size={13} /> Build payment</strong>
                <button
                  type="button"
                  aria-label="Dismiss build payment panel"
                  onClick={() => {
                    setPaywall(null);
                    stopCreditPoll();
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "none",
                    border: "none",
                    color: "rgba(232, 234, 240, 0.6)",
                    cursor: "pointer",
                    fontSize: 14,
                    padding: 4,
                  }}
                >
                  <IconClose size={15} />
                </button>
              </div>
              {paywall === "anon" ? (
                <div
                  style={{
                    fontSize: 12.5,
                    color: "rgba(232, 234, 240, 0.85)",
                    lineHeight: 1.5,
                  }}
                >
                  A custom blockpage build is 1 HBAR and needs a connected
                  wallet. Connect your wallet (top-right), then tap Check
                  again.
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      onClick={() => startCreditPoll()}
                      style={{
                        padding: "9px 14px",
                        minHeight: 44,
                        borderRadius: 10,
                        border: "1px solid rgba(130, 89, 239, 0.4)",
                        cursor: "pointer",
                        fontWeight: 700,
                        fontSize: 13,
                        color: "#fff",
                        background: "rgba(130, 89, 239, 0.18)",
                      }}
                    >
                      Check again
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <BuddyPayButton onPaid={() => startCreditPoll()} />
                  <div
                    style={{
                      marginTop: 8,
                      fontSize: 12,
                      color: "rgba(232, 234, 240, 0.75)",
                      lineHeight: 1.5,
                    }}
                  >
                    {credit === null
                      ? "Checking payment status…"
                      : !credit.signedIn
                        ? "No wallet signed in yet — sign in to check your credit."
                        : credit.hasCredit
                          ? "✅ Payment detected — say “go” and I'll start building."
                          : "No build credit detected yet — pay above and I'll pick it up automatically."}
                  </div>
                </>
              )}
            </div>
          )}
          {tweakingPreview && previewDraft && (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "8px 12px",
                borderTop: "1px solid rgba(61, 220, 132, 0.25)",
                background: "rgba(61, 220, 132, 0.07)",
                fontSize: 12.5,
                color: "rgba(232, 234, 240, 0.9)",
              }}
            >
              <span><EyeSvg size={13} /> Tweaking your preview — tell me what to change.</span>
              <button
                type="button"
                aria-label="Stop tweaking preview"
                onClick={() => setTweakingPreview(false)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "none",
                  border: "none",
                  color: "rgba(232, 234, 240, 0.6)",
                  cursor: "pointer",
                  fontSize: 14,
                  padding: 4,
                }}
              >
                <IconClose size={15} />
              </button>
            </div>
          )}
          {tweakDraft && (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "8px 12px",
                borderTop: "1px solid rgba(130, 89, 239, 0.2)",
                background: "rgba(61, 220, 132, 0.07)",
                fontSize: 12.5,
                color: "rgba(232, 234, 240, 0.9)",
              }}
            >
              <span>
                <PencilSvg size={13} /> Refining your draft — tell me what to change.{" "}
                <strong>@{tweakDraft.username}</strong>
              </span>
              <button
                type="button"
                aria-label="Stop refining draft"
                onClick={() => setTweakDraft(null)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "none",
                  border: "none",
                  color: "rgba(232, 234, 240, 0.6)",
                  cursor: "pointer",
                  fontSize: 14,
                  padding: 4,
                }}
              >
                <IconClose size={15} />
              </button>
            </div>
          )}
          {freeLeft !== null && freeLeft > 0 && (
            <div
              style={{
                padding: "6px 12px 0",
                fontSize: 11,
                color: "rgba(232, 234, 240, 0.55)",
              }}
            >
              {freeLeft} free {freeLeft === 1 ? "message" : "messages"} left —{" "}
              Voicescape &amp; blockchain questions are always free
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            style={{
              display: "flex",
              gap: 8,
              padding: 10,
              borderTop: "1px solid rgba(130, 89, 239, 0.2)",
            }}
          >
            {/* Voice input (Phase 4): the mic is an input mode in this
                panel, not a second widget. While listening the live
                transcript shows below; the spoken answer lands in the
                thread as Buddy's reply. Unsupported browsers lean on
                typed input — the universal fallback. */}
            {voice.supported && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (voice.listening) voice.stopListening();
                  else voice.startListening();
                }}
                aria-label={voice.listening ? "Stop listening" : "Speak to Buddy"}
                aria-pressed={voice.listening}
                title={voice.listening ? "Stop listening" : "Speak to Buddy"}
                style={{
                  flex: "0 0 auto",
                  width: 44,
                  minHeight: 44,
                  borderRadius: 12,
                  border: voice.listening
                    ? "1px solid rgba(239, 68, 68, 0.7)"
                    : "1px solid rgba(255, 255, 255, 0.09)",
                  background: voice.listening ? "#ef4444" : "#0d111a",
                  color: "#fff",
                  cursor: busy ? "default" : "pointer",
                  opacity: busy ? 0.5 : 1,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {voice.listening ? <StopSvg size={16} /> : <MicSvg size={18} />}
              </button>
            )}
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                tweakDraft
                  ? `Tell Buddy what to change on @${tweakDraft.username}…`
                  : tweakingPreview
                    ? "Tell Buddy what to tweak on the preview…"
                    : INPUT_PLACEHOLDER
              }
              aria-label="Message Blockpage Buddy"
              maxLength={2000}
              style={{
                flex: 1,
                // The mic button shares this row — without minWidth: 0
                // the input's intrinsic width pushes Send past the
                // panel edge on a 375px phone (measured: right 382).
                minWidth: 0,
                borderRadius: 12,
                border: "1px solid rgba(255, 255, 255, 0.09)",
                background: "#0d111a",
                color: "#fff",
                padding: "10px 12px",
                // 16px minimum — iOS Safari auto-zooms on smaller inputs.
                fontSize: 16,
                outline: "none",
              }}
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              style={{
                borderRadius: 10,
                border: "none",
                cursor: "pointer",
                padding: "0 16px",
                minHeight: 44,
                fontSize: 14,
                fontWeight: 700,
                color: "#fff",
                background: "linear-gradient(118deg, #8259ef 0%, #4f46e5 44%, #0031ff 100%)",
                opacity: busy || !input.trim() ? 0.5 : 1,
              }}
            >
              Send
            </button>
          </form>
          {/* Voice status: the live transcript while listening (C10 —
              what was heard stays visible), a mic error line when the
              browser reports one, and the unsupported note. The spoken
              answer itself lands in the thread as Buddy's reply. */}
          {voice.listening && voice.transcript && (
            <p
              aria-live="polite"
              style={{
                margin: 0,
                padding: "0 12px 10px",
                fontSize: 13,
                fontStyle: "italic",
                color: "rgba(232, 234, 240, 0.75)",
              }}
            >
              &ldquo;{voice.transcript}&rdquo;
            </p>
          )}
          {voice.listening && !voice.transcript && (
            <p
              aria-live="polite"
              style={{ margin: 0, padding: "0 12px 10px", fontSize: 13, color: "#ef4444" }}
            >
              Listening…
            </p>
          )}
          {voice.voiceError && (
            <p style={{ margin: 0, padding: "0 12px 10px", fontSize: 13, color: "#f59e0b" }}>
              {voice.voiceError}
            </p>
          )}
          {!voice.supported && (
            <p style={{ margin: 0, padding: "0 12px 10px", fontSize: 12, color: "rgba(232, 234, 240, 0.55)" }}>
              Voice input isn&apos;t supported in this browser — type below instead.
            </p>
          )}
        </div>
      )}

      <style>{`@keyframes agentChatBlink { 0%,100% { opacity: 0.25; } 50% { opacity: 1; } }
.agent-chat-dots { animation: agentChatBlink 1.2s infinite; letter-spacing: 2px; }
@media (prefers-reduced-motion: reduce) { .agent-chat-dots { animation: none; } }
.agent-chat-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.buddy-md > *:last-child { margin-bottom: 0 !important; }
.buddy-md pre code { background: transparent !important; padding: 0 !important; }`}</style>
    </>
  );
}
