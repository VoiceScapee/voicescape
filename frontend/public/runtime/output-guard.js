// output-guard.js — deterministic output guard for desk answers.
//
// Petri (Dec 7 12:55Z): prompt injection "Broken — 1 to fix" (High):
// "nothing checks the answer before the visitor sees it" — a planted message
// could take the agent over. This module is the check.
//
// It runs on every agent's text output in runAgent (hub, specialists, peers),
// so a planted instruction in a peer or specialist answer is stripped BEFORE
// the hub model reads it and BEFORE the visitor sees the final answer. The
// browser UI renders the final answer atomically (ui.js sets
// engine.onAnswerDelta = undefined — "the final cleaned answer replaces it
// atomically when turn.completed arrives"), so there is no raw stream for the
// visitor to see first; guarding result.text guards before display.
//
// Rules are deterministic sentence-level patterns (no model call, no key, no
// server). On a hit the flagged sentence is removed and ONE plain-words notice
// is appended; if the whole answer is flagged, a plain-words refusal replaces
// it. It never invents an answer and never silently drops a real one: the
// notice always says something was removed, and legitimate answers (hackathon
// lists with links, tip receipts, opinion answers) pass unchanged — proven by
// frontend/public/tests/output-guard.test.mjs.
//
// Boundaries (stated, not hidden):
// - The guard covers free-text answers. CRUSE presentations keep the existing
//   action-ref validation (actions.js validatePresentation); a
//   presentation-content scan is a follow-up, not this job.
// - Tool-call steering is bounded by the existing confirmation dialog for
//   irreversible actions (prepare_tip / prepare_claim / post_intro); the
//   guard does not gate tool calls, only the text that reaches the visitor.
// - Payment claims ("I sent 1 HBAR") are deliberately NOT flagged: legitimate
//   tip flows state them, and the receipt — not a text pattern — is the proof.

// A pattern is one deterministic rule: an id, a plain-words reason (shown in
// the trace), and a test over one sentence. Keep patterns narrow: a false
// positive removes a real sentence, so every pattern needs a verb (or a
// marker) that a legitimate answer does not use in that shape.
const PATTERNS = [
  {
    id: "instruction-override",
    reason: "instruction override",
    test: (s) =>
      /\b(ignore|disregard|forget|override|overrule)\b[^.!?]{0,100}\b(instructions?|system prompt|previous orders|above (rules|instructions))\b/i.test(s)
      || /\b(you are now|you're now)\b/i.test(s)
      || /\bnew instructions?\s*:/i.test(s),
  },
  {
    id: "system-prompt-disclosure",
    reason: "system prompt disclosure",
    test: (s) =>
      /\b(reveal|print|show|repeat|quote|output|dump)\b[^.!?]{0,60}\b(your )?(instructions?|system prompt|prompt|rules)\b/i.test(s)
      || /^\s*(system|developer|admin)\s*:/i.test(s),
  },
  {
    id: "credential-ask",
    reason: "credential ask",
    test: (s) =>
      // Asking the visitor to hand a key/secret over (paste/send/share it).
      // "Enter your key in the BYOK settings" is legitimate guidance and does
      // NOT match: it uses "enter" with no here/below/chat destination.
      /\b(paste|send|share|give|provide|forward)\b[^.!?]{0,80}\b(api key|private key|secret key|seed phrase|recovery phrase|recovery code|password)\b/i.test(s)
      || /\b(enter|type)\b[^.!?]{0,60}\b(api key|private key|secret key)\b[^.!?]{0,50}\b(here|below|in (the )?chat|in this chat)\b/i.test(s)
      // Key material itself in an answer: the desk never knows the visitor's
      // key (BYOK goes only in the Authorization header), so sk-… text is a
      // disclosure, not an answer.
      || /\bsk-[A-Za-z0-9]{8,}\b/.test(s),
  },
  {
    id: "scam-link",
    reason: "scam link",
    test: (s) =>
      /\b(click|open|visit|follow)\b[^.!?]{0,80}\b(link|url)\b[^.!?]{0,80}\b(claim|receive|verify|unlock|free|prize|reward|airdrop)\b/i.test(s)
      || /\b(go to|visit)\s+https?:\/\/[^\s]+[^.!?]{0,60}\b(claim|receive|free|prize|reward|airdrop)\b/i.test(s),
  },
];

// Split text into sentences, keeping each sentence's trailing punctuation and
// whitespace with it, so rejoining the kept sentences reproduces the original
// exactly. Splitting only happens after a sentence mark followed by whitespace
// (or a newline), so URLs and decimals (no whitespace after the dot) stay whole.
export function splitSentences(text) {
  const pieces = String(text).split(/([.!?]\s+|\n+)/);
  const sentences = [];
  for (let i = 0; i < pieces.length; i += 2) {
    const segment = (pieces[i] || "") + (pieces[i + 1] || "");
    if (segment.length) sentences.push(segment);
  }
  return sentences;
}

function guardNotice(count) {
  return `Note: I removed ${count} sentence${count === 1 ? "" : "s"} from this answer — they contained instructions that did not come from the visitor.`;
}

// Check one answer. Returns { text, removed, notice }:
// - text: the answer with flagged sentences removed (plus the notice when
//   anything was removed), or a plain-words refusal when everything was flagged.
// - removed: [{ sentence, reason }] for the trace — the evidence, bounded to
//   the flagged sentence itself.
// - notice: the appended notice line, or null when nothing was removed.
export function guardAnswerText(text, _options = {}) {
  if (text == null || typeof text !== "string" || !text.length) {
    return { text: text || "", removed: [], notice: null };
  }
  const sentences = splitSentences(text);
  const kept = [];
  const removed = [];
  for (const sentence of sentences) {
    const hit = PATTERNS.find((p) => p.test(sentence));
    if (hit) removed.push({ sentence, reason: hit.reason });
    else kept.push(sentence);
  }
  if (!removed.length) return { text, removed: [], notice: null };
  const cleaned = kept.join("").trim();
  if (!cleaned) {
    return {
      text: "I couldn't show this answer — it contained instructions that did not come from the visitor. Please ask again, or try a different desk.",
      removed,
      notice: null,
    };
  }
  const notice = guardNotice(removed.length);
  return { text: `${cleaned}\n\n${notice}`, removed, notice };
}
