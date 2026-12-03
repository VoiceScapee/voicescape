/**
 * Read-only HCS-10 registration verifier.
 *
 * Answers: "did this agent actually complete HCS-10 registration?" by
 * checking the four on-chain artifacts every HCS-10 agent needs, using
 * only mirror-node REST reads (no keys, no chain writes, $0):
 *
 *   1. Inbound topic — created by the agent's account, memo parses as an
 *      HCS-10 inbound topic for that account (`hcs-10:0:<ttl>:0:<account>`).
 *   2. Outbound topic — memo parses as HCS-10 outbound (`hcs-10:0:<ttl>:1`).
 *   3. HCS-11 profile — the account memo is `hcs-11:hcs://1/<profileTopic>`
 *      and the profile topic's messages parse as HCS-11 v1.0 with `type: 1`,
 *      `display_name`, `uaid`, matching inbound/outbound topic ids, and
 *      `aiAgent: {type, capabilities: number[], model}`.
 *   4. Registry registration — a spec `register` op
 *      `{"p":"hcs-10","op":"register","account_id":"<account>"}` on the
 *      HCS-10 registry topic (the legacy `operator_id` shape is accepted
 *      for reads only). Reported as `unconfigured` (not a pass, not a
 *      fail) when no registry topic is configured — there is no canonical
 *      mainnet registry topic published in the (Draft) HCS-10 spec, so we
 *      never guess one (see getHcs10RegistryTopic).
 *
 * `verified` is true only when every check passes — with one transitional
 * exception: while no registry topic is configured, the old formula
 * (inbound + outbound only) still applies, so the verifier does not
 * hard-fail before the registry exists. Once configured, `not_found`
 * means `verified: false` and the profile check gates too. The profile
 * is verified via the account memo, never via the register message.
 */

import {
  getHcs10RegistryTopic,
  HCS10_TOPIC_TYPE,
  parseHcs10TopicMemo,
} from "@/lib/hcs10";

/**
 * The KV key for a cached verification result, shared by every writer
 * and reader (the verify route, the directory builder). Keyed by
 * account id — the same result no matter which username resolved to it.
 */
export function verifyCacheKey(accountId: string): string {
  return `agents:verify:mainnet:${accountId}:v1`;
}

/**
 * How long a cached verification result lives (directory-build-timeout
 * fix, 2026-11-29 — the TTL used to be a flat 10 min, shorter than the
 * 15-minute directory build cadence, so every fresh build live-refreshed
 * and re-proved the flag, and a cold build could flip the flag false).
 *
 * Split by verdict, because the two verdicts age differently:
 * - `verified: true` (60 min): a proven registration is append-only on
 *   chain — the register op, the topics, the profile pointer do not
 *   un-happen — so a proven `true` stays true across cold builds and
 *   slow mirror minutes. Only a proven `true` is ever cached long.
 * - `verified: false` (10 min): "not yet proven" must re-prove soon, so
 *   a newly-registered agent flips true at most one short window after
 *   its registration lands.
 * Fail-closed is unchanged: a `true` in the cache is still a `true` that
 * was proven by a full live verification; a failure or timeout still
 * reads `false`, never a stale `true`.
 */
export const VERIFY_CACHE_TTL_MS_TRUE = 60 * 60_000;
export const VERIFY_CACHE_TTL_MS_FALSE = 10 * 60_000;

export function verifyCacheTtlMs(verified: boolean): number {
  return verified ? VERIFY_CACHE_TTL_MS_TRUE : VERIFY_CACHE_TTL_MS_FALSE;
}

export type VerifyNetwork = "mainnet"; // mainnet only — no testnet

export interface TopicCheck {
  ok: boolean;
  topicId: string | null;
  memo: string | null;
  /** Human-readable evidence / reason. */
  detail: string;
  /** Non-failing observation, e.g. memo uses indexed=1 vs spec's 0. */
  note?: string;
}

export interface RegistryCheck {
  status: "confirmed" | "not_found" | "unconfigured";
  topicId: string | null;
  detail: string;
  evidence?: { consensusTimestamp: string; sequenceNumber: string };
}

export interface ProfileCheck {
  ok: boolean;
  /** The profile topic id from the account's hcs-11 memo, or null. */
  profileTopicId: string | null;
  detail: string;
}

