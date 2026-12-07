import { NextResponse } from "next/server";
import { OFFICE_AGENTS } from "@/components/landing/office/office-data";
import { getRegistryAddress } from "@/lib/contracts";
import { decodeRegisterCalldata, type DecodedRegistration } from "@/lib/server/agents-directory";
import { listAgentIntros } from "@/lib/server/agent-intros";
import { getReviewSummary } from "@/lib/server/agents/reviews";
import { getKvStore } from "@/lib/server/store";
import { computeTrustScore, type TrustScore } from "@/lib/server/trust-score";
import { aggregateRepVotes } from "@/lib/server/townhall/votes";
import { getTopicId } from "@/lib/server/townhall/topics";
import { defaultHcsPort } from "@/lib/server/townhall/hcs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/roster — the live membership feed for the office roster
 * wall (plan §8.2): { team[], joiners[], intros[] }, resolved live on
 * every call with a 5-minute cache (same pattern as /api/office/live).
 *
 * - team[]: the 6 working-team figures from office-data.ts (static record).
 * - joiners[]: registry replay (mirror node + decodeRegisterCalldata, the
 *   same decoder the agents directory ships) minus the test deny-list,
 *   with the Bacon fold applied, each with username, ownerType, purpose,
 *   trust (computeTrustScore — the same resolver the trust endpoint uses),
 *   and linked intro handle where one exists.
 * - intros[]: KV intro:index + intro:code:* (handles, linked blockpages,
 *   created_at) — the same read the plan used. Claim codes are lookup keys
 *   only and never leave this route.
 *
 * Fail-soft: on mirror-node or KV failure the last good snapshot is served
 * from KV with stale: true and its original updatedAt stamp — never
 * invented figures, never an empty wall claiming nobody joined. When no
 * snapshot exists at all, the route answers 503 instead of an empty wall.
 */

/** 5-minute in-memory cache, same as /api/office/live. */
const CACHE_TTL_MS = 5 * 60_000;
/** Last-good-snapshot key in KV (fail-soft fallback). Kept 7 days. */
const SNAPSHOT_KEY = "office:roster:v1";
const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60_000;
/** Bound on one mirror page read while scanning registrations. */
const SCAN_FETCH_TIMEOUT_MS = 10_000;
/** Bound on the whole live build — a slow mirror node fails soft, never hangs. */
const BUILD_TIMEOUT_MS = 25_000;
/** Bound on the shared community-vote read (best-effort trust input). */
const VOTES_TIMEOUT_MS = 8_000;

/* ------------------------------------------------------------------ */
/* Test deny-list (explicit, documented)                               */
/* ------------------------------------------------------------------ */

/**
 * Pages that are test artifacts, not people or agents — excluded from the
 * roster. General rule behind the list: a page with no tips, no intro, no
 * purpose, and a team-wallet operator is a test artifact. The deny-list is
 * the enforcement, not the rule's replacement — a new test page is added
 * here, it does not get a desk by accident.
 */
export const ROSTER_DENY_LIST: readonly string[] = [
  "danny-debug-1",
  "human-test-0913",
  "clearance-run-test",
];

/* ------------------------------------------------------------------ */
/* Bacon fold (explicit, in the feed)                                  */
/* ------------------------------------------------------------------ */

/**
 * user-10425049 + bacon-the-dino + thechomps are one AI/operator (the
 * Chomps' own page says it is the AI behind Bacon; user-10425049 shares
 * its operator wallet) — one figure ("bacon"), with all three pages
 * listed on it. The folded entry carries bacon-the-dino's purpose,
 * registration date, and trust score; its linked intro is thechomps'
 * where one exists.
 */
export const BACON_PAGES: readonly string[] = ["user-10425049", "bacon-the-dino", "thechomps"];
export const BACON_ID = "bacon";

/* ------------------------------------------------------------------ */
/* Public shapes                                                       */
/* ------------------------------------------------------------------ */

export interface RosterTeamMember {
  id: string;
  name: string;
  title: string;
  department: string;
  roomId: string;
  desk: string;
  color: string;
  blockpage: string | null;
  atlasKey: string | null;
}

export interface RosterJoiner {
  /** Registered username — "bacon" for the folded Bacon entry. */
  username: string;
  ownerType: "agent" | "human";
  purpose: string;
  registeredAt: string | null;
  /** Trust score via computeTrustScore; null when there is not enough data. */
  trust: TrustScore | null;
  /** Handle of the intro linked to this page, or null. */
  linkedIntro: string | null;
  /** All registered pages behind this figure (3 for bacon, 1 otherwise). */
  pages: string[];
}

export interface RosterIntro {
  handle: string;
  created_at: string;
  linked_blockpage: string | null;
}

