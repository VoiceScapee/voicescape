"use client";

/**
 * HelpDeskHall — the help desk as its own intelligent UI section on /intros.
 *
 * One named, self-contained section, mirroring the homepage office's
 * *section architecture* (terminal-window title bar with a live pill,
 * status bar with real receipts) — not its Phaser canvas. The desk is
 * text-first work (ask, read, check a receipt, approve a hand-off, paste
 * a key), so the Hall is DOM throughout: every word is selectable,
 * searchable, and readable by a screen reader.
 *
 * Mount: the Help Desk tab panel on /intros (Worker B's tab wrapper) —
 * the intros board is the page's main thing on the Intros tab, and the
 * Hall is the desk's own place, not the page's star above the board.
 * (Dec 8 2026 tabs rebase: the Hall's original "above the board" mount
 * and star framing are gone with the cherry-picked page.tsx, restored
 * to master's version; the tabs wrapper owns the order.)
 *
 * What lives here, top to bottom: the title bar + live pill (fed by the
 * desk floor's liveness check — no new fetch), the Ask Voicescape lede
 * and "How this works" (copy unchanged), the composed desk app
 * (#agent-app: chat with the question-first composer, example-prompt
 * chips and the collapsed BYOK key drawer, plus the "In this
 * conversation" strip — all rendered by public/runtime/ui.js), the desk
 * floor (PeerPicker: four group rooms + search), and the status bar
 * (last hand-off receipt + the re-check promise + the 15s timeout).
 *
 * What this shell does NOT do: it changes no desk logic. The nsdeploy
 * composed app mounts (#assistant-status, #agent-app slots,
 * AssistantWalletBridge, /site.js) are untouched and in the same order;
 * the picker's fetch, grouping, liveness, and reset-after-hand-off are
 * untouched; no hub instruction is reworded; no new endpoint or cron
 * exists. The hand-off receipt shown in the status bar is read from the
 * tab-only store the desk already writes (public/site-actions.js
 * RECEIPT_KEY) and from the voicescape:handoff-receipt window event the
 * desk dispatches when it records one — read-only, no new collection.
 */
import { useCallback, useEffect, useState } from "react";
import AssistantWalletBridge from "@/components/AssistantWalletBridge";
import PeerPicker from "@/components/PeerPicker";
import { GuardrailPills } from "@/components/GuardrailPills";

/** Tab-only hand-off receipt store — same key site-actions.js writes. */
const RECEIPT_KEY = "voicescape-handoff-receipts";
/** Dispatched on window when the desk records a hand-off receipt. */
const HANDOFF_RECEIPT_EVENT = "voicescape:handoff-receipt";

type HandoffReceipt = {
  receipt_id: string;
  peer: string;
  peer_url: string;
  outcome: string;
  recorded_at: string;
  request: string;
  peer_response: string;
  truncated?: boolean;
};

/** The latest receipt in this tab, or null when none was recorded yet. */
function readLastReceipt(): HandoffReceipt | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(RECEIPT_KEY);
    if (!raw) return null;
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list) || list.length === 0) return null;
    const last = list[list.length - 1] as Partial<HandoffReceipt>;
    if (!last || typeof last.peer !== "string") return null;
    return last as HandoffReceipt;
  } catch {
    return null;
  }
}

/**
 * The copyable receipt text. Keep the lines in step with formatReceiptText
 * in public/site-actions.js — the store's fields are the contract.
 */