export interface VerificationResult {
  username: string | null;
  accountId: string;
  network: VerifyNetwork;
  checks: {
    inboundTopic: TopicCheck;
    outboundTopic: TopicCheck;
    registryRegistration: RegistryCheck;
    profile: ProfileCheck;
  };
  verified: boolean;
}

export class VerifierError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function mirrorBase(network: VerifyNetwork): string {
  return "https://mainnet.mirrornode.hedera.com";
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    // 15 s per fetch (raised from 10 s, 2026-11-29 read-path fix):
    // the verify route's intermittent 502s were this abort firing on
    // slow mirror reads — the 502 body was {"error":"verification
    // failed"} (the route's generic catch), never a mirror 5xx, so the
    // aborts, not mirror errors, were the cause. Measured single-fetch
    // latency on mainnet.mirrornode.hedera.com runs 0.5–3.9 s, so 15 s
    // is ~4x the worst observed fetch, not a guess.
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new VerifierError(502, `mirror node unavailable (${res.status})`);
  }
  return res.json();
}

const ACCOUNT_RE = /^0\.0\.\d+$/;

/**
 * Find the agent's HCS-10 topics: topics associated with the account whose
 * memos parse as HCS-10 inbound (type 0, params == account) / outbound
 * (type 1). Pure predicate over mirror-node topic rows — exported for tests.
 */
export function matchAgentTopics(
  topics: Array<{ topic_id?: string; memo?: string | null }>,
  accountId: string,
): { inbound: { topicId: string; memo: string } | null; outbound: { topicId: string; memo: string } | null } {
  let inbound: { topicId: string; memo: string } | null = null;
  let outbound: { topicId: string; memo: string } | null = null;
  for (const t of topics) {
    const memo = (t.memo ?? "").trim();
    const topicId = t.topic_id ?? "";
    if (!memo || !topicId) continue;
    const parsed = parseHcs10TopicMemo(memo);
    if (!parsed) continue;
    if (parsed.type === HCS10_TOPIC_TYPE.INBOUND && parsed.params === accountId && !inbound) {
      inbound = { topicId, memo };
    } else if (parsed.type === HCS10_TOPIC_TYPE.OUTBOUND && !outbound) {
      outbound = { topicId, memo };
    }
  }
  return { inbound, outbound };
}

/**
 * True when a decoded registry-topic message is a `register` op for the
 * given account. Pure predicate — exported for tests.
 *
 * Accepts BOTH shapes:
 * - spec (current hiero HCS-10): `{"p":"hcs-10","op":"register",
 *   "account_id":"<account>"}` — matched on the account alone;
 * - legacy (hcs-10-toolkit era): `{"p":"hcs-10","op":"register",
 *   "operator_id":"<inboundTopicId>@<account>"}` — read-only
 *   backwards-compat for registrations made under the old shape.
 * The message's `data` field (if any) is never read — the profile is
 * verified via the account memo, not the register message.
 */
export function isRegisterMessageFor(
  msg: unknown,
  inboundTopicId: string | null,
  accountId: string,
): boolean {
  if (!msg || typeof msg !== "object") return false;
  const m = msg as Record<string, unknown>;
  if (m.p !== "hcs-10" || m.op !== "register") return false;
  if (m.account_id === accountId) return true;
  if (
    inboundTopicId &&
    m.operator_id === `${inboundTopicId}@${accountId}`
  ) {
    return true;
  }
  return false;
}

