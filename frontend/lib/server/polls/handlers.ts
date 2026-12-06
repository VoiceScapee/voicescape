/**
 * Voicescape — poll handlers (webseries blocks).
 *
 * Free, no-pay votes that decide something real (e.g. the next episode's
 * topic). Handlers are Next-agnostic and take injectable deps so they
 * stay directly unit-testable.
 *
 * Vote rule (E11): one vote per IP per poll — a second vote from the
 * same IP is rejected, honestly, with the choice already made. No
 * wallet, no fee, no pay-to-vote, ever. A poll ending with zero votes
 * picks nothing and says so; a tie at the top is broken by Brandon
 * (the renderer says so — the server never invents a winner).
 */

import { getKvStore, type KvStore } from "../store";
import { defaultAuthPort, type VerifyOptions, type VerifyResult } from "../townhall/auth";
import { codeWriteCap } from "../code-write-cap";
import {
  getPollResults as storeResults,
  hasVoted,
  hashIp,
  hashPageIdentity,
  recordVote,
  type PollResults,
} from "./store";

export interface PollDeps {
  store: KvStore;
  /** Optional auth port — only needed for sign-in-code identity votes. */
  auth?: { verifySession(cred: unknown, opts?: VerifyOptions): Promise<VerifyResult> };
}

export function defaultPollDeps(): PollDeps {
  return { store: getKvStore(), auth: defaultAuthPort() };
}

export type HandlerResult = { status: number; json: unknown };

const err = (status: number, error: string): HandlerResult => ({ status, json: { error } });

/** Page usernames: lowercase, tight charset. */
export function normalizePage(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const p = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(p) ? p : null;
}

/** Poll ids: author-chosen slugs, or a slug of the question. */
export function normalizePollId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const id = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? id : null;
}

function validOptions(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const options = input
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().slice(0, 80))
    .filter((x) => x.length > 0)
    .slice(0, 6);
  return options.length >= 2 ? options : null;
}

export interface PollResultsResponse extends PollResults {
  /** The caller's own choice, when this IP already voted. */
  votedOption: number | null;
}

export async function getPoll(
  deps: PollDeps,
  pageInput: unknown,
  pollIdInput: unknown,
  ip: string,
  auth?: unknown,
): Promise<HandlerResult> {
  const page = normalizePage(pageInput);
  const pollId = normalizePollId(pollIdInput);
  if (!page || !pollId) return err(400, "unknown page or poll");
  const results = await storeResults(deps.store, page, pollId);
  // A code session's own choice first (identity vote), else the IP vote.
  // An invalid session on a public read just falls back to the IP —
  // never a 401 here.
  let votedOption: number | null = null;
  if (auth != null && deps.auth) {
    const v = await deps.auth.verifySession(auth, { allowCode: true }).catch(() => null);
    if (v?.ok && v.session.authMethod === "code" && v.session.username) {
      votedOption = await hasVoted(deps.store, page, pollId, hashPageIdentity(v.session.username));
    }
  }
  if (votedOption === null) {
    votedOption = await hasVoted(deps.store, page, pollId, hashIp(ip));
  }
  return {
    status: 200,
    json: { ...results, votedOption } satisfies PollResultsResponse,
  };
}

export async function castVote(
  deps: PollDeps,
  pageInput: unknown,
  pollIdInput: unknown,
  input: { optionIndex?: unknown; options?: unknown },
  ip: string,
  auth?: unknown,
): Promise<HandlerResult> {
  const page = normalizePage(pageInput);
  const pollId = normalizePollId(pollIdInput);
  if (!page || !pollId) return err(400, "unknown page or poll");
  const options = validOptions(input.options);
  if (!options) return err(400, "a poll needs 2–6 options");
  if (
    typeof input.optionIndex !== "number" ||
    !Number.isInteger(input.optionIndex) ||
    input.optionIndex < 0 ||
    input.optionIndex >= options.length
  ) {
    return err(400, "pick one of the options");
  }
  // Optional identity: a per-page sign-in-code session votes as its page
  // (one vote per page), not per IP. Wallet sessions keep IP votes,
  // status quo — a wallet token carries no username. A code vote records
  // BOTH the identity hash and the IP hash, so one person can't vote
  // twice by switching between signed-in and anonymous.
  let voterHashes: string[] = [hashIp(ip)];
  if (auth != null && deps.auth) {
    const v = await deps.auth.verifySession(auth, { allowCode: true });
    if (!v.ok) return err(401, v.error);
    if (v.session.authMethod === "code" && v.session.username) {
      voterHashes = [hashPageIdentity(v.session.username), hashIp(ip)];
      const capHit = await codeWriteCap(v.session, deps.store);
      if (capHit) return err(capHit.status, capHit.error);
    }
  }
  const outcome = await recordVote(
    deps.store,
    page,
    pollId,
    options,
    input.optionIndex,
    voterHashes,
  );
  if (outcome.status === "already-voted") {
    return {
      status: 409,
      json: {
        error: "you already voted in this poll",
        votedOption: outcome.votedOption,
      },
    };
  }
  if (outcome.status === "options-mismatch") {
    return {
      status: 409,
      json: {
        error:
          "this poll's options changed since voting started — the page owner needs a new poll id",
      },
    };
  }
  const votedOption = input.optionIndex;
  return { status: 200, json: { ...outcome.results, votedOption } satisfies PollResultsResponse };
}