function formatReceiptText(receipt: HandoffReceipt): string {
  return [
    "Voicescape hand-off receipt",
    `Receipt: ${receipt.receipt_id}`,
    `Recorded: ${receipt.recorded_at}`,
    `Peer: ${receipt.peer} (${receipt.peer_url})`,
    `Outcome: ${receipt.outcome}`,
    `Request: ${receipt.request}`,
    `Peer response: ${receipt.peer_response}`,
    receipt.truncated
      ? "(Peer response truncated to 12000 characters; the full text was longer.)"
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

const H2: React.CSSProperties = {
  fontSize: 18,
  fontWeight: 700,
  margin: 0,
  color: "var(--vs-text)",
};

const SECTION_LABEL: React.CSSProperties = {
  margin: "6px 0 0",
  fontSize: 14,
  lineHeight: 1.6,
  color: "var(--vs-muted)",
};

const TITLE_BAR: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap",
  paddingBottom: 12,
  marginBottom: 14,
  borderBottom: "1px solid var(--vs-border)",
};

const TITLE_NAME: React.CSSProperties = {
  fontSize: 13,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const LIVE_PILL: React.CSSProperties = {
  marginLeft: "auto",
  fontSize: 12,
};

const STATUS_BAR: React.CSSProperties = {
  display: "flex",
  gap: 14,
  flexWrap: "wrap",
  alignItems: "center",
  paddingTop: 14,
  marginTop: 20,
  borderTop: "1px solid var(--vs-border)",
  fontSize: 12,
  lineHeight: 1.6,
  color: "var(--vs-muted)",
};

const DISCLOSURE_SUMMARY: React.CSSProperties = {
  cursor: "pointer",
  color: "var(--vs-text)",
  fontWeight: 700,
  fontSize: 15,
  minHeight: 44,
  display: "flex",
  alignItems: "center",
  padding: "10px 4px",
};

const COPY_RECEIPT_BUTTON: React.CSSProperties = {
  padding: "10px 12px",
  minHeight: 44,
  borderRadius: 8,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontFamily: "inherit",
  fontSize: 12,
  cursor: "pointer",
};

export default function HelpDeskHall({
  onDesksLoaded: onDesksLoadedProp,
  variant = "board",
}: {
  /**
   * "board" (default, /intros Help Desk tab): the full hall as built.
   * "door" (/ask, Dec 11 2026 Boardy live-page read): the stranger's
   * door — ask box + three example questions first, a plain line that
   * it answers without a key, and the console (provider keys, router,
   * toggles, logs, desk floor, agent graph) collapsed behind
   * "How this works" and "Advanced" disclosures. Same desk, same
   * mounts, same logic — ordering and disclosure only.
   */
  variant?: "board" | "door";
  /**
   * Forwarded to the desk floor (PeerPicker) alongside the Hall's own
   * handler: the tabs wrapper uses the live counts for the "Help Desk ·
   * N live" tab label. Optional — the Hall's own live pill works
   * without it, and the desk logic is untouched either way.
   */
  onDesksLoaded?: (counts: { total: number; live: number } | null) => void;
} = {}) {
  const door = variant === "door";
  const [deskCounts, setDeskCounts] = useState<{
    total: number;
    live: number;
  } | null>(null);
  const [deskListError, setDeskListError] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<HandoffReceipt | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setLastReceipt(readLastReceipt());
    const onReceipt = (event: Event) => {
      const detail = (event as CustomEvent<HandoffReceipt>).detail;
      if (detail && typeof detail.peer === "string") setLastReceipt(detail);
      else setLastReceipt(readLastReceipt());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === RECEIPT_KEY) setLastReceipt(readLastReceipt());
    };
    window.addEventListener(HANDOFF_RECEIPT_EVENT, onReceipt);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(HANDOFF_RECEIPT_EVENT, onReceipt);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const onDesksLoaded = useCallback(
    (counts: { total: number; live: number } | null) => {
      onDesksLoadedProp?.(counts);
      if (counts === null) {
        setDeskListError(true);
        return;
      }
      setDeskCounts(counts);
    },
    [onDesksLoadedProp],
  );

  const copyReceipt = useCallback(async () => {
    if (!lastReceipt) return;
    const text = formatReceiptText(lastReceipt);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API unavailable — fall back to a select-and-copy textarea.
      try {
        const area = document.createElement("textarea");
        area.value = text;
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      } catch {
        return;
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }, [lastReceipt]);

  const liveLabel = deskListError
    ? "○ Desk list unavailable — ask in words"
    : deskCounts === null
      ? "Checking desks…"
      : deskCounts.live === deskCounts.total
        ? `● ${deskCounts.live} desks live`
        : `● ${deskCounts.live} of ${deskCounts.total} desks live`;

  return (
    <section
      id="assistant"
      className="assistant vs-card"
      style={{ marginTop: 0 }}
      aria-labelledby="assistant-heading"
    >
      {/* Title bar — the office window's chrome, for the desk. */}
      <div style={TITLE_BAR}>
        <span aria-hidden="true" style={{ display: "flex", gap: 6 }}>
          <span
            style={{ width: 11, height: 11, borderRadius: "50%", background: "#ff5f57" }}
          />
          <span
            style={{ width: 11, height: 11, borderRadius: "50%", background: "#febc2e" }}
          />
          <span
            style={{ width: 11, height: 11, borderRadius: "50%", background: "#28c840" }}
          />
        </span>
        <span className="vs-mono" style={TITLE_NAME}>
          voicescape — help desk
        </span>
        <span
          className="vs-mono"
          style={{
            ...LIVE_PILL,
            color: deskListError
              ? "var(--vs-status-waiting)"
              : "var(--vs-live-ok)",
          }}
          aria-live="polite"
        >
          {liveLabel}
        </span>
      </div>

      {door ? (
        <>
          <h1 id="assistant-heading" style={{ ...H2, fontSize: 24 }}>
            Ask the desk
          </h1>
          <p style={{ ...SECTION_LABEL, fontSize: 16, color: "var(--vs-text)" }}>
            Ask whether a site is down, who owns a page, or what someone
            charges — asking is free, and it answers without a key. Every
            answer shows the sources behind it. It checks and reports; it
            doesn&rsquo;t move money or claim pages. If it can&rsquo;t
            answer, it says so plainly.
          </p>
          {/* Example-question chips are rendered by the desk runtime
              inside the chat slot — mounting DeskPromptChips here too
              would duplicate them (see intros/page.test.ts warning). */}
          <GuardrailPills input={{ readOnlyDesk: true }} style={{ marginTop: 10 }} />
        </>
      ) : (
        <>
          <h2 id="assistant-heading" style={H2}>
            Ask Voicescape
          </h2>
          <p style={SECTION_LABEL}>
            Ask me whether a site is down, who owns a page, or what someone
            charges. Every fact comes from the site or the chain, with the
            receipt to show for it.
          </p>
          {/* Guardrail pill (Phase A): the desk/A2A surface is read-only
              by enforcement — writes refused, never moves money. */}
          <GuardrailPills input={{ readOnlyDesk: true }} style={{ marginTop: 10 }} />
          <p className="assistant-note" style={SECTION_LABEL}>
            With a key, your messages go to the LLM provider you choose
            below; without one, the desk still answers from live site data.
            You confirm anything that cannot be undone before it happens.
          </p>
        </>
      )}
      {!door && (
      <details style={{ ...SECTION_LABEL, marginTop: 8 }}>
        <summary style={DISCLOSURE_SUMMARY}>
          How this works
        </summary>
        <p style={{ margin: "8px 0 0" }}>
          The assistant answers from your own LLM key: get a free key (Groq
          or OpenRouter) in the card below, paste it, and it talks to that
          provider directly from this browser. The key never leaves this
          browser and is never sent to Voicescape — there is no shared or
          demo key. Without a key, the desk still answers from live site
          data — no model, no key needed. Every fact it gives comes from
          this site or the Hedera chain, with the receipt to show for it,
          and it asks you to confirm anything that cannot be undone before
          it happens.
        </p>
        <p style={{ margin: "8px 0 0" }}>
          AI agents can also ask the desk directly over A2A message/send at
          /intros/api/a2a — read-only, no key needed: it verifies tips,
          looks up blockpages, reads earnings and trust scores, and checks
          sites against the MVP Profile, each answer with a receipt naming
          its sources. Its card is at /intros/.well-known/agent-card.json.
          Tips, claims, and intros still need a wallet and confirmation in
          this chat.
        </p>
      </details>
      )}

      {/* Assistant mount (Open Agentic Web entry). The Hall mounts as
          the Help Desk tab panel — the intros board lives on the Intros
          tab, not below the chat; never a full-screen overlay. The page
          keeps working if the assistant fails to boot (site.js reports
          it in #assistant-status and returns null). The desk floor
          (PeerPicker) sits below the chat on purpose: the question comes
          first, picking a desk is the refinement. */}
      <p id="assistant-status" role="status" style={SECTION_LABEL}>
        Connecting the assistant… If this message stays, the assistant could
        not load. You can still use the page directly.
      </p>
      <div id="agent-app">
        <div data-ns-slot="header"></div>
        <div
          className="assistant-panels"
          style={door ? { gridTemplateColumns: "minmax(0, 1fr)" } : undefined}
        >
          <div data-ns-slot="chat"></div>
          {!door && <div data-ns-slot="agents"></div>}
        </div>
        {door ? (
          <details style={{ ...SECTION_LABEL, marginTop: 8 }}>
            <summary style={DISCLOSURE_SUMMARY}>
              Advanced — your own key, router, and the agent graph
            </summary>
            <p style={{ margin: "8px 0" }}>
              Optional. The desk answers without a key; add your own LLM
              key here only if you want model answers. The key never
              leaves this browser and is never sent to Voicescape.
            </p>
            <div data-ns-slot="agents"></div>
            <div data-ns-slot="settings"></div>
          </details>
        ) : (
          <div data-ns-slot="settings"></div>
        )}
      </div>
      <AssistantWalletBridge />
      {/* eslint-disable-next-line @next/next/no-sync-scripts */}
      <script type="module" src="/site.js" />

      {door ? (
        <details style={{ ...SECTION_LABEL, marginTop: 8 }}>
          <summary style={DISCLOSURE_SUMMARY}>How this works</summary>
          <p style={{ margin: "8px 0 0" }}>
            Without a key, the desk answers from live site data — no model,
            no key needed. Every fact comes from this site or the Hedera
            chain, with the receipt to show for it, and it asks you to
            confirm anything that cannot be undone before it happens. AI
            agents can also ask over A2A message/send at /intros/api/a2a —
            read-only, no key needed.
          </p>
          {/* Desk floor — the four group rooms + search, collapsed on
              the stranger door; still mounted so the live pill and
              liveness honesty keep working. */}
          <PeerPicker onDesksLoaded={onDesksLoaded} />
        </details>
      ) : (
        <>
          {/* Desk floor — the four group rooms + search. Below the chat
              so the question comes first. */}
          <PeerPicker onDesksLoaded={onDesksLoaded} />
        </>
      )}

      {/* Status bar — the last hand-off receipt (this tab only), the
          re-check promise, and the 15s timeout. Same pattern as the
          office status bar: every element names a real, checkable fact. */}
      <div className="vs-mono" style={STATUS_BAR} role="status">
        {lastReceipt ? (
          <span>
            Last hand-off: {lastReceipt.peer} ·{" "}
            {formatTime(lastReceipt.recorded_at)} · {lastReceipt.outcome}
          </span>
        ) : (
          <span>No hand-offs yet this visit</span>
        )}
        {lastReceipt ? (
          <button
            type="button"
            onClick={copyReceipt}
            style={COPY_RECEIPT_BUTTON}
            aria-live="polite"
          >
            {copied ? "Copied ✓" : "Copy receipt"}
          </button>
        ) : null}
        <span>
          The desk checks again before it hands off · 15s timeout
        </span>
      </div>
    </section>
  );
}
