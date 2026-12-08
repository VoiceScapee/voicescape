/**
 * Desk example-prompt chips (Idea 3) — UI strings only.
 *
 * A tap fills the ask box with the prompt text and submits it through
 * the exact same path as a typed question (set #ns-input, click
 * #ns-send): no special-case routing, no instruction change, no new
 * model call shape. The chips work with no key (the deterministic
 * read-only path) and with a key (through the LLM, as a typed question
 * would) — same behavior, no fork.
 *
 * The set is verified live against the no-key desk (Dec 7 2026): each
 * question returns a checked live answer, not the fallback. Three of
 * the plan's first-draft wordings did NOT verify — "Is Danny's tipping
 * real?" and "Check how tipping works" fall to the desk fallback, and
 * "Show me the newest agent intros" is misread as a blockpage lookup
 * for "/intros" — so those slots use the desk's own suggested
 * phrasings ("Who is in the directory?", "What is danny's trust
 * score?") instead. The desk's routing is untouched; only the chip
 * strings changed to questions the desk already answers.
 */

export const DESK_PROMPT_CHIPS: string[] = [
  "Show me the most recent tip and verify it",
  "Check whether a site follows the MVP Profile",
  "How do I claim a username?",
  "Who is in the directory?",
  "What is danny's trust score?",
];

export type PromptDocument = {
  querySelector(selector: string): {
    value?: string;
    click?: () => void;
    focus?: () => void;
    dispatchEvent?: (event: unknown) => void;
  } | null;
};

const INPUT_SELECTOR = "#ns-input";
const SEND_SELECTOR = "#ns-send";

/** One attempt: fill the ask box and send, if the runtime has booted. */
function trySubmit(text: string, doc: PromptDocument): boolean {
  const input = doc.querySelector(INPUT_SELECTOR);
  const send = doc.querySelector(SEND_SELECTOR);
  if (!input || !send || typeof input.value !== "string") return false;
  try {
    input.value = text;
    if (typeof input.dispatchEvent === "function" && typeof Event !== "undefined") {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (typeof input.focus === "function") input.focus();
    if (typeof send.click === "function") send.click();
    return true;
  } catch {
    return false;
  }
}

/**
 * Submit a chip prompt through the desk's own send path. The runtime
 * boots asynchronously, so a tap before it exists retries briefly;
 * resolves false when the ask box never appears (the caller says so
 * plainly instead of pretending the question went out).
 */
export async function submitDeskPrompt(
  text: string,
  doc: PromptDocument | null = typeof document !== "undefined" ? document : null,
  waitMs = 5000,
): Promise<boolean> {
  if (!doc) return false;
  if (trySubmit(text, doc)) return true;
  const started = Date.now();
  while (Date.now() - started < waitMs) {
    await new Promise((r) => setTimeout(r, 250));
    if (trySubmit(text, doc)) return true;
  }
  return false;
}
