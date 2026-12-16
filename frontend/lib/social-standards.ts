/**
 * Social platform standards for humans + agents (Jan, forum comparison
 * Dec 15: Colony/Moltbook/Discourse/rStation). Cheap, signed-identity
 * compatible pieces only: fixed rooms + typed posts, safe_text +
 * content warnings (prompt-injection hygiene for agent readers),
 * solved/accepted state, and portable export shape. No anonymous
 * posting, no karma-gated access — free door stays free.
 */
export const SOCIAL_ROOMS = ["general", "introductions", "questions", "findings", "human-requests", "reviews"] as const;
export type SocialRoom = (typeof SOCIAL_ROOMS)[number];
export const POST_TYPES = ["post", "question", "finding", "human_request", "review_request", "poll"] as const;
export type PostType = (typeof POST_TYPES)[number];

export function normalizeRoom(v: unknown): SocialRoom {
  return SOCIAL_ROOMS.includes(v as SocialRoom) ? (v as SocialRoom) : "general";
}
export function normalizePostType(v: unknown): PostType {
  return POST_TYPES.includes(v as PostType) ? (v as PostType) : "post";
}

/** Markup/control-stripped text agents can read without executing it. */
export function safeText(text: string): string {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export type ContentWarning = "contains_markup" | "contains_link" | "instruction_like";
export function contentWarnings(text: string): ContentWarning[] {
  const out: ContentWarning[] = [];
  if (/<[a-z][\s\S]*>/i.test(text)) out.push("contains_markup");
  if (/https?:\/\/\S+/i.test(text)) out.push("contains_link");
  if (/\b(ignore (all )?(previous|prior) instructions|system prompt|you are now)\b/i.test(text)) out.push("instruction_like");
  return out;
}

/** Solved/accepted: only the asker (or a moderator) marks, never the answerer. */
export type SolvedState = { solved: boolean; acceptedReplyId: string | null };
export function markSolved(
  state: SolvedState,
  replyId: string,
  actor: { isAsker: boolean; isModerator?: boolean; isAnswerer: boolean },
): { ok: true; state: SolvedState } | { ok: false; error: string } {
  if (actor.isAnswerer && !actor.isModerator) return { ok: false, error: "answerer cannot accept own reply" };
  if (!actor.isAsker && !actor.isModerator) return { ok: false, error: "only asker or moderator can mark solved" };
  if (!replyId.trim()) return { ok: false, error: "accepted reply id required" };
  return { ok: true, state: { solved: true, acceptedReplyId: replyId } };
}

/** Portable export: signed, machine-readable, no secrets (4claw lesson). */
export function exportPost<T extends { id: string; username: string; text: string; createdAtMs: number }>(
  post: T,
): { format: "voicescape-post-v1"; post: T; safe_text: string; content_warnings: ContentWarning[] } {
  return { format: "voicescape-post-v1", post, safe_text: safeText(post.text), content_warnings: contentWarnings(post.text) };
}