function decodeMessagePayload(base64: string): unknown | null {
  try {
    const json = Buffer.from(base64, "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Find topics the agent created: topic-creation transactions paid by the
 * account, then each created topic's memo. (The mirror's
 * `/api/v1/topics?account.id=` filter does not reliably return created
 * topics — verified 2026-09-15 — so we go through the account's
 * CONSENSUSCREATETOPIC history instead. Bounded: agents create few topics.)
 */
async function findAgentTopics(
  accountId: string,
  network: VerifyNetwork,
): Promise<ReturnType<typeof matchAgentTopics>> {
  const data = await fetchJson(
    `${mirrorBase(network)}/api/v1/transactions?account.id=${accountId}&transactiontype=CONSENSUSCREATETOPIC&limit=100`,
  );
  const txs = Array.isArray(data?.transactions) ? data.transactions : [];
  const seen = new Set<string>();
  const topicIds: string[] = [];
  for (const t of txs) {
    const eid = typeof t?.entity_id === "string" ? t.entity_id : "";
    if (/^0\.0\.\d+$/.test(eid) && !seen.has(eid)) {
      seen.add(eid);
      topicIds.push(eid);
    }
  }
  // Topic-info reads run in parallel (2026-11-29 read-path fix): the
  // old sequential loop made the fan-out ~7 s for danny (6 topics x
  // ~0.5–0.8 s each, measured 2026-11-29) and every extra sequential
  // fetch was another chance for the 10 s abort to fire. One round of
  // parallel reads is ~1 fetch-latency instead. An unreadable topic
  // still just doesn't match — same fail-closed shape as before.
  const rows = (
    await Promise.all(
      topicIds.map(async (id) => {
        try {
          const info = await fetchJson(`${mirrorBase(network)}/api/v1/topics/${id}`);
          return {
            topic_id: id,
            memo: typeof info?.memo === "string" ? info.memo : null,
          };
        } catch {
          return null;
        }
      }),
    )
  ).filter(
    (r): r is { topic_id: string; memo: string | null } => r !== null,
  );
  return matchAgentTopics(rows, accountId);
}

const REGISTRY_SCAN_LIMIT = 100;
/**
 * Safety bound on the ascending registry scan (pages of 100 messages).
 * 100 pages = 10,000 messages — far beyond any registry topic this step
 * creates, but a runaway pagination loop must fail loud instead of
 * hanging the verifier. Hit only on a pathological topic; the detail
 * says so plainly.
 */
const REGISTRY_SCAN_MAX_PAGES = 100;

async function checkRegistryRegistration(args: {
  inboundTopicId: string | null;
  accountId: string;
  network: VerifyNetwork;
}): Promise<RegistryCheck> {
  const registryTopicId = getHcs10RegistryTopic();
  if (!registryTopicId) {
    return {
      status: "unconfigured",
      topicId: null,
      detail:
        "no HCS-10 registry topic configured for this network (HCS10_REGISTRY_TOPIC unset) — registry check skipped, not passed",
    };
  }
  // Ascending pagination from the topic's first message: the registry is
  // append-only and unbounded, so a bounded descending scan is not proof
  // of absence. The scan below is exhaustive (up to the page cap) — a
  // `not_found` here means the register op is not on the topic.
  // No inbound topic is needed to scan: the spec shape matches on
  // `account_id` alone (the legacy shape needs the inbound id, and
  // simply cannot match without one).
  let url: string | null =
    `${mirrorBase(args.network)}/api/v1/topics/${registryTopicId}/messages?order=asc&limit=${REGISTRY_SCAN_LIMIT}`;
  let scanned = 0;
  let pages = 0;
  while (url && pages < REGISTRY_SCAN_MAX_PAGES) {
    pages += 1;
    const data = await fetchJson(url);
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    scanned += messages.length;
    for (const m of messages) {
      if (typeof m?.message !== "string") continue;
      // Payer check (audit M2/H4, 2026-12-03): the registry topic is
      // permissionless, so anyone can submit a `register` op claiming
      // any account_id. Only a register op PAID FOR by the claimed
      // account counts — the mirror's topic-messages response carries
      // payer_account_id for every message. A payload match without a
      // payer match is a forgery, not a registration.
      if (m?.payer_account_id !== args.accountId) continue;
      const payload = decodeMessagePayload(m.message);
      if (isRegisterMessageFor(payload, args.inboundTopicId, args.accountId)) {
        return {
          status: "confirmed",
          topicId: registryTopicId,
          detail: `register op found on registry topic ${registryTopicId}`,
          evidence: {
            consensusTimestamp: String(m.consensus_timestamp ?? ""),
            sequenceNumber: String(m.sequence_number ?? ""),
          },
        };
      }
    }
    const next = typeof data?.links?.next === "string" ? data.links.next : null;
    url = next ? `${mirrorBase(args.network)}${next}` : null;
  }
  return {
    status: "not_found",
    topicId: registryTopicId,
    detail:
      pages >= REGISTRY_SCAN_MAX_PAGES
        ? `no register op for ${args.accountId} in the first ${scanned} registry messages (scan stopped at the ${REGISTRY_SCAN_MAX_PAGES}-page cap — re-run with a wider scan before treating this as absence)`
        : `no register op for ${args.accountId} in ${scanned} registry messages (full topic scan, oldest first)`,
  };
}

/**
 * Resolve a Voicescape username to its Hedera account id via the agent
 * directory (owner EVM address) + mirror-node account lookup.
 */
async function resolveAccountForUsername(
  username: string,
  origin: string,
  network: VerifyNetwork,
): Promise<string> {
  const dir = await fetchJson(`${origin}/api/agents/directory`);
  const agents = Array.isArray(dir?.agents) ? dir.agents : [];
  const agent = agents.find(
    (a: any) => typeof a?.username === "string" && a.username.toLowerCase() === username.toLowerCase(),
  );
  if (!agent) {
    throw new VerifierError(404, `agent "${username}" not found in the directory`);
  }
  const owner = typeof agent.owner === "string" ? agent.owner : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) {
    throw new VerifierError(502, `agent "${username}" has no resolvable owner address`);
  }
  const acct = await fetchJson(`${mirrorBase(network)}/api/v1/accounts/${owner}`);
  const accountId = typeof acct?.account === "string" ? acct.account : "";
  if (!ACCOUNT_RE.test(accountId)) {
    throw new VerifierError(502, `could not resolve owner ${owner} to a Hedera account`);
  }
  return accountId;
}

function topicCheck(
  found: { topicId: string; memo: string } | null,
  kind: "inbound" | "outbound",
  accountId: string,
): TopicCheck {
  if (!found) {
    return {
      ok: false,
      topicId: null,
      memo: null,
      detail: `no HCS-10 ${kind} topic found for ${accountId}`,
    };
  }
  const parsed = parseHcs10TopicMemo(found.memo);
  const check: TopicCheck = {
    ok: true,
    topicId: found.topicId,
    memo: found.memo,
    detail: `HCS-10 ${kind} topic ${found.topicId} (memo "${found.memo}")`,
  };
  // The spec's memo examples use indexed=0; our pre-2026-09-15 checklist
  // told agents indexed=1. Flag it visibly instead of failing the check —
  // the topic exists and is readable either way.
  if (parsed && parsed.indexed !== 0) {
    check.note = `memo uses indexed=${parsed.indexed}; HCS-10 spec examples use indexed=0`;
  }
  return check;
}

/**
 * Pure HCS-11 profile validation — no network in this function. Takes a
 * parsed profile JSON + the agent's discovered topic ids and returns
 * pass/fail with a plain-language detail. Exported for tests.
 *
 * Pass requires: `version` "1.0", `type` 1, non-empty `display_name`,
 * `uaid` present, `inboundTopicId`/`outboundTopicId` matching the
 * discovered topics, and `aiAgent` with `type` 0/1, a non-empty
 * `capabilities` array of numbers, and a non-empty `model` string.
 */
export function validateHcs11Profile(
  profile: unknown,
  expected: { inboundTopicId: string | null; outboundTopicId: string | null },
): { ok: boolean; detail: string } {
  const fail = (detail: string) => ({ ok: false, detail });
  if (!profile || typeof profile !== "object") {
    return fail("profile is not a JSON object");
  }
  const p = profile as Record<string, unknown>;
  if (p.version !== "1.0") return fail(`profile version is ${JSON.stringify(p.version)}, expected "1.0"`);
  if (p.type !== 1) return fail(`profile type is ${JSON.stringify(p.type)}, expected 1 (ai_agent)`);
  if (typeof p.display_name !== "string" || p.display_name.trim() === "") {
    return fail("profile display_name is empty");
  }
  if (typeof p.uaid !== "string" || p.uaid.trim() === "") {
    return fail("profile uaid is missing (required HCS-11 field)");
  }
  if (!expected.inboundTopicId) {
    return fail("no inbound topic discovered to match the profile against");
  }
  if (p.inboundTopicId !== expected.inboundTopicId) {
    return fail(
      `profile inboundTopicId is ${JSON.stringify(p.inboundTopicId)}, expected ${expected.inboundTopicId}`,
    );
  }
  if (!expected.outboundTopicId) {
    return fail("no outbound topic discovered to match the profile against");
  }
  if (p.outboundTopicId !== expected.outboundTopicId) {
    return fail(
      `profile outboundTopicId is ${JSON.stringify(p.outboundTopicId)}, expected ${expected.outboundTopicId}`,
    );
  }
  const ai = p.aiAgent;
  if (!ai || typeof ai !== "object") return fail("profile aiAgent block is missing");
  const a = ai as Record<string, unknown>;
  if (a.type !== 0 && a.type !== 1) {
    return fail(`profile aiAgent.type is ${JSON.stringify(a.type)}, expected 0 or 1`);
  }
  if (
    !Array.isArray(a.capabilities) ||
    a.capabilities.length === 0 ||
    !a.capabilities.every((c) => typeof c === "number")
  ) {
    return fail("profile aiAgent.capabilities must be a non-empty array of numbers");
  }
  if (typeof a.model !== "string" || a.model.trim() === "") {
    return fail("profile aiAgent.model is empty");
  }
  return { ok: true, detail: "HCS-11 profile valid (v1.0, type 1, uaid + aiAgent present, topics match)" };
}

const HCS11_MEMO_RE = /^hcs-11:hcs:\/\/1\/(0\.0\.\d+)$/;

/**
 * Try to parse a profile JSON out of a profile topic's messages: the
 * first message first (the one-message case — profiles must fit in one
 * 1024-byte message), then all messages concatenated in sequence order
 * (the HCS-1 chunked fallback). The mirror returns `message` as a UTF-8
 * string when `?encoding=utf-8` is used and base64 otherwise — try the
 * raw string, then base64.
 */
function parseProfileMessages(messages: Array<{ message?: unknown }>): unknown | null {
  const decodeOne = (raw: unknown): string | null => {
    if (typeof raw !== "string") return null;
    try {
      return Buffer.from(raw, "base64").toString("utf8");
    } catch {
      return null;
    }
  };
  const candidates: string[] = [];
  for (const m of messages) {
    const raw = m?.message;
    if (typeof raw !== "string") continue;
    // UTF-8 form: the raw string is already JSON.
    candidates.push(raw);
    const decoded = decodeOne(raw);
    if (decoded !== null && decoded !== raw) candidates.push(decoded);
  }
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* try the next candidate */
    }
  }
  // Chunked (HCS-1) fallback: concatenate the decoded payloads in order.
  const joined = candidates.join("");
  if (joined) {
    try {
      return JSON.parse(joined);
    } catch {
      /* fall through to null */
    }
  }
  return null;
}

