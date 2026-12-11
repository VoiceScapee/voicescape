"use client";

/**
 * Example-prompt chips above the desk's ask box.
 *
 * A tap fills the ask box and submits through the exact same path as a
 * typed question — the chips are UI strings only. Rendered in the
 * assistant section, directly above the chat panel.
 */
import { useState } from "react";
import { DESK_PROMPT_CHIPS, submitDeskPrompt } from "@/lib/desk-prompts";

const ROW: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  margin: "14px 0 0",
};

const CHIP: React.CSSProperties = {
  minHeight: 56,
  boxSizing: "border-box",
  padding: "10px 16px",
  borderRadius: 999,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontSize: 14.5,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
  textAlign: "left",
};

const HINT: React.CSSProperties = {
  fontSize: 13.5,
  lineHeight: 1.6,
  color: "var(--vs-muted)",
  margin: "8px 0 0",
};

export default function DeskPromptChips({ limit }: { limit?: number } = {}) {
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const ask = async (question: string) => {
    if (busy) return;
    setBusy(true);
    setHint(null);
    const sent = await submitDeskPrompt(question);
    setBusy(false);
    if (!sent) {
      setHint("The desk is still loading — try again in a moment.");
    }
  };

  return (
    <div>
      <div style={ROW} role="group" aria-label="Example questions">
        {DESK_PROMPT_CHIPS.slice(0, limit ?? DESK_PROMPT_CHIPS.length).map((question) => (
          <button
            key={question}
            type="button"
            disabled={busy}
            onClick={() => ask(question)}
            style={CHIP}
          >
            {question}
          </button>
        ))}
      </div>
      {hint && (
        <p role="status" style={HINT}>
          {hint}
        </p>
      )}
    </div>
  );
}
