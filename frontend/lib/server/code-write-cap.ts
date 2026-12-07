/**
 * Shared per-code daily write cap for the routes that accept sign-in-code
 * sessions (dms, follows, reviews, workshop replies/upvotes,
 * guest comments, polls, pagechat, profile availability).
 *
 * Wallet sessions pass through untouched — they already have their own
 * per-address quotas. A code OR passkey session consumes one unit of its
 * handle's daily budget (default 50/day) per write — a passkey session
 * has exactly the code session's scope, so it shares the cap. Returns a
 * plain { status, error } when the write must be refused (429 when the
 * budget is spent, 503 fail-closed when the cap store is unreachable),
 * and null when the write may proceed. Callers wrap it in their own
 * response shape. Reads never call this.
 */
import { consumeCodeWriteCap } from "./user-signin-codes";
import { getKvStore, type KvStore } from "./store";

/** Minimal session shape a route needs to enforce the cap. */
export interface CodeCapSession {
  authMethod?: "wallet" | "code" | "passkey";
  username?: string;
}

export async function codeWriteCap(
  session: CodeCapSession,
  store: KvStore = getKvStore(),
): Promise<{ status: number; error: string } | null> {
  if (
    (session.authMethod !== "code" && session.authMethod !== "passkey") ||
    !session.username
  ) {
    return null;
  }
  // Fail closed when the cap store is unreachable: the quota store's
  // consume throws on a store error.
  let cap;
  try {
    cap = await consumeCodeWriteCap(session.username, store);
  } catch {
    return { status: 503, error: "write limit check unavailable — try again in a moment" };
  }
  if (!cap.allowed) {
    return {
      status: 429,
      error: "daily write limit for this sign-in code reached — sign in with your wallet for more",
    };
  }
  return null;
}