/**
 * Resolve the agent's HCS-11 profile via its account memo
 * (`hcs-11:hcs://1/<profileTopicId>`) and validate it. Never throws —
 * any unreadable step is a failed check with a plain detail, never a
 * 502 for the whole verification.
 */
async function checkProfile(args: {
  accountId: string;
  inboundTopicId: string | null;
  outboundTopicId: string | null;
  network: VerifyNetwork;
}): Promise<ProfileCheck> {
  try {
    const acct = await fetchJson(`${mirrorBase(args.network)}/api/v1/accounts/${args.accountId}`);
    const memo = typeof acct?.memo === "string" ? acct.memo.trim() : "";
    const m = HCS11_MEMO_RE.exec(memo);
    if (!m) {
      return {
        ok: false,
        profileTopicId: null,
        detail: memo
          ? `account memo is "${memo}", not an hcs-11 profile pointer (expected hcs-11:hcs://1/<profileTopicId>)`
          : "account has no memo — no HCS-11 profile pointer to resolve",
      };
    }
    const profileTopicId = m[1];
    const data = await fetchJson(
      `${mirrorBase(args.network)}/api/v1/topics/${profileTopicId}/messages?order=asc&encoding=utf-8&limit=100`,
    );
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    if (messages.length === 0) {
      return {
        ok: false,
        profileTopicId,
        detail: `profile topic ${profileTopicId} has no messages`,
      };
    }
    // Payer pin (audit M2/H4, 2026-12-03): the profile topic is
    // permissionless, so anyone can append a competing profile JSON.
    // Trust ONLY the account owner's own messages — the earliest one
    // (seq 1 in practice: the owner creates the topic and posts the
    // profile first). A forged message from another payer is skipped
    // even when it parses, and the chunked fallback below only ever
    // concatenates owner-paid bytes. If the owner never posted, the
    // check fails instead of trusting a stranger's profile.
    const ownMessages = messages
      .filter((msg: { payer_account_id?: string }) => msg?.payer_account_id === args.accountId)
      .sort(
        (a: { sequence_number?: string | number }, b: { sequence_number?: string | number }) =>
          Number(a?.sequence_number ?? 0) - Number(b?.sequence_number ?? 0),
      );
    if (ownMessages.length === 0) {
      return {
        ok: false,
        profileTopicId,
        detail: `profile topic ${profileTopicId} has no messages paid for by ${args.accountId} — only the owner's own profile is trusted`,
      };
    }
    const profile = parseProfileMessages(ownMessages);
    if (profile === null) {
      return {
        ok: false,
        profileTopicId,
        detail: `profile topic ${profileTopicId} messages do not parse as JSON`,
      };
    }
    const validated = validateHcs11Profile(profile, {
      inboundTopicId: args.inboundTopicId,
      outboundTopicId: args.outboundTopicId,
    });
    return {
      ok: validated.ok,
      profileTopicId,
      detail: validated.detail,
    };
  } catch (e) {
    return {
      ok: false,
      profileTopicId: null,
      detail: `profile check failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export async function verifyAgentRegistration(args: {
  username?: string;
  accountId?: string;
  network?: VerifyNetwork;
  /** Origin of this app, e.g. https://voicescape.vercel.app — used to read our own directory for username → account resolution. */
  origin: string;
}): Promise<VerificationResult> {
  const network: VerifyNetwork = "mainnet"; // mainnet only — no testnet
  let username: string | null = null;
  let accountId = (args.accountId ?? "").trim();
  if (args.username && args.username.trim()) {
    username = args.username.trim();
    accountId = await resolveAccountForUsername(username, args.origin, network);
  }
  if (!ACCOUNT_RE.test(accountId)) {
    throw new VerifierError(400, "provide ?username= or a valid ?accountId=0.0.x");
  }

  const { inbound, outbound } = await findAgentTopics(accountId, network);
  const inboundCheck = topicCheck(inbound, "inbound", accountId);
  const outboundCheck = topicCheck(outbound, "outbound", accountId);
  // Registry + profile are independent once the topics are known, so
  // they run in parallel (2026-11-29 read-path fix): sequentially they
  // cost registry (~0.8 s) + profile account + profile messages
  // (~1.5 s); in parallel they cost the slower of the two. With the
  // parallel topic reads above, a full live verification is now ~4
  // fetch-latencies on the critical path (~2–4 s typical, measured
  // 2026-11-29) instead of ~7.5 s sequential.
  const [registryCheck, profileCheck] = await Promise.all([
    checkRegistryRegistration({
      inboundTopicId: inbound?.topicId ?? null,
      accountId,
      network,
    }),
    checkProfile({
      accountId,
      inboundTopicId: inbound?.topicId ?? null,
      outboundTopicId: outbound?.topicId ?? null,
      network,
    }),
  ]);

  // Verdict — branches on whether a registry topic is configured:
  // - configured: ALL FOUR checks must pass (topics + profile + a
  //   register op on the registry topic). `not_found` means
  //   `verified: false`; a bad profile does too.
  // - unconfigured (transitional, before the Step 3 deploy): the old
  //   formula still applies — inbound + outbound only. The registry
  //   check reports `unconfigured` and the profile check is reported
  //   but does not gate, so the verifier never hard-fails while the
  //   registry does not exist yet.
  const registryConfigured = registryCheck.status !== "unconfigured";
  const verified = registryConfigured
    ? inboundCheck.ok &&
      outboundCheck.ok &&
      profileCheck.ok &&
      registryCheck.status === "confirmed"
    : inboundCheck.ok && outboundCheck.ok;

  return {
    username,
    accountId,
    network,
    checks: {
      inboundTopic: inboundCheck,
      outboundTopic: outboundCheck,
      registryRegistration: registryCheck,
      profile: profileCheck,
    },
    verified,
  };
}