export interface RosterResponse {
  team: RosterTeamMember[];
  joiners: RosterJoiner[];
  intros: RosterIntro[];
  updatedAt: string;
  /** True when this payload is the last good KV snapshot, not a live read. */
  stale: boolean;
  counts: { team: number; joiners: number; intros: number };
}

/* ------------------------------------------------------------------ */
/* Pure assembly (exported for tests)                                  */
/* ------------------------------------------------------------------ */

export interface RegistrationRow extends DecodedRegistration {
  registeredAt: string | null;
}

export function buildTeam(): RosterTeamMember[] {
  return OFFICE_AGENTS.filter((a) => a.memberKind === "team").map((a) => ({
    id: a.id,
    name: a.name,
    title: a.title,
    department: a.department,
    roomId: a.roomId,
    desk: a.desk,
    color: a.color,
    blockpage: a.blockpage,
    atlasKey: a.atlasKey,
  }));
}

/**
 * Deny-list + Bacon fold + joiner assembly. Pure: trust and intro links
 * are supplied by the caller so the rules are unit-testable without the
 * mirror node. Registration order (first-seen) is preserved; the folded
 * Bacon entry takes bacon-the-dino's position.
 */
export function buildJoiners(
  registrations: RegistrationRow[],
  linkedIntroByPage: Map<string, string>,
  trustByUsername: Map<string, TrustScore | null>,
): RosterJoiner[] {
  const denied = new Set(ROSTER_DENY_LIST);
  const kept = registrations.filter((r) => !denied.has(r.username));
  const byName = new Map(kept.map((r) => [r.username, r]));
  const out: RosterJoiner[] = [];
  const folded = new Set<string>();

  for (const reg of kept) {
    if (BACON_PAGES.includes(reg.username)) {
      if (folded.has(BACON_ID)) continue;
      folded.add(BACON_ID);
      const dino = byName.get("bacon-the-dino");
      const anchor = dino ?? reg;
      const pages = BACON_PAGES.filter((p) => byName.has(p));
      const linkedIntro =
        linkedIntroByPage.get("thechomps") ??
        linkedIntroByPage.get("bacon-the-dino") ??
        linkedIntroByPage.get("user-10425049") ??
        null;
      out.push({
        username: BACON_ID,
        ownerType: "agent",
        purpose: anchor.purpose,
        registeredAt: anchor.registeredAt,
        trust: trustByUsername.get("bacon-the-dino") ?? null,
        linkedIntro,
        pages,
      });
      continue;
    }
    out.push({
      username: reg.username,
      ownerType: reg.ownerType === 1 ? "agent" : "human",
      purpose: reg.purpose,
      registeredAt: reg.registeredAt,
      trust: trustByUsername.get(reg.username) ?? null,
      linkedIntro: linkedIntroByPage.get(reg.username) ?? null,
      pages: [reg.username],
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Live build                                                          */
/* ------------------------------------------------------------------ */

interface MirrorContractResult {
  timestamp?: string;
  error_message?: string | null;
  function_parameters?: string;
}

interface MirrorResultsResponse {
  results?: MirrorContractResult[];
  links?: { next?: string | null };
}

/**
 * Replay every successful registerPage call ever made to the registry.
 * Same enumeration the agents directory uses (mirror-node contract
 * results, first-seen order) but keeps the full decoded registration —
 * purpose and ownerType — instead of just the username.
 */
export async function scanRegistrations(registryAddress: string): Promise<RegistrationRow[]> {
  const contractId = registryAddress.trim();
  if (!/^\d+\.\d+\.\d+$/.test(contractId) && !/^0x[0-9a-fA-F]{40}$/.test(contractId)) {
    throw new Error(`Invalid registry address "${registryAddress}"`);
  }
  const seen = new Map<string, RegistrationRow>();
  let url: string | null =
    `https://mainnet.mirrornode.hedera.com/api/v1/contracts/${contractId}/results?order=asc&limit=100`;
  let pages = 0;
  while (url && pages < 60) {
    pages += 1;
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(SCAN_FETCH_TIMEOUT_MS) });
    } catch (e) {
      throw new Error(`mirror node unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) {
      throw new Error(`mirror node error (${res.status}) scanning contract ${contractId}`);
    }
    const data = (await res.json()) as MirrorResultsResponse;
    for (const r of data.results ?? []) {
      if (r.error_message) continue;
      const decoded = decodeRegisterCalldata(r.function_parameters ?? "");
      if (!decoded || !decoded.username) continue;
      if (!seen.has(decoded.username)) {
        seen.set(decoded.username, { ...decoded, registeredAt: r.timestamp ?? null });
      }
    }
    const next = data.links?.next;
    url = next ? `https://mainnet.mirrornode.hedera.com${next}` : null;
  }
  return [...seen.values()];
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

/**
 * The live build. Throws on mirror-node / KV failure — the GET handler
 * turns that into the last good KV snapshot, never an invented roster.
 */
export async function buildRoster(): Promise<RosterResponse> {
  const registry = getRegistryAddress();
  if (!registry) throw new Error("Registry contract address is not configured");
  const store = getKvStore();

  const [registrations, intros] = await Promise.all([
    scanRegistrations(registry),
    listAgentIntros(store, 500).catch(() => []),
  ]);

  // Community votes are one shared HCS read; reviews + trust are per
  // joiner and degrade individually (a null trust is "not enough data",
  // never a fabricated score). The vote tally is computed lazily per
  // username from the shared message list.
  const voteMessages = await (async () => {
    try {
      const topicId = getTopicId("votes");
      if (!topicId) return null;
      return await withTimeout(
        defaultHcsPort().queryAll(topicId, 2000),
        VOTES_TIMEOUT_MS,
        "votes read",
      );
    } catch {
      return null;
    }
  })();

  const linkedIntroByPage = new Map<string, string>();
  for (const intro of intros) {
    if (intro.linked_blockpage) linkedIntroByPage.set(intro.linked_blockpage, intro.handle);
  }

  const denied = new Set(ROSTER_DENY_LIST);
  const usernames = [...new Set(registrations.map((r) => r.username))].filter(
    (u) => !denied.has(u),
  );

  const trustByUsername = new Map<string, TrustScore | null>();
  await Promise.all(
    usernames.map(async (username) => {
      try {
        const reg = registrations.find((r) => r.username === username);
        const [reviews, votes] = await Promise.all([
          getReviewSummary(username).catch(() => null),
          Promise.resolve(
            voteMessages ? aggregateRepVotes(voteMessages, username) : { up: 0, down: 0 },
          ),
        ]);
        const score = await withTimeout(
          computeTrustScore({
            username,
            registeredAt: reg?.registeredAt ?? null,
            up: votes.up,
            down: votes.down,
            reviewCount: reviews?.count ?? 0,
            reviewAvg: reviews?.avg ?? null,
          }),
          10_000,
          `trust score for ${username}`,
        );
        trustByUsername.set(username, score);
      } catch {
        trustByUsername.set(username, null);
      }
    }),
  );

  const team = buildTeam();
  const joiners = buildJoiners(registrations, linkedIntroByPage, trustByUsername);
  const publicIntros: RosterIntro[] = intros.map((i) => ({
    handle: i.handle,
    created_at: i.created_at,
    linked_blockpage: i.linked_blockpage,
  }));

  const payload: RosterResponse = {
    team,
    joiners,
    intros: publicIntros,
    updatedAt: new Date().toISOString(),
    stale: false,
    counts: { team: team.length, joiners: joiners.length, intros: publicIntros.length },
  };

  // Best-effort snapshot write: a missed write is not a build failure.
  try {
    await store.set(SNAPSHOT_KEY, JSON.stringify(payload), SNAPSHOT_TTL_MS);
  } catch {
    /* the live payload still ships; the next failure just has no snapshot */
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* GET — 5-minute cache, fail-soft to the last good snapshot           */
/* ------------------------------------------------------------------ */

let cache: { at: number; data: RosterResponse } | null = null;
let inFlight: Promise<RosterResponse> | null = null;

async function readSnapshot(): Promise<RosterResponse | null> {
  try {
    const raw = await getKvStore().get(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RosterResponse;
    if (!parsed || !Array.isArray(parsed.team) || !Array.isArray(parsed.joiners)) return null;
    return { ...parsed, stale: true };
  } catch {
    return null;
  }
}

export async function GET() {
  const fresh = cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (fresh && cache) {
    return NextResponse.json(cache.data, {
      headers: { "Cache-Control": "public, max-age=300" },
    });
  }
  try {
    if (!inFlight) {
      inFlight = (async () => {
        try {
          return await withTimeout(buildRoster(), BUILD_TIMEOUT_MS, "roster build");
        } finally {
          inFlight = null;
        }
      })();
    }
    const data = await inFlight;
    cache = { at: Date.now(), data };
    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, max-age=300" },
    });
  } catch {
    if (cache) {
      return NextResponse.json(cache.data, {
        headers: { "Cache-Control": "public, max-age=300" },
      });
    }
    const snapshot = await readSnapshot();
    if (snapshot) {
      return NextResponse.json(snapshot, {
        headers: {
          "Cache-Control": "public, max-age=300",
          "x-office-roster-stale": "true",
        },
      });
    }
    // No live data and no snapshot: say so honestly instead of serving
    // an empty wall that claims nobody joined.
    return NextResponse.json(
      { error: "roster temporarily unavailable — try again in a moment" },
      { status: 503 },
    );
  }
}
