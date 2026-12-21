/**
 * Town Hall handler tests — every dependency mocked (in-memory HCS,
 * stubbed mirror node + registry). No network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryHcsClient } from "./hcs";
import { hashMessageContent, clearAttestations } from "./attestations";
import {
  castRepVote,
  collectReferralCounts,
  createChatRoom,
  createEvent,
  createListing,
  createPost,
  createProposal,
  getBoards,
  getEvents,
  getListings,
  getPosts,
  getProfileLinks,
  getProposals,
  getReferralStats,
  getReputation,
  postChat,
  queryChatMessages,
  queryChatRooms,
  queryListingViews,
  queryPostViews,
  queryProposalEvents,
  queryReports,
  recordReferral,
  searchListings,
  setListingStatus,
  setProfileLinks,
  submitAppeal,
  submitModAction,
  submitOffchainHide,
  submitReport,
  getModStatus,
  voteProposal,
  verifyBuySeller,
  type TownhallDeps,
} from "./handlers";
import type { MirrorPort } from "./mirror";
import { clearConsumedDustFees, clearConsumedHcsTxIds } from "./mirror";
import type { RegistryPort } from "./registry-check";
import type { AuthPort } from "./auth";
import type { SalesPort } from "./sales";
import { globalQuotaStore } from "../quota";
import { getKvStore } from "../store";
import { BUILDER_UNLOCK_MESSAGE } from "../badges";

process.env.TOWNHALL_TOPIC_FORUM = "0.0.7001";
process.env.TOWNHALL_TOPIC_CHAT = "0.0.7002";
process.env.TOWNHALL_TOPIC_VOTES = "0.0.7003";
process.env.TOWNHALL_TOPIC_GOV = "0.0.7004";
process.env.TOWNHALL_TOPIC_MARKET = "0.0.7005";
process.env.TOWNHALL_MODS = "brandon";
// Dust-fee economics floor: HCS_SUBMIT_FEE_TINYBARS × 2 must stay below the
// mock fee (1000 tinybars) used across these tests, or the economics guard
// would 503 every write. 100 × 2 = 200 < 1000.
process.env.HCS_SUBMIT_FEE_TINYBARS = "100";

beforeEach(async () => {
  await clearConsumedDustFees();
  await clearAttestations();
});

/** On-chain page owners in the test world. */
const OWNERS: Record<string, string> = {
  brandon: "0x000000000000000000000000000000000000b001",
  alice: "0x000000000000000000000000000000000000a11c",
  bob: "0x00000000000000000000000000000000000000b0",
  // carol's wallet doubles as the TOWNHALL_MOD_WALLETS fixture address
  // (0.0.424242) in the wallet-mod tests below.
  carol: "0x0000000000000000000000000000000000067932",
  // The platform owner's REAL ECDSA-derived EVM address for 0.0.10424063
  // (proven on-chain at user-10424063 registration). The dust-fee owner
  // bypass must match this form — NOT the long-zero form that
  // canonicalAddress("0.0.10424063") produces.
  owner: "0x30c63dc43608b6764a6b8b53960553aebf306817",
};

/**
 * Test session credential for a username. The stub auth port below maps the
 * signature back to the username's owner address — mirroring what the real
 * port does with cryptographic verification.
 */
function testCred(username: string): { message: string; signature: string } {
  return { message: `test-signin:${username}`, signature: `0xtest-${username}` };
}

/** Code-session credential for a username (dual-path free path). */
function testCodeCred(username: string): { message: string; signature: string } {
  return { message: `test-signin-code:${username}`, signature: `0xtest-code-${username}` };
}

/** Passkey-session credential for a username (dual-path free path). */
function testPasskeyCred(username: string): { message: string; signature: string } {
  return { message: `test-signin-passkey:${username}`, signature: `0xtest-passkey-${username}` };
}

/** Identity addresses for code/passkey sessions (no wallet — handle-derived). */
const CODE_ADDRS: Record<string, string> = {
  alice: "0x000000000000000000000000000000000000c0a1",
  bob: "0x000000000000000000000000000000000000c0b0",
  carol: "0x000000000000000000000000000000000000c0ca",
  dave: "0x000000000000000000000000000000000000c0da",
};

function makeDeps(opts: { feeOk?: boolean; purchases?: [string, string][] } = {}): TownhallDeps {
  const mirror: MirrorPort = {
    verifyDustFee: async () =>
      opts.feeOk === false
        ? { ok: false, reason: "underpaid", receivedTinybars: 0 }
        : { ok: true, reason: "ok", receivedTinybars: 1000 },
    feeInfo: () => ({ dustFeeTinybars: 1000, treasury: "0.0.999" }),
    resolveAccountId: async (address: string) => {
      // Test mock: long-zero 0x...9f0eff -> 0.0.10424063, else pass through 0.0.x
      // The platform owner's REAL ECDSA alias (0x30c6…) also names
      // 0.0.10424063 — the real port resolves it via the mirror node.
      // For test 0x addresses (e.g., alice's 0x...a11c), derive a fake 0.0.x
      // from the last 4 hex digits for payer matching.
      if (/^0x0*9f0eff$/i.test(address)) return "0.0.10424063";
      if (address.toLowerCase() === "0x30c63dc43608b6764a6b8b53960553aebf306817") {
        return "0.0.10424063";
      }
      if (/^0\.0\.\d+$/.test(address)) return address;
      const m = /^0x0*([0-9a-f]+)$/i.exec(address);
      if (m) {
        // Use the last up to 6 hex digits as the account number
        const num = parseInt(m[1].slice(-6), 16) % 1000000;
        return `0.0.${num}`;
      }
      return null;
    },
  };
  const registry: RegistryPort = {
    isRegistered: async (u) => u.trim().toLowerCase() in OWNERS,
    resolveOwner: async (u) => OWNERS[u.trim().toLowerCase()] ?? null,
    resolvePage: async (u) => {
      const owner = OWNERS[u.trim().toLowerCase()] ?? null;
      return owner ? { owner, ownerType: 0 as const } : null;
    },
  };
  // Proof-of-payment: [buyerUsername, sellerUsername] pairs with a completed
  // on-chain purchase in the test world. Matched by canonical address, like
  // the real port does when it finds a PurchaseCompleted log.
  const completed = new Set(
    (opts.purchases ?? []).map(([b, s]) => `${OWNERS[b]}>${OWNERS[s]}`),
  );
  const sales: SalesPort = {
    hasCompletedPurchase: async (buyer, seller) =>
      completed.has(`${buyer.toLowerCase()}>${seller.toLowerCase()}`),
  };
  const auth: AuthPort = {
    verifySession: async (cred: unknown) => {
      const sig = (cred as { signature?: unknown } | null)?.signature;
      const m = typeof sig === "string" ? /^0xtest-(?:(code|passkey)-)?([a-z]+)$/.exec(sig) : null;
      const method = m?.[1] as "code" | "passkey" | undefined;
      const user = m?.[2];
      if (!user) return { ok: false, error: "missing session: sign in with your wallet" };
      // Code/passkey sessions act as the handle's identity (dual-path):
      // the session address is the handle-derived identity address.
      if (method) {
        const address = CODE_ADDRS[user];
        if (!address) return { ok: false, error: "missing session: sign in with your wallet" };
        return {
          ok: true,
          session: {
            address,
            chainId: 296,
            nonce: `test-${method}-${user}`,
            expiresAtMs: Date.now() + 3600_000,
            authMethod: method,
            username: user,
          },
        };
      }
      const address = OWNERS[user];
      if (!address) return { ok: false, error: "missing session: sign in with your wallet" };
      return {
        ok: true,
        session: {
          address,
          chainId: 296,
          nonce: `test-${user}`,
          expiresAtMs: Date.now() + 3600_000,
        },
      };
    },
  };
  return { hcs: new MemoryHcsClient(), mirror, registry, auth, sales };
}

let feeCounter = 0;
/** Fresh fee tx id per call: the consumed-tx registry rejects replays, so
 *  tests must not share one tx id across successful writes. */
function fee() {
  feeCounter += 1;
  return { hcsTxId: `0.0.123@1694000000.${String(feeCounter).padStart(9, "0")}` };
}
const SELLER_TERMS = {
  deliverable: "The item described, as listed",
  acceptanceExample: "Arrives as described, undamaged",
  reviewWindowHours: 72,
  silentBuyerOutcome: "not_accepted",
  revisionRounds: 0,
  refusalTerms: "No work outside the stated scope",
};

/**
 * Write-then-seed helpers: in the user-signed architecture the server
 * verifies the HCS tx but doesn't submit — tests seed HCS manually to
 * simulate the user's wallet submit, so query paths see the messages.
 */
function seedHcs(deps: TownhallDeps, topic: string, contents: object): number {
  const hcs = deps.hcs as MemoryHcsClient;
  const seq = hcs.seed(topic, contents);
  // Simulate the API write path: in production, verifyUserHcsTx records an
  // attestation binding the message bytes to (payer, author). Seeded test
  // messages went through the (mocked) write path, so attest them the same
  // way. Tests for forgeries use hcs.seed() directly WITHOUT attesting.
  const author = (contents as { author?: unknown }).author;
  hcs.__attest(hashMessageContent(JSON.stringify(contents)), {
    payer: "0.0.0",
    author: typeof author === "string" ? author : "",
    topic,
    txId: "0.0.0@0.0",
  });
  return seq;
}

const T = {
  forum: process.env.TOWNHALL_TOPIC_FORUM!,
  chat: process.env.TOWNHALL_TOPIC_CHAT!,
  votes: process.env.TOWNHALL_TOPIC_VOTES!,
  governance: process.env.TOWNHALL_TOPIC_GOV!,
  market: process.env.TOWNHALL_TOPIC_MARKET!,
};

async function writePost(
  deps: TownhallDeps,
  author: string,
  body: string,
  extra: { board?: string; wall?: string | null; replyTo?: number | null } = {},
): Promise<number> {
  const r = await createPost(deps, {
    author,
    auth: testCred(author),
    body,
    ...fee(),
    ...(extra.board ? { board: extra.board } : {}),
    ...(extra.wall ? { wall: extra.wall } : {}),
    ...(extra.replyTo != null ? { replyTo: extra.replyTo } : {}),
  });
  expect(r.status).toBe(201);
  return seedHcs(deps, T.forum, {
    v: 1,
    kind: "post",
    ts: new Date().toISOString(),
    author,
    board: extra.board ?? "general",
    wall: extra.wall ?? null,
    body,
    replyTo: extra.replyTo ?? null,
  });
}

async function writeChatMsg(deps: TownhallDeps, author: string, room: string, body: string): Promise<number> {
  const r = await postChat(deps, room, { author, auth: testCred(author), body, ...fee() });
  expect(r.status).toBe(201);
  return seedHcs(deps, T.chat, {
    v: 1,
    kind: "chat",
    ts: new Date().toISOString(),
    author,
    room,
    body,
  });
}

async function writeChatRoom(
  deps: TownhallDeps,
  author: string,
  id: string,
  title: string,
  description = "",
): Promise<void> {
  const r = await createChatRoom(deps, { author, auth: testCred(author), id, title, description, ...fee() });
  expect(r.status).toBe(201);
  seedHcs(deps, T.chat, {
    v: 1,
    kind: "chatroom-create",
    ts: new Date().toISOString(),
    author,
    id,
    title,
    description,
  });
}

async function writeProposal(
  deps: TownhallDeps,
  author: string,
  id: string,
  title: string,
  body: string,
  closesAt = "2026-12-01T00:00:00Z",
): Promise<void> {
  const r = await createProposal(deps, { author, auth: testCred(author), id, title, body, closesAt, ...fee() });
  expect(r.status).toBe(201);
  seedHcs(deps, T.governance, {
    v: 1,
    kind: "proposal",
    ts: new Date().toISOString(),
    author,
    id,
    title,
    body,
    closesAt,
  });
}

async function writeProposalVote(
  deps: TownhallDeps,
  voter: string,
  proposalId: string,
  choice: "yes" | "no" | "abstain",
): Promise<void> {
  const r = await voteProposal(deps, proposalId, { voter, auth: testCred(voter), choice, ...fee() });
  expect(r.status).toBe(200);
  seedHcs(deps, T.governance, {
    v: 1,
    kind: "proposal-vote",
    ts: new Date().toISOString(),
    author: voter,
    proposal: proposalId,
    voter,
    choice,
  });
}

async function writeRepVote(deps: TownhallDeps, voter: string, target: string, value: 1 | -1): Promise<void> {
  const r = await castRepVote(deps, { target, voter, auth: testCred(voter), value, ...fee() });
  expect(r.status).toBe(200);
  seedHcs(deps, T.votes, {
    v: 1,
    kind: "rep-vote",
    ts: new Date().toISOString(),
    author: voter,
    target,
    voter,
    value,
  });
}

async function writeListing(
  deps: TownhallDeps,
  sellerUsername: string,
  id: string,
  overrides: {
    title?: string;
    description?: string;
    priceUsdCents?: number;
    goodsType?: "physical" | "digital";
    seller?: string;
  } = {},
): Promise<void> {
  const title = overrides.title ?? "Test item";
  const description = overrides.description ?? "A test listing";
  const priceUsdCents = overrides.priceUsdCents ?? 100;
  const goodsType = overrides.goodsType ?? "digital";
  const seller = overrides.seller ?? "0x000000000000000000000000000000000000a11c";
  const r = await createListing(deps, {
    seller,
    sellerUsername,
    auth: testCred(sellerUsername),
    id,
    title,
    description,
    priceUsdCents,
    goodsType,
    ...SELLER_TERMS,
    ...fee(),
  });
  expect(r.status).toBe(201);
  seedHcs(deps, T.market, {
    v: 1,
    kind: "listing",
    ts: new Date().toISOString(),
    author: sellerUsername,
    id,
    seller,
    sellerUsername,
    title,
    description,
    priceUsdCents,
    goodsType,
    ipfsHash: null,
    status: "active",
    ...SELLER_TERMS,
  });
}

async function writeEvent(
  deps: TownhallDeps,
  author: string,
  id: string,
  title = "Town hall",
  description = "Weekly sync",
): Promise<void> {
  const r = await createEvent(deps, {
    author,
    auth: testCred(author),
    id,
    title,
    description,
    startsAt: "2026-12-01T18:00:00Z",
    ...fee(),
  });
  expect(r.status).toBe(201);
  seedHcs(deps, T.governance, {
    v: 1,
    kind: "event",
    ts: new Date().toISOString(),
    author,
    id,
    title,
    description,
    startsAt: "2026-12-01T18:00:00Z",
    room: `event-${id}`,
  });
}

async function writeModAction(
  deps: TownhallDeps,
  author: string,
  targetKind: "post" | "chat",
  targetSeq: number,
  scope: { board?: string | null; wall?: string | null } = {},
): Promise<void> {
  const r = await submitModAction(deps, {
    author,
    auth: testCred(author),
    targetKind,
    targetSeq,
    ...(scope.board ? { board: scope.board } : {}),
    ...(scope.wall ? { wall: scope.wall } : {}),
    ...fee(),
  });
  expect(r.status).toBe(201);
  // Mod-actions live in the same HCS topic as their target.
  seedHcs(deps, targetKind === "chat" ? T.chat : T.forum, {
    v: 1,
    kind: "mod-action",
    ts: new Date().toISOString(),
    author,
    targetKind,
    board: scope.board ?? null,
    wall: scope.wall ?? null,
    targetSeq,
    action: "hide",
  });
}

async function writeProfileLinks(
  deps: TownhallDeps,
  username: string,
  links: Record<string, string>,
): Promise<void> {
  const r = await setProfileLinks(deps, { username, auth: testCred(username), links, ...fee() });
  expect(r.status).toBe(201);
  seedHcs(deps, T.forum, {
    v: 1,
    kind: "profile-links",
    ts: new Date().toISOString(),
    author: username,
    username: username.toLowerCase(),
    links,
  });
}

async function writeReferral(
  deps: TownhallDeps,
  referredUsername: string,
  referrer: string,
): Promise<void> {
  const r = await recordReferral(deps, {
    referredUsername,
    referrer,
    auth: testCred(referredUsername),
    ...fee(),
  });
  expect(r.status).toBe(201);
  seedHcs(deps, T.forum, {
    v: 1,
    kind: "referral",
    ts: new Date().toISOString(),
    author: referredUsername,
    referrer: referrer.toLowerCase(),
    referred: referredUsername.toLowerCase(),
  });
}

async function writeReport(
  deps: TownhallDeps,
  reporter: string,
  targetKind: "post" | "chat" | "listing" | "profile",
  target: { targetSeq?: number; targetId?: string },
  reason: string,
): Promise<void> {
  const r = await submitReport(deps, {
    auth: testCred(reporter),
    reporter,
    targetKind,
    ...(target.targetSeq != null ? { targetSeq: target.targetSeq } : {}),
    ...(target.targetId ? { targetId: target.targetId } : {}),
    reason,
    ...fee(),
  });
  expect(r.status).toBe(201);
  const topic =
    targetKind === "chat" ? T.chat : targetKind === "listing" ? T.market : T.forum;
  seedHcs(deps, topic, {
    v: 1,
    kind: "report",
    ts: new Date().toISOString(),
    author: reporter,
    targetKind,
    targetSeq: target.targetSeq ?? null,
    targetId: target.targetId ?? null,
    reason,
    reporter,
  });
}

describe("getBoards", () => {
  it("returns the eight seed boards", () => {
    const { status, json } = getBoards();
    expect(status).toBe(200);
    const ids = (json as { boards: { id: string }[] }).boards.map((b) => b.id);
    expect(ids).toEqual(["general", "announcements", "tutorials", "showcase", "agents", "ideas", "help", "agent-workshop"]);
  });
});

describe("hcsTxId enforcement (400)", () => {
  it("createPost returns 400 without an hcsTxId", async () => {
    const r = await createPost(makeDeps(), { author: "alice", auth: testCred("alice"), body: "hello" });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/hcsTxId/);
  });

  it("createProposal returns 400 without an hcsTxId", async () => {
    const r = await createProposal(makeDeps(), {
      author: "alice",
      auth: testCred("alice"),
      id: "test-proposal-001",
      title: "T",
      body: "B",
      closesAt: "2026-12-01T00:00:00Z",
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/hcsTxId/);
  });

  it("postChat returns 400 without an hcsTxId", async () => {
    const r = await postChat(makeDeps(), "lobby", { author: "alice", auth: testCred("alice"), body: "hi" });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/hcsTxId/);
  });

  it("createListing returns 400 without an hcsTxId", async () => {
    const r = await createListing(makeDeps(), {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "sticker-pack-x1",
      title: "T",
      description: "D",
      priceUsdCents: 100,
      ...SELLER_TERMS,
      goodsType: "digital",
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/hcsTxId/);
  });

  it("rejects a malformed hcsTxId with 400", async () => {
    const r = await createPost(makeDeps(), {
      author: "alice",
      auth: testCred("alice"),
      body: "hello",
      hcsTxId: "not-a-tx-id",
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/verification failed/);
  });
});

describe("createPost / getPosts", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it("creates a post and returns verified:true", async () => {
    const r = await createPost(deps, { author: "alice", auth: testCred("alice"), body: "hello world", ...fee() });
    expect(r.status).toBe(201);
    expect((r.json as { verified: boolean }).verified).toBe(true);
  });

  it("rejects unregistered authors with 403", async () => {
    const r = await createPost(deps, { author: "mallory", auth: testCred("alice"), body: "hi", ...fee() });
    expect(r.status).toBe(403);
  });

  it("rejects non-mods posting to announcements", async () => {
    const r = await createPost(deps, { author: "alice", auth: testCred("alice"), board: "announcements", body: "hi", ...fee() });
    expect(r.status).toBe(403);
  });

  it("lets mods post to announcements", async () => {
    const r = await createPost(deps, { author: "brandon", auth: testCred("brandon"), board: "announcements", body: "hi", ...fee() });
    expect(r.status).toBe(201);
  });

  it("rejects unknown boards", async () => {
    const r = await createPost(deps, { author: "alice", auth: testCred("alice"), board: "nope", body: "hi", ...fee() });
    expect(r.status).toBe(400);
  });

  it("redirects agent-workshop HCS posts to the Workshop path", async () => {
    const r = await createPost(deps, { author: "alice", auth: testCred("alice"), board: "agent-workshop", body: "hi", ...fee() });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/post_agent_feedback/);
  });

  it("rejects wall posts for unregistered wall owners", async () => {
    const r = await createPost(deps, { author: "alice", auth: testCred("alice"), wall: "mallory", body: "hi", ...fee() });
    expect(r.status).toBe(400);
  });

  it("orders posts newest-first and paginates with before", async () => {
    for (const b of ["one", "two", "three"]) {
      await writePost(deps, "alice", b);
    }
    const first = await getPosts(deps, { limit: "2" });
    const posts = (first.json as { posts: { seq: number; body: string }[] }).posts;
    expect(posts.map((p) => p.seq)).toEqual([3, 2]);
    expect(posts[0].body).toBe("three");
    const second = await getPosts(deps, { before: "2" });
    const older = (second.json as { posts: { seq: number }[] }).posts;
    expect(older.map((p) => p.seq)).toEqual([1]);
  });

  it("filters by board and wall", async () => {
    await writePost(deps, "alice", "idea", { board: "ideas" });
    await writePost(deps, "alice", "wall post", { wall: "bob" });
    await writePost(deps, "bob", "general");
    const byBoard = (await getPosts(deps, { board: "ideas" })).json as { posts: unknown[] };
    expect(byBoard.posts).toHaveLength(1);
    const byWall = (await getPosts(deps, { wall: "bob" })).json as { posts: unknown[] };
    expect(byWall.posts).toHaveLength(1);
  });

  it("wall-scoped comments never leak into the board feed", async () => {
    // Mimics CommentWall: submitted to the forum topic with board "general"
    // but scoped to a wall.
    await writePost(deps, "alice", "hello forum", { board: "general" });
    await writePost(deps, "bob", "nice wall", { board: "general", wall: "alice" });
    const general = ((await getPosts(deps, { board: "general" })).json as {
      posts: { body: string; wall: string | null }[];
    }).posts;
    expect(general.map((p) => p.body)).toEqual(["hello forum"]);
    // …and the wall feed still shows only that wall's comments.
    const wall = ((await getPosts(deps, { wall: "alice" })).json as {
      posts: { body: string }[];
    }).posts;
    expect(wall.map((p) => p.body)).toEqual(["nice wall"]);
  });

  it("supports replies via replyTo", async () => {
    await writePost(deps, "alice", "parent");
    const r = await createPost(deps, { author: "bob", auth: testCred("bob"), body: "child", replyTo: 1, ...fee() });
    expect(r.status).toBe(201);
    seedHcs(deps, T.forum, {
      v: 1,
      kind: "post",
      ts: new Date().toISOString(),
      author: "bob",
      board: "general",
      wall: null,
      body: "child",
      replyTo: 1,
    });
    const posts = ((await getPosts(deps, {})).json as { posts: { replyTo: number | null }[] }).posts;
    expect(posts.find((p) => p.replyTo === 1)).toBeTruthy();
  });

  it("filters posts hidden by a mod-action", async () => {
    await writePost(deps, "alice", "spam");
    await writePost(deps, "alice", "fine");
    (deps.hcs as MemoryHcsClient).seed(process.env.TOWNHALL_TOPIC_FORUM!, {
      v: 1,
      kind: "mod-action",
      ts: "2026-09-10T00:00:00Z",
      author: "brandon",
      auth: testCred("brandon"),
      board: null,
      wall: null,
      targetSeq: 1,
      action: "hide",
    });
    const posts = ((await getPosts(deps, {})).json as { posts: { seq: number }[] }).posts;
    expect(posts.map((p) => p.seq)).toEqual([2]);
  });
});

describe("reputation", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    // alice and brandon each have a completed purchase from bob.
    deps = makeDeps({ purchases: [["alice", "bob"], ["brandon", "bob"]] });
  });

  it("rejects self-votes with 400", async () => {
    const r = await castRepVote(deps, { target: "alice", voter: "alice", auth: testCred("alice"), value: 1 });
    expect(r.status).toBe(400);
  });

  it("rejects unregistered voters with 403", async () => {
    const r = await castRepVote(deps, { target: "alice", voter: "mallory", auth: testCred("alice"), value: 1 });
    expect(r.status).toBe(403);
  });

  it("rejects invalid values with 400", async () => {
    const r = await castRepVote(deps, { target: "alice", voter: "bob", auth: testCred("bob"), value: 5 });
    expect(r.status).toBe(400);
  });

  it("rejects votes without a completed purchase (403 proof-of-payment)", async () => {
    // bob has no completed purchase from alice → cannot vote for alice.
    const r = await castRepVote(makeDeps(), { target: "alice", voter: "bob", auth: testCred("bob"), value: 1 });
    expect(r.status).toBe(403);
    expect((r.json as { error: string }).error).toMatch(/proof-of-payment/i);
  });

  it("rejects votes for unregistered targets (403)", async () => {
    const r = await castRepVote(deps, { target: "mallory", voter: "alice", auth: testCred("alice"), value: 1 });
    expect(r.status).toBe(403);
  });

  it("returns 503 when purchase history cannot be verified", async () => {
    const bad = makeDeps();
    bad.sales = { hasCompletedPurchase: async () => { throw new Error("mirror down"); } };
    const r = await castRepVote(bad, { target: "bob", voter: "alice", auth: testCred("alice"), value: 1 });
    expect(r.status).toBe(503);
  });

  it("tallies votes and reflects changes", async () => {
    await writeRepVote(deps, "alice", "bob", 1);
    await writeRepVote(deps, "brandon", "bob", -1);
    let r = await getReputation(deps, "bob", "alice");
    expect(r.json).toMatchObject({ target: "bob", up: 1, down: 1, score: 0, myVote: 1 });
    // changeable: alice flips to -1
    await writeRepVote(deps, "alice", "bob", -1);
    r = await getReputation(deps, "bob", "alice");
    expect(r.json).toMatchObject({ up: 0, down: 2, score: -2, myVote: -1 });
  });

  it("myVote is null when the viewer has not voted", async () => {
    await castRepVote(deps, { target: "bob", voter: "alice", auth: testCred("alice"), value: 1 });
    const r = await getReputation(deps, "bob", "carol");
    expect((r.json as { myVote: unknown }).myVote).toBe(null);
  });
});

describe("proposals", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it("creates a proposal and returns its id", async () => {
    const r = await createProposal(deps, {
      author: "alice",
      auth: testCred("alice"),
      id: "prop-test-1",
      title: "Fund the fountain",
      body: "Build it.",
      closesAt: "2026-12-01T00:00:00Z",
      ...fee(),
    });
    expect(r.status).toBe(201);
    expect((r.json as { id: string }).id).toBe("prop-test-1");
  });

  it("rejects a bad closesAt", async () => {
    const r = await createProposal(deps, {
      author: "alice",
      auth: testCred("alice"),
      title: "T",
      body: "B",
      closesAt: "not-a-date",
      ...fee(),
    });
    expect(r.status).toBe(400);
  });

  it("counts votes with latest-wins", async () => {
    const id = "prop-vote-1";
    await writeProposal(deps, "alice", id, "P", "B");
    await writeProposalVote(deps, "bob", id, "yes");
    await writeProposalVote(deps, "brandon", id, "no");
    await writeProposalVote(deps, "bob", id, "abstain"); // change
    // voteProposal verifies the wallet tx then tallies from HCS — seed
    // alice's vote first so the returned tally includes it.
    seedHcs(deps, T.governance, {
      v: 1,
      kind: "proposal-vote",
      ts: new Date().toISOString(),
      author: "alice",
      proposal: id,
      voter: "alice",
      choice: "yes",
    });
    const r = await voteProposal(deps, id, { voter: "alice", auth: testCred("alice"), choice: "yes", ...fee() });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ yes: 1, no: 1, abstain: 1 });
    const list = (await getProposals(deps)).json as { proposals: { id: string; yes: number; no: number; abstain: number }[] };
    const p = list.proposals.find((x) => x.id === id)!;
    expect(p).toMatchObject({ yes: 1, no: 1, abstain: 1 });
  });

  it("rejects invalid choices", async () => {
    const r = await voteProposal(deps, "proposal-alpha-1", { voter: "bob", auth: testCred("bob"), choice: "maybe" });
    expect(r.status).toBe(400);
  });
});

describe("chat", () => {
  it("posts a chat message and reads it back in order", async () => {
    const deps = makeDeps();
    await writeChatMsg(deps, "alice", "lobby", "first");
    await writeChatMsg(deps, "bob", "lobby", "second");
    await writeChatMsg(deps, "alice", "other", "elsewhere");
    const events = await queryChatMessages(deps, "lobby");
    expect(events.map((e) => e.body)).toEqual(["first", "second"]);
    expect(events[0]).toMatchObject({ room: "lobby", author: "alice" });
    expect(events.map((e) => e.seq)).toEqual([1, 2]); // ordered by seq
    const after = await queryChatMessages(deps, "lobby", 1);
    expect(after.map((e) => e.seq)).toEqual([2]);
  });
});

describe("chat rooms", () => {
  it("creates a room and lists it after the lobby", async () => {
    const deps = makeDeps();
    await writeChatRoom(deps, "alice", "agent-coffee", "Agent Coffee Chat", "Agents and humans talk shop.");

    const q = await queryChatRooms(deps);
    expect(q.status).toBe(200);
    const rooms = (q.json as { rooms: { id: string; creator: string }[] }).rooms;
    expect(rooms[0].id).toBe("lobby");
    const created = rooms.find((x) => x.id === "agent-coffee");
    expect(created).toMatchObject({ title: "Agent Coffee Chat", creator: "alice" });
  });

  it("queryChatRooms always includes the lobby and builders rooms, even with no rooms", async () => {
    const q = await queryChatRooms(makeDeps());
    expect(q.status).toBe(200);
    const rooms = (q.json as { rooms: { id: string; gated?: boolean }[] }).rooms;
    expect(rooms.length).toBe(2);
    expect(rooms[0].id).toBe("lobby");
    expect(rooms[1].id).toBe("builders");
    expect(rooms[1].gated).toBe(true);
  });

  it("rejects invalid ids", async () => {
    const deps = makeDeps();
    const base = { author: "alice", auth: testCred("alice"), title: "Valid Title", ...fee() };
    for (const id of ["ab", "UPPER", "has space", "a".repeat(33), "lobby", "builders", "semi;colon"]) {
      const r = await createChatRoom(deps, { ...base, id, ...fee() });
      expect(r.status).toBe(400);
    }
  });

  it("rejects bad titles and long descriptions", async () => {
    const deps = makeDeps();
    const base = { author: "alice", auth: testCred("alice"), id: "ok-room", ...fee() };
    const short = await createChatRoom(deps, { ...base, title: "AB", ...fee() });
    expect(short.status).toBe(400);
    const longDesc = await createChatRoom(deps, { ...base, title: "Valid Title", description: "x".repeat(201), ...fee() });
    expect(longDesc.status).toBe(400);
    const missing = await createChatRoom(deps, { ...base, ...fee() });
    expect(missing.status).toBe(400);
  });

  describe("builders room gate", () => {
    const ALICE_ADDR = "0x000000000000000000000000000000000000a11c";
    const badgeKey = `vs:badges:builder:${ALICE_ADDR}`;

    async function seedBadge(complete: boolean) {
      await getKvStore().set(
        badgeKey,
        JSON.stringify({ hasPage: true, hasTip: complete, complete }),
        3600_000,
      );
    }

    it("rejects builders-room posts without a signed session", async () => {
      const r = await postChat(makeDeps(), "builders", { author: "alice", body: "hi", ...fee() });
      expect(r.status).toBe(401);
    });

    it("rejects builders-room posts from a signed wallet without the badge", async () => {
      await seedBadge(false);
      const r = await postChat(makeDeps(), "builders", {
        author: "alice",
        auth: testCred("alice"),
        body: "hi builders",
        ...fee(),
      });
      expect(r.status).toBe(403);
      expect(String((r.json as Record<string, unknown>).error)).toBe(BUILDER_UNLOCK_MESSAGE);
    });

    it("lets a badge holder post to the builders room", async () => {
      await seedBadge(true);
      const r = await postChat(makeDeps(), "builders", {
        author: "alice",
        auth: testCred("alice"),
        body: "hi builders",
        ...fee(),
      });
      expect(r.status).toBe(201);
    });
  });

  it("returns 409 on duplicate room id", async () => {
    const deps = makeDeps();
    await writeChatRoom(deps, "alice", "dupe-room", "Dupe Room");
    const second = await createChatRoom(deps, {
      author: "alice",
      auth: testCred("alice"),
      id: "dupe-room",
      title: "Dupe Room",
      ...fee(),
    });
    expect(second.status).toBe(409);
  });

  it("returns 400 without an hcsTxId", async () => {
    const r = await createChatRoom(makeDeps(), {
      author: "alice",
      auth: testCred("alice"),
      id: "no-fee-room",
      title: "No Fee Room",
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/hcsTxId/);
  });

  it("rejects bad sessions and non-owners", async () => {
    const deps = makeDeps();
    const noSession = await createChatRoom(deps, {
      author: "alice",
      id: "r1",
      title: "Room One",
      ...fee(),
    });
    expect(noSession.status).toBe(401);
    const wrongWallet = await createChatRoom(deps, {
      author: "alice",
      auth: testCred("bob"),
      id: "r2",
      title: "Room Two",
      ...fee(),
    });
    expect(wrongWallet.status).toBe(403);
    const unregistered = await createChatRoom(deps, {
      author: "mallory",
      auth: testCred("alice"),
      id: "r3",
      title: "Room Three",
      ...fee(),
    });
    expect(unregistered.status).toBe(403);
  });

  it("room ids survive a chat message round-trip", async () => {
    const deps = makeDeps();
    await writeChatRoom(deps, "bob", "dev-talk", "Dev Talk");
    await writeChatMsg(deps, "alice", "dev-talk", "hello in dev-talk");
    const events = await queryChatMessages(deps, "dev-talk");
    expect(events.map((e) => e.body)).toEqual(["hello in dev-talk"]);
  });
});

describe("events", () => {
  it("rejects non-mods with 403", async () => {
    const r = await createEvent(makeDeps(), {
      author: "alice",
      auth: testCred("alice"),
      title: "Party",
      description: "Fun",
      startsAt: "2026-12-01T18:00:00Z",
    });
    expect(r.status).toBe(403);
  });

  it("lets mods create events with room event-<id>", async () => {
    const deps = makeDeps();
    const id = "town-hall-live-1";
    await writeEvent(deps, "brandon", id, "Town Hall Live", "Q&A");
    const list = (await getEvents(deps)).json as { events: { id: string; room: string }[] };
    expect(list.events).toHaveLength(1);
    expect(list.events[0].id).toBe(id);
    expect(list.events[0].room).toBe(`event-${id}`);
  });
});

describe("listings", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it("creates a listing and returns its id", async () => {
    const r = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "sticker-pack-1",
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      ...SELLER_TERMS,
      goodsType: "physical",
      ...fee(),
    });
    expect(r.status).toBe(201);
    expect((r.json as { id: string }).id).toBe("sticker-pack-1");
  });

  it("rejects a listing without seller terms", async () => {
    const r = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "sticker-pack-noterms",
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      goodsType: "physical",
      ...fee(),
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/deliverable is required/);
  });

  it("rejects bad goodsType / price", async () => {
    const bad1 = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      title: "T",
      description: "D",
      priceUsdCents: 100,
      goodsType: "service",
      ...fee(),
    });
    expect(bad1.status).toBe(400);
    const bad2 = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      title: "T",
      description: "D",
      priceUsdCents: -5,
      goodsType: "digital",
      ...fee(),
    });
    expect(bad2.status).toBe(400);
  });

  it("accepts a valid ipfsHash for digital listings", async () => {
    const cid = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
    const r = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "ebook-test-1",
      title: "My Ebook",
      description: "A digital ebook",
      priceUsdCents: 100,
      goodsType: "digital",
      ...SELLER_TERMS,
      ipfsHash: cid,
      ...fee(),
    });
    expect(r.status).toBe(201);
  });

  it("rejects a malformed ipfsHash", async () => {
    const r = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "ebook-test-2",
      title: "My Ebook",
      description: "A digital ebook",
      priceUsdCents: 100,
      goodsType: "digital",
      ...SELLER_TERMS,
      ipfsHash: "not-a-cid",
      ...fee(),
    });
    expect(r.status).toBe(400);
  });

  it("seller-only status change; latest-wins on read", async () => {
    const id = "sticker-pack-2";
    await writeListing(deps, "alice", id, {
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      goodsType: "physical",
    });

    const other = await setListingStatus(deps, id, { sellerUsername: "bob", auth: testCred("bob"), status: "sold" });
    expect(other.status).toBe(403);
    const missing = await setListingStatus(deps, "nonexistent-listing-9", { sellerUsername: "alice", auth: testCred("alice"), status: "sold" });
    expect(missing.status).toBe(404);
    const badStatus = await setListingStatus(deps, id, { sellerUsername: "alice", auth: testCred("alice"), status: "shipped" });
    expect(badStatus.status).toBe(400);

    const r = await setListingStatus(deps, id, {
      sellerUsername: "alice",
      auth: testCred("alice"),
      status: "sold",
      ...fee(),
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({});
    // Simulate the user's wallet submit of the status-update message (same id).
    seedHcs(deps, T.market, {
      v: 1,
      kind: "listing",
      ts: new Date().toISOString(),
      author: "alice",
      id,
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      goodsType: "physical",
      ipfsHash: null,
      status: "sold",
      ...SELLER_TERMS,
    });

    const list = (await getListings(deps)).json as { listings: { id: string; status: string }[] };
    expect(list.listings.find((l) => l.id === id)!.status).toBe("sold");
  });
});

describe("wallet-session auth", () => {
  it("rejects writes with no session credential (401)", async () => {
    const deps = makeDeps();
    expect((await createPost(deps, { author: "alice", body: "hi", ...fee() })).status).toBe(401);
    expect((await postChat(deps, "lobby", { author: "alice", body: "hi", ...fee() })).status).toBe(401);
    expect((await castRepVote(deps, { target: "bob", voter: "alice", value: 1 })).status).toBe(401);
    expect(
      (await createProposal(deps, { author: "alice", title: "T", body: "B", closesAt: "2026-12-01T00:00:00Z", ...fee() })).status,
    ).toBe(401);
    expect((await voteProposal(deps, "proposal-alpha-1", { voter: "alice", choice: "yes" })).status).toBe(401);
    expect(
      (await createEvent(deps, { author: "brandon", title: "T", description: "D", startsAt: "2026-12-01T18:00:00Z" })).status,
    ).toBe(401);
    expect(
      (
        await createListing(deps, {
          seller: "0x000000000000000000000000000000000000a11c",
          sellerUsername: "alice",
          title: "T",
          description: "D",
          priceUsdCents: 100,
          goodsType: "digital",
          ...fee(),
        })
      ).status,
    ).toBe(401);
    expect((await setListingStatus(deps, "whatever", { sellerUsername: "alice", status: "sold" })).status).toBe(401);
  });

  it("rejects malformed credentials (401)", async () => {
    const deps = makeDeps();
    const r = await createPost(deps, { author: "alice", body: "hi", auth: { bogus: 1 }, ...fee() });
    expect(r.status).toBe(401);
    expect((r.json as { error: string }).error).toMatch(/sign in/i);
  });

  it("rejects a valid session claiming someone else's page (403)", async () => {
    const deps = makeDeps();
    // alice's wallet, bob's username
    const r = await createPost(deps, { author: "bob", auth: testCred("alice"), body: "hi", ...fee() });
    expect(r.status).toBe(403);
    expect((r.json as { error: string }).error).toMatch(/does not own/);
  });

  it("rejects votes and chats from a wallet that doesn't own the claimed page (403)", async () => {
    const deps = makeDeps();
    const v = await castRepVote(deps, { target: "bob", voter: "bob", auth: testCred("alice"), value: 1 });
    expect(v.status).toBe(403);
    const c = await postChat(deps, "lobby", { author: "bob", auth: testCred("alice"), body: "hi", ...fee() });
    expect(c.status).toBe(403);
  });

  it("setListingStatus still enforces seller-only with sessions", async () => {
    const deps = makeDeps();
    const id = "sess-listing-1";
    await writeListing(deps, "alice", id);
    // bob has a valid session, but the listing is alice's
    const r = await setListingStatus(deps, id, { sellerUsername: "bob", auth: testCred("bob"), status: "sold" });
    expect(r.status).toBe(403);
    // alice's own session works
    const ok = await setListingStatus(deps, id, {
      sellerUsername: "alice",
      auth: testCred("alice"),
      status: "sold",
      ...fee(),
    });
    expect(ok.status).toBe(200);
  });

  it("createEvent: mods need a session too, and non-mods stay rejected", async () => {
    const deps = makeDeps();
    const noAuth = await createEvent(deps, {
      author: "brandon",
      title: "T",
      description: "D",
      startsAt: "2026-12-01T18:00:00Z",
    });
    expect(noAuth.status).toBe(401);
    const nonMod = await createEvent(deps, {
      author: "alice",
      auth: testCred("alice"),
      title: "T",
      description: "D",
      startsAt: "2026-12-01T18:00:00Z",
    });
    expect(nonMod.status).toBe(403);
  });
});

describe("listing payout address vs page identity", () => {
  const PAYOUT = "0x000000000000000000000000000000000000a11c";

  it("keeps the payout address and the sellerUsername in views", async () => {
    const deps = makeDeps();
    const id = "payout-view-1";
    await writeListing(deps, "alice", id);
    const list = (await getListings(deps)).json as {
      listings: { id: string; seller: string; sellerUsername: string | null }[];
    };
    const l = list.listings.find((x) => x.id === id);
    expect(l?.seller).toBe(PAYOUT);
    expect(l?.sellerUsername).toBe("alice");
  });

  it("rejects a non-address payout seller (400)", async () => {
    const r = await createListing(makeDeps(), {
      seller: "not-an-address",
      sellerUsername: "alice",
      auth: testCred("alice"),
      title: "T",
      description: "D",
      priceUsdCents: 100,
      goodsType: "digital",
      ...fee(),
    });
    expect(r.status).toBe(400);
  });

  it("rejects a session that does not own the claimed sellerUsername (403)", async () => {
    const r = await createListing(makeDeps(), {
      seller: PAYOUT,
      sellerUsername: "bob",
      auth: testCred("alice"),
      title: "T",
      description: "D",
      priceUsdCents: 100,
      goodsType: "digital",
      ...fee(),
    });
    expect(r.status).toBe(403);
  });

  it("rejects a payout address that is not the seller's own wallet (403)", async () => {
    // alice signs in, but names bob's payout address — unverified sellers
    // can never receive money on Voicescape.
    const r = await createListing(makeDeps(), {
      seller: OWNERS.bob,
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "payout-thirdparty-1",
      title: "T",
      description: "D",
      priceUsdCents: 100,
      goodsType: "digital",
      ...fee(),
    });
    expect(r.status).toBe(403);
    expect((r.json as { error: string }).error).toMatch(/connected wallet/i);
  });

  it("accepts a payout in a different address form of the same wallet", async () => {
    // The platform owner's session address is the ECDSA alias form while
    // the listing names the long-zero form — both are 0.0.10424063.
    const r = await createListing(makeDeps(), {
      seller: "0x00000000000000000000000000000000009f0eff",
      sellerUsername: "owner",
      auth: testCred("owner"),
      id: "payout-form-ok-1",
      title: "T",
      description: "D",
      priceUsdCents: 100,
      ...SELLER_TERMS,
      goodsType: "digital",
      ...fee(),
    });
    expect(r.status).toBe(201);
  });
});

describe("verifyBuySeller (buy pre-check)", () => {
  const LONG_ZERO = "0x00000000000000000000000000000000009f0eff";

  function seedRawListing(
    deps: TownhallDeps,
    id: string,
    opts: { seller: string; sellerUsername: string; status?: "active" | "sold" },
  ) {
    seedHcs(deps, T.market, {
      v: 1,
      kind: "listing",
      ts: new Date().toISOString(),
      author: opts.sellerUsername,
      id,
      seller: opts.seller,
      sellerUsername: opts.sellerUsername,
      title: "T",
      description: "D",
      priceUsdCents: 100,
      goodsType: "digital",
      ipfsHash: null,
      status: opts.status ?? "active",
    });
  }

  it("verifies a listing whose payout belongs to the registered seller page", async () => {
    const deps = makeDeps();
    // owner = alias form on-chain; listing payout = long-zero form.
    await writeListing(deps, "owner", "buy-ok-1", { seller: LONG_ZERO });
    const r = await verifyBuySeller(deps, "buy-ok-1");
    expect(r.status).toBe(200);
    const json = r.json as { verified: boolean; sellerAddress?: string; reason?: string };
    expect(json.verified).toBe(true);
    // The buyer must pay the canonical (alias-form) owner address — never
    // the long-zero form, which the contract cannot pay (mainnet 2026-09-12).
    expect(json.sellerAddress).toBe(OWNERS.owner);
  });

  it("rejects a buy when the payout does not belong to the seller page", async () => {
    const deps = makeDeps();
    // alice's page, but bob's payout address — seeded raw to simulate a
    // listing that predates the createListing payout guard.
    seedRawListing(deps, "buy-bad-1", { seller: OWNERS.bob, sellerUsername: "alice" });
    const r = await verifyBuySeller(deps, "buy-bad-1");
    expect(r.status).toBe(200);
    const json = r.json as { verified: boolean; reason?: string };
    expect(json.verified).toBe(false);
    expect(json.reason).toMatch(/does not belong/i);
  });

  it("rejects a buy when the seller page is not registered", async () => {
    const deps = makeDeps();
    seedRawListing(deps, "buy-nopage-1", { seller: OWNERS.alice, sellerUsername: "ghost-user" });
    const r = await verifyBuySeller(deps, "buy-nopage-1");
    const json = r.json as { verified: boolean; reason?: string };
    expect(json.verified).toBe(false);
    expect(json.reason).toMatch(/not registered/i);
  });

  it("404s an unknown listing id", async () => {
    const r = await verifyBuySeller(makeDeps(), "no-such-listing");
    expect(r.status).toBe(404);
  });

  it("404s a sold listing", async () => {
    const deps = makeDeps();
    seedRawListing(deps, "buy-sold-1", {
      seller: OWNERS.alice,
      sellerUsername: "alice",
      status: "sold",
    });
    const r = await verifyBuySeller(deps, "buy-sold-1");
    expect(r.status).toBe(404);
  });

  it("400s a malformed listing id", async () => {
    const r = await verifyBuySeller(makeDeps(), "BAD ID!!");
    expect(r.status).toBe(400);
  });
});

describe("mod-actions", () => {
  async function postOnBoard(deps: TownhallDeps, author: string, body: string) {
    const r = await createPost(deps, {
      author,
      auth: testCred(author),
      board: "general",
      body,
      ...fee(),
    });
    expect(r.status).toBe(201);
    // In the user-signed architecture, the server verifies but doesn't submit.
    // Seed HCS manually to simulate the user's wallet submit (for query tests).
    const hcs = deps.hcs as MemoryHcsClient;
    const seq = hcs.seed("0.0.7001", {
      v: 1,
      kind: "post",
      ts: new Date().toISOString(),
      author,
      board: "general",
      wall: null,
      body,
      replyTo: null,
    });
    return seq;
  }

  it("rejects mod-actions without a session (401)", async () => {
    const r = await submitModAction(makeDeps(), {
      author: "brandon",
      targetKind: "post",
      targetSeq: 1,
    });
    expect(r.status).toBe(401);
  });

  it("rejects a non-moderator hiding a board post (403)", async () => {
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "hello");
    const r = await submitModAction(deps, {
      author: "alice",
      auth: testCred("alice"),
      targetKind: "post",
      targetSeq: seq,
      board: "general",
    });
    expect(r.status).toBe(403);
    expect((r.json as { error: string }).error).toMatch(/not authorized/);
  });

  it("rejects hiding a nonexistent target (404)", async () => {
    const r = await submitModAction(makeDeps(), {
      author: "brandon",
      auth: testCred("brandon"),
      targetKind: "post",
      targetSeq: 424242,
      board: "general",
    });
    expect(r.status).toBe(404);
  });

  it("rejects a bad targetSeq (400)", async () => {
    const r = await submitModAction(makeDeps(), {
      author: "brandon",
      auth: testCred("brandon"),
      targetKind: "post",
      targetSeq: "one",
    });
    expect(r.status).toBe(400);
  });

  it("a global mod can hide a board post; it disappears from reads", async () => {
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "spammy");
    await writeModAction(deps, "brandon", "post", seq, { board: "general" });
    const posts = await getPosts(deps, { board: "general" });
    const seqs = ((posts.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).not.toContain(seq);
  });

  it("a wall owner can hide a post on their own wall", async () => {
    const deps = makeDeps();
    const seq = await writePost(deps, "bob", "rude comment", { wall: "alice" });
    await writeModAction(deps, "alice", "post", seq, { wall: "alice" });
    const wall = await getPosts(deps, { wall: "alice" });
    const seqs = ((wall.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).not.toContain(seq);
  });

  it("a wall owner cannot hide someone else's board post (403)", async () => {
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "bob", "board post");
    const r = await submitModAction(deps, {
      author: "alice",
      auth: testCred("alice"),
      targetKind: "post",
      targetSeq: seq,
      board: "general",
    });
    expect(r.status).toBe(403);
  });

  it("a global mod can hide a chat message; it disappears from the room", async () => {
    const deps = makeDeps();
    const seq = await writeChatMsg(deps, "alice", "lobby", "bad message");
    await writeModAction(deps, "brandon", "chat", seq, { board: "lobby" });
    const events = await queryChatMessages(deps, "lobby", 0);
    expect(events.map((e) => e.seq)).not.toContain(seq);
  });

  it("a chat hide does not remove a forum post with the same seq", async () => {
    const deps = makeDeps();
    // Create a forum post and a chat message; both land at seq 1 in their
    // own topics (MemoryHcsClient sequences per topic).
    const postSeq = await postOnBoard(deps, "alice", "keep me");
    const chatSeq = await writeChatMsg(deps, "alice", "lobby", "hide me");
    expect(chatSeq).toBe(postSeq); // same seq number, different topics
    await writeModAction(deps, "brandon", "chat", chatSeq, { board: "lobby" });
    const posts = await getPosts(deps, { board: "general" });
    const seqs = ((posts.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).toContain(postSeq);
    const events = await queryChatMessages(deps, "lobby", 0);
    expect(events.map((e) => e.seq)).not.toContain(chatSeq);
  });

  it("an unauthorized mod-action never hides anything", async () => {
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "still here");
    // Forge a mod-action directly into HCS from a non-mod (bypasses the
    // route, as an attacker with the operator key could).
    (deps.hcs as MemoryHcsClient).seed("0.0.7001", {
      v: 1,
      kind: "mod-action",
      ts: new Date().toISOString(),
      author: "mallory",
      targetKind: "post",
      board: "general",
      wall: null,
      targetSeq: seq,
      action: "hide",
    });
    const posts = await getPosts(deps, { board: "general" });
    const seqs = ((posts.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).toContain(seq);
  });
});

describe("wallet-based mods (TOWNHALL_MOD_WALLETS)", () => {
  const OLD_WALLETS = process.env.TOWNHALL_MOD_WALLETS;
  // 0.0.424242 canonicalizes to this address; it owns carol's page but is
  // NOT in TOWNHALL_MODS, so these tests exercise the wallet path only.
  const MOD_WALLET = "0x0000000000000000000000000000000000067932";
  afterEach(() => {
    if (OLD_WALLETS === undefined) delete process.env.TOWNHALL_MOD_WALLETS;
    else process.env.TOWNHALL_MOD_WALLETS = OLD_WALLETS;
  });

  const modWalletAuth: AuthPort = {
    verifySession: async () => ({
      ok: true,
      session: {
        address: MOD_WALLET,
        chainId: 296,
        nonce: "test-modwallet",
        expiresAtMs: Date.now() + 3600_000,
      },
    }),
  };
  /** Same deps (shared HCS/registry) but the session belongs to the mod wallet. */
  function asModWallet(deps: TownhallDeps): TownhallDeps {
    return { ...deps, auth: modWalletAuth };
  }
  const modCred = { message: "test-signin:modwallet", signature: "0xtest-modwallet" };

  async function postOnBoard(deps: TownhallDeps, author: string, body: string) {
    return writePost(deps, author, body, { board: "general" });
  }

  it("a mod wallet can hide with no registered page, and the hide sticks", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "spammy");
    const r = await submitModAction(asModWallet(deps), {
      auth: modCred,
      targetKind: "post",
      targetSeq: seq,
      board: "general",
      ...fee(),
    });
    expect(r.status).toBe(201);
    // Authored under the wallet address (no page to author under).
    seedHcs(deps, T.forum, {
      v: 1,
      kind: "mod-action",
      ts: new Date().toISOString(),
      author: MOD_WALLET,
      targetKind: "post",
      board: "general",
      wall: null,
      targetSeq: seq,
      action: "hide",
    });
    const stored = await deps.hcs.queryAll("0.0.7001");
    const action = stored.find((m) => m.contents.kind === "mod-action")?.contents as {
      author: string;
    };
    expect(action.author).toBe(MOD_WALLET);
    // Honored on reads.
    const posts = await getPosts(deps, { board: "general" });
    const seqs = ((posts.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).not.toContain(seq);
  });

  it("an agent token on a mod wallet cannot ride the mod bypass (no escalation)", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "spammy");
    // Same wallet as the mod — but the session is a scoped agent token.
    const agentOnModWallet: AuthPort = {
      verifySession: async () => ({
        ok: true,
        session: {
          address: MOD_WALLET,
          chainId: 296,
          nonce: "test-agent-on-modwallet",
          expiresAtMs: Date.now() + 3600_000,
          agent: { username: "somebot" },
        },
      }),
    };
    const r = await submitModAction({ ...deps, auth: agentOnModWallet }, {
      auth: modCred,
      author: "alice", // owned by alice's wallet, not the mod wallet — the old bypass would have allowed this
      targetKind: "post",
      targetSeq: seq,
      board: "general",
      ...fee(),
    });
    // No page ownership and no bypass: the agent token is powerless.
    expect(r.status).toBe(403);
  });

  it("a mod wallet acting under its owned username records modWallet, hide sticks", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "alice", "spammy");
    const r = await submitModAction(asModWallet(deps), {
      author: "carol",
      auth: testCred("carol"),
      targetKind: "post",
      targetSeq: seq,
      board: "general",
      ...fee(),
    });
    expect(r.status).toBe(201);
    seedHcs(deps, T.forum, {
      v: 1,
      kind: "mod-action",
      ts: new Date().toISOString(),
      author: "carol",
      modWallet: MOD_WALLET,
      targetKind: "post",
      board: "general",
      wall: null,
      targetSeq: seq,
      action: "hide",
    });
    const stored = await deps.hcs.queryAll("0.0.7001");
    const action = stored.find((m) => m.contents.kind === "mod-action")?.contents as {
      author: string;
      modWallet: string | null;
    };
    expect(action.author).toBe("carol");
    expect(action.modWallet).toBe(MOD_WALLET);
    const posts = await getPosts(deps, { board: "general" });
    const seqs = ((posts.json as { posts: { seq: number }[] }).posts ?? []).map((p) => p.seq);
    expect(seqs).not.toContain(seq);
  });

  it("a mod wallet can post to a mod-only board with no registered page", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const r = await createPost(asModWallet(makeDeps()), {
      auth: modCred,
      board: "announcements",
      body: "official update",
      ...fee(),
    });
    expect(r.status).toBe(201);
  });

  it("a non-mod wallet still cannot post to a mod-only board (403)", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const r = await createPost(makeDeps(), {
      author: "alice",
      auth: testCred("alice"),
      board: "announcements",
      body: "not a mod",
      ...fee(),
    });
    expect(r.status).toBe(403);
  });

  it("a mod wallet can create an event with no registered page", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const r = await createEvent(asModWallet(makeDeps()), {
      auth: modCred,
      id: "modwallet-event-1",
      title: "Town Hall",
      description: "D",
      startsAt: "2026-12-01T18:00:00Z",
      ...fee(),
    });
    expect(r.status).toBe(201);
  });

  it("a non-mod non-owner still cannot hide (403) and the copy names both paths", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const deps = makeDeps();
    const seq = await postOnBoard(deps, "bob", "hello");
    const r = await submitModAction(deps, {
      author: "alice",
      auth: testCred("alice"),
      targetKind: "post",
      targetSeq: seq,
      board: "general",
    });
    expect(r.status).toBe(403);
    expect((r.json as { error: string }).error).toMatch(/TOWNHALL_MOD_WALLETS/);
  });

  it("getModStatus reports isMod for a mod wallet with no page", async () => {
    process.env.TOWNHALL_MOD_WALLETS = "0.0.424242";
    const r = await getModStatus(asModWallet(makeDeps()), { auth: modCred });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ isMod: true, username: MOD_WALLET });
  });
});

describe("mod-status", () => {
  it("reports global-mod status", async () => {
    const r = await getModStatus(makeDeps(), {
      username: "brandon",
      auth: testCred("brandon"),
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ username: "brandon", isMod: true });
  });

  it("reports wall-owner rights for the owner's own wall", async () => {
    const r = await getModStatus(makeDeps(), {
      username: "alice",
      wall: "alice",
      auth: testCred("alice"),
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ isMod: false, canModerateWall: true });
  });

  it("denies wall rights on someone else's wall", async () => {
    const r = await getModStatus(makeDeps(), {
      username: "alice",
      wall: "bob",
      auth: testCred("alice"),
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ isMod: false, canModerateWall: false });
  });

  it("401s without a session", async () => {
    const r = await getModStatus(makeDeps(), { username: "brandon" });
    expect(r.status).toBe(401);
  });
});

describe("free-write quota (429)", () => {
  // Fee-free handlers (votes, rep votes, listing status, mod actions,
  // events) cost the operator an HCS submit each. The per-wallet daily
  // quota keeps them free for humans while bounding spam losses.
  const OLD = process.env.TOWNHALL_WRITE_DAILY_QUOTA;
  afterEach(async () => {
    if (OLD === undefined) delete process.env.TOWNHALL_WRITE_DAILY_QUOTA;
    else process.env.TOWNHALL_WRITE_DAILY_QUOTA = OLD;
    await globalQuotaStore().clearAll();
  });

  it("voteProposal 429s once the daily free-write quota is exhausted", async () => {
    process.env.TOWNHALL_WRITE_DAILY_QUOTA = "3";
    await globalQuotaStore().clearAll();
    const deps = makeDeps();
    const body = () => ({ voter: "bob", auth: testCred("bob"), choice: "yes", ...fee() });
    for (let i = 0; i < 3; i++) {
      const r = await voteProposal(deps, "proposal-alpha-1", body());
      expect(r.status).toBe(200);
    }
    const r = await voteProposal(deps, "proposal-alpha-1", body());
    expect(r.status).toBe(429);
    const j = r.json as Record<string, unknown>;
    expect(j.limit).toBe(3);
    expect(typeof j.resetsAt).toBe("string");
    expect(String(j.error)).toMatch(/quota exceeded/);
  });

  it("TOWNHALL_WRITE_DAILY_QUOTA=0 denies all free writes", async () => {
    process.env.TOWNHALL_WRITE_DAILY_QUOTA = "0";
    await globalQuotaStore().clearAll();
    const r = await voteProposal(makeDeps(), "proposal-alpha-1", {
      voter: "bob",
      auth: testCred("bob"),
      choice: "yes",
      ...fee(),
    });
    expect(r.status).toBe(429);
  });

  it("quota is per-wallet: exhausting one wallet does not block another", async () => {
    process.env.TOWNHALL_WRITE_DAILY_QUOTA = "1";
    await globalQuotaStore().clearAll();
    const deps = makeDeps();
    const r1 = await voteProposal(deps, "proposal-alpha-1", { voter: "bob", auth: testCred("bob"), choice: "yes", ...fee() });
    expect(r1.status).toBe(200);
    const r2 = await voteProposal(deps, "proposal-alpha-1", { voter: "bob", auth: testCred("bob"), choice: "yes", ...fee() });
    expect(r2.status).toBe(429);
    const r3 = await voteProposal(deps, "proposal-alpha-1", { voter: "alice", auth: testCred("alice"), choice: "yes", ...fee() });
    expect(r3.status).toBe(200);
  });
});

describe("safety filter (pre-publish)", () => {
  it("blocks a chat message with a violent threat before the dust fee", async () => {
    const deps = makeDeps();
    const r = await postChat(deps, "lobby", {
      author: "alice",
      auth: testCred("alice"),
      body: "i will kill you tomorrow",
      ...fee(),
    });
    expect(r.status).toBe(400);
    expect(String((r.json as Record<string, unknown>).error)).toContain("threats of violence");
    // Nothing reached HCS.
    const events = await queryChatMessages(deps, "lobby");
    expect(events).toEqual([]);
  });

  it("blocks a forum post containing an SSN", async () => {
    const deps = makeDeps();
    const r = await createPost(deps, {
      author: "alice",
      auth: testCred("alice"),
      body: "leaked ssn 123-45-6789, enjoy",
      ...fee(),
    });
    expect(r.status).toBe(400);
    expect(String((r.json as Record<string, unknown>).error)).toContain("SSN");
  });

  it("blocks a listing with a payment card number in the description", async () => {
    const deps = makeDeps();
    const r = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      title: "Totally legit sale",
      description: "pay with card 4242 4242 4242 4242",
      priceUsdCents: 100,
      ...SELLER_TERMS,
      goodsType: "digital",
      ...fee(),
    });
    expect(r.status).toBe(400);
    expect(String((r.json as Record<string, unknown>).error)).toContain("payment card");
  });

  it("blocks a chatroom with terrorist content in the title", async () => {
    const deps = makeDeps();
    const r = await createChatRoom(deps, {
      author: "alice",
      auth: testCred("alice"),
      id: "bad-room",
      title: "join isis fan club",
      description: "a room",
      ...fee(),
    });
    expect(r.status).toBe(400);
    expect(String((r.json as Record<string, unknown>).error)).toContain("terrorist");
  });

  it("lets clean content through all four write paths", async () => {
    const deps = makeDeps();
    const c1 = await postChat(deps, "lobby", { author: "alice", auth: testCred("alice"), body: "hello all", ...fee() });
    const c2 = await createPost(deps, { author: "bob", auth: testCred("bob"), body: "a thoughtful post", ...fee() });
    const c3 = await createListing(deps, {
      seller: "0x000000000000000000000000000000000000a11c",
      sellerUsername: "alice",
      auth: testCred("alice"),
      id: "clean-listing-1",
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      ...SELLER_TERMS,
      goodsType: "physical",
      ...fee(),
    });
    const c4 = await createChatRoom(deps, {
      author: "bob",
      auth: testCred("bob"),
      id: "clean-room",
      title: "Book club",
      description: "We read books",
      ...fee(),
    });
    expect([c1.status, c2.status, c3.status, c4.status]).toEqual([201, 201, 201, 201]);
  });
});

describe("safety reports", () => {
  async function seedPost(deps: TownhallDeps) {
    return writePost(deps, "alice", "a post");
  }

  it("requires a session", async () => {
    const r = await submitReport(makeDeps(), {
      targetKind: "post",
      targetSeq: 1,
      reason: "this is a sufficiently long reason",
    });
    expect(r.status).toBe(401);
  });

  it("validates targetKind and reason length", async () => {
    const deps = makeDeps();
    const bad1 = await submitReport(deps, { auth: testCred("bob"), targetKind: "nope", targetSeq: 1, reason: "long enough reason here" });
    expect(bad1.status).toBe(400);
    const bad2 = await submitReport(deps, { auth: testCred("bob"), targetKind: "post", targetSeq: 1, reason: "short" });
    expect(bad2.status).toBe(400);
  });

  it("404s when the target does not exist", async () => {
    const r = await submitReport(makeDeps(), {
      auth: testCred("bob"),
      targetKind: "post",
      targetSeq: 999,
      reason: "this post does not exist but the reason is long",
    });
    expect(r.status).toBe(404);
  });

  it("files a report on a post and a chat message", async () => {
    const deps = makeDeps();
    const seq = await seedPost(deps);
    const chatSeq = await writeChatMsg(deps, "alice", "lobby", "hi");
    // The reporter signs the report message via their wallet (user-signed HCS).
    await writeReport(deps, "bob", "post", { targetSeq: seq }, "this post contains harassment targeting another user");
    await writeReport(deps, "alice", "chat", { targetSeq: chatSeq }, "spam links in the lobby, please review this message");
    const reports = await queryReports(deps, { auth: testCred("brandon"), username: "brandon" });
    expect(reports.status).toBe(200);
    const list = (reports.json as { reports: { targetKind: string }[] }).reports;
    expect(list.map((r) => r.targetKind).sort()).toEqual(["chat", "post"]);
  });

  it("files a report on a listing by targetId", async () => {
    const deps = makeDeps();
    const id = "report-listing-1";
    await writeListing(deps, "alice", id, { title: "Gadget", description: "A gadget" });
    await writeReport(deps, "bob", "listing", { targetId: id }, "this listing looks like a scam, seller never delivers");
    const missing = await submitReport(deps, {
      auth: testCred("bob"),
      targetKind: "listing",
      targetId: "nope-123",
      reason: "this listing does not exist but reason is long enough",
      ...fee(),
    });
    expect(missing.status).toBe(404);
  });

  it("report reasons ARE run through the content filter (no quoting blocked text to HCS)", async () => {
    const deps = makeDeps();
    const seq = await seedPost(deps);
    // Verbatim blocked text may not be quoted into an immutable HCS record —
    // reporters paraphrase instead; the targetSeq points mods at the original.
    const blocked = await submitReport(deps, {
      auth: testCred("bob"),
      targetKind: "post",
      targetSeq: seq,
      reason: "the post says 'i will kill you' which is a violent threat",
    });
    expect(blocked.status).toBe(400);
    const ok = await submitReport(deps, {
      auth: testCred("bob"),
      targetKind: "post",
      targetSeq: seq,
      reason: "the post contains a violent threat against another user, please review",
      ...fee(),
    });
    expect(ok.status).toBe(201);
  });

  it("queryReports is mod-only and lists reports newest-first", async () => {
    const deps = makeDeps();
    const seq = await seedPost(deps);
    const r1 = await submitReport(deps, {
      auth: testCred("bob"),
      targetKind: "post",
      targetSeq: seq,
      reason: "first report filed against this post for review",
      ...fee(),
    });
    expect(r1.status).toBe(201);
    seedHcs(deps, T.forum, {
      v: 1,
      kind: "report",
      ts: new Date().toISOString(),
      author: "0x00000000000000000000000000000000000000b0",
      targetKind: "post",
      targetSeq: seq,
      targetId: null,
      reason: "first report filed against this post for review",
      reporter: "0x00000000000000000000000000000000000000b0",
    });
    await writeReport(deps, "alice", "post", { targetSeq: seq }, "second report filed against this post for review");

    // Non-mod is rejected.
    const denied = await queryReports(deps, { auth: testCred("bob"), username: "bob" });
    expect(denied.status).toBe(403);
    // Claiming a mod's (or the owner's public) username with an unrelated
    // wallet is rejected — the name is ownership-checked, never trusted.
    for (const claimed of ["brandon", "user-10424063"]) {
      const impersonated = await queryReports(deps, { auth: testCred("bob"), username: claimed });
      expect(impersonated.status).toBe(403);
    }
    // TOWNHALL_MODS=brandon in the test env.
    const q = await queryReports(deps, { auth: testCred("brandon"), username: "brandon" });
    expect(q.status).toBe(200);
    const reports = (q.json as { reports: { targetKind: string; targetSeq: number; reporter: string; reason: string }[] }).reports;
    expect(reports.length).toBe(2);
    const reporters = reports.map((r) => r.reporter).sort();
    expect(reporters).toEqual(["0x00000000000000000000000000000000000000b0", "alice"].sort()); // bob's wallet: no username claimed
    for (const r of reports) {
      expect(r).toMatchObject({ targetKind: "post", targetSeq: seq });
      expect(r.reason.length).toBeGreaterThanOrEqual(10);
    }
  });
});

describe("market search (public agent API)", () => {
  let deps: TownhallDeps;
  beforeEach(async () => {
    deps = makeDeps();
    await writeListing(deps, "alice", "pixel-art-1", {
      seller: OWNERS.alice,
      title: "Pixel art commission",
      description: "Custom pixel art avatar",
      priceUsdCents: 2000,
      goodsType: "digital",
    });
    await writeListing(deps, "bob", "vintage-synth-1", {
      seller: OWNERS.bob,
      title: "Vintage synth",
      description: "Analog synthesizer, great condition",
      priceUsdCents: 45000,
      goodsType: "physical",
    });
  });

  it("returns active listings with deep-link urls, no auth needed", async () => {
    const r = await searchListings(deps, {}, "https://voicescape.vercel.app");
    expect(r.status).toBe(200);
    const { listings, count } = r.json as { listings: { url: string; status: string }[]; count: number };
    expect(count).toBe(2);
    for (const l of listings) {
      expect(l.status).toBe("active");
      expect(l.url).toMatch(/^https:\/\/voicescape\.vercel\.app\/marketplace\//);
    }
  });

  it("filters by text query, category, and price range", async () => {
    const q = await searchListings(deps, { q: "synth" }, "https://x.test");
    expect((q.json as { count: number }).count).toBe(1);

    const cat = await searchListings(deps, { category: "digital" }, "https://x.test");
    const catJson = cat.json as { listings: { title: string }[] };
    expect(catJson.listings.length).toBe(1);
    expect(catJson.listings[0].title).toBe("Pixel art commission");

    const cheap = await searchListings(deps, { maxPriceCents: 5000 }, "https://x.test");
    expect((cheap.json as { count: number }).count).toBe(1);

    const pricey = await searchListings(deps, { minPriceCents: 10000 }, "https://x.test");
    expect((pricey.json as { count: number }).count).toBe(1);
  });

  it("sorts by price and excludes sold listings", async () => {
    const id = "cheap-sticker-1";
    await writeListing(deps, "alice", id, {
      seller: OWNERS.alice,
      title: "Cheap sticker",
      description: "A sticker",
      priceUsdCents: 100,
      goodsType: "digital",
    });
    const st = await setListingStatus(deps, id, {
      sellerUsername: "alice",
      auth: testCred("alice"),
      status: "sold",
      ...fee(),
    });
    expect(st.status).toBe(200);
    seedHcs(deps, T.market, {
      v: 1,
      kind: "listing",
      ts: new Date().toISOString(),
      author: "alice",
      id,
      seller: OWNERS.alice,
      sellerUsername: "alice",
      title: "Cheap sticker",
      description: "A sticker",
      priceUsdCents: 100,
      goodsType: "digital",
      ipfsHash: null,
      status: "sold",
    });

    const asc = await searchListings(deps, { sort: "price-asc" }, "https://x.test");
    const listings = (asc.json as { listings: { priceUsdCents: number }[] }).listings;
    expect(listings.length).toBe(2); // sold one excluded
    expect(listings[0].priceUsdCents).toBeLessThanOrEqual(listings[1].priceUsdCents);

    const desc = await searchListings(deps, { sort: "price-desc" }, "https://x.test");
    const dlist = (desc.json as { listings: { priceUsdCents: number }[] }).listings;
    expect(dlist[0].priceUsdCents).toBeGreaterThanOrEqual(dlist[1].priceUsdCents);
  });

  it("caps limit at 100", async () => {
    const r = await searchListings(deps, { limit: 500 }, "https://x.test");
    expect(r.status).toBe(200);
  });

  it("filters test debris from search results (same as browse)", async () => {
    await writeListing(deps, "alice", "test-debris-1", {
      seller: OWNERS.alice,
      title: "Test",
      description: "Voicescape block test",
      priceUsdCents: 10,
      goodsType: "digital",
    });
    const r = await searchListings(deps, {}, "https://x.test");
    expect(r.status).toBe(200);
    const { listings, count } = r.json as { listings: { title: string }[]; count: number };
    expect(count).toBe(2);
    expect(listings.map((l) => l.title)).not.toContain("Test");
  });
});

describe("profile links (cross-platform identity)", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it("sets and reads links for the page owner", async () => {
    await writeProfileLinks(deps, "alice", { twitter: "@alice", website: "https://alice.example" });

    const get = await getProfileLinks(deps, "alice");
    expect(get.status).toBe(200);
    const view = get.json as { username: string; links: Record<string, string> };
    expect(view.username).toBe("alice");
    expect(view.links).toEqual({ twitter: "@alice", website: "https://alice.example" });
  });

  it("latest write wins", async () => {
    await writeProfileLinks(deps, "alice", { twitter: "@old" });
    await writeProfileLinks(deps, "alice", { twitter: "@new" });
    const get = await getProfileLinks(deps, "ALICE");
    expect((get.json as { links: Record<string, string> }).links).toEqual({ twitter: "@new" });
  });

  it("rejects non-owners, bad keys, and oversized values", async () => {
    const notOwner = await setProfileLinks(deps, {
      username: "alice",
      auth: testCred("bob"),
      links: { twitter: "@bob" },
    });
    expect(notOwner.status).toBe(403);

    const badKey = await setProfileLinks(deps, {
      username: "alice",
      auth: testCred("alice"),
      links: { "evil key!": "x" },
    });
    expect(badKey.status).toBe(400);

    const tooLong = await setProfileLinks(deps, {
      username: "alice",
      auth: testCred("alice"),
      links: { website: "https://" + "x".repeat(300) },
    });
    expect(tooLong.status).toBe(400);

    const notObject = await setProfileLinks(deps, {
      username: "alice",
      auth: testCred("alice"),
      links: ["nope"],
    });
    expect(notObject.status).toBe(400);
  });

  it("returns empty links for unknown users", async () => {
    const get = await getProfileLinks(deps, "nobody");
    expect(get.status).toBe(200);
    expect((get.json as { links: Record<string, string> }).links).toEqual({});
  });

  it("requires a session", async () => {
    const r = await setProfileLinks(deps, { username: "alice", links: { twitter: "@x" } });
    expect(r.status).toBe(401);
  });
});

describe("referrals (growth loop)", () => {
  let deps: TownhallDeps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it("records a referral and reads stats", async () => {
    await writeReferral(deps, "alice", "brandon");

    const stats = await getReferralStats(deps, "brandon");
    expect(stats.status).toBe(200);
    const view = stats.json as { username: string; totalReferrals: number; referredUsernames: string[] };
    expect(view.username).toBe("brandon");
    expect(view.totalReferrals).toBe(1);
    expect(view.referredUsernames).toEqual(["alice"]);
  });

  it("rejects self-referrals", async () => {
    const r = await recordReferral(deps, {
      referredUsername: "alice",
      referrer: "alice",
      auth: testCred("alice"),
    });
    expect(r.status).toBe(400);
  });

  it("rejects duplicate referrals (first wins)", async () => {
    await writeReferral(deps, "alice", "brandon");
    const dup = await recordReferral(deps, {
      referredUsername: "alice",
      referrer: "bob",
      auth: testCred("alice"),
      ...fee(),
    });
    expect(dup.status).toBe(400);
  });

  it("rejects unregistered referrers", async () => {
    const r = await recordReferral(deps, {
      referredUsername: "alice",
      referrer: "ghost",
      auth: testCred("alice"),
    });
    expect(r.status).toBe(403);
  });

  it("rejects non-owners and requires a session", async () => {
    const notOwner = await recordReferral(deps, {
      referredUsername: "alice",
      referrer: "brandon",
      auth: testCred("bob"),
    });
    expect(notOwner.status).toBe(403);

    const noSession = await recordReferral(deps, {
      referredUsername: "alice",
      referrer: "brandon",
    });
    expect(noSession.status).toBe(401);
  });

  it("returns empty stats for users with no referrals", async () => {
    const stats = await getReferralStats(deps, "carol");
    expect(stats.status).toBe(200);
    const view = stats.json as { totalReferrals: number; referredUsernames: string[] };
    expect(view.totalReferrals).toBe(0);
    expect(view.referredUsernames).toEqual([]);
  });

  it("collectReferralCounts dedupes by referred user (first wins)", async () => {
    await writeReferral(deps, "alice", "brandon");
    await writeReferral(deps, "bob", "brandon");
    const messages = await deps.hcs.queryAll("0.0.7001");
    const counts = collectReferralCounts(messages);
    expect(counts.get("brandon")).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* Production audit: enforcement + safety on every write path          */
/*                                                                     */
/* Regression tests for the audit fixes: every write path must run    */
/* the graduated-enforcement check and the pre-publish safety filter   */
/* BEFORE any fee is charged or any HCS write happens.                */
/* ------------------------------------------------------------------ */

describe("audit: enforcement + safety gates on all write paths", () => {
  const FORUM = "0.0.7001";
  const THREAT = "I will kill everyone in this chat";

  /** Permanently ban a wallet by writing a ban record to the forum topic. */
  async function banWallet(deps: TownhallDeps, wallet: string) {
    // A genuine mod ban: seedHcs attests it for brandon (a mod), so
    // the enforcement read path counts it (audit H4). A raw .seed()
    // here would be an unattested forgery, which the read path now
    // correctly ignores.
    seedHcs(deps, FORUM, {
      v: 1,
      kind: "ban",
      ts: new Date().toISOString(),
      author: "brandon",
      wallet: wallet.toLowerCase(),
      username: null,
      reason: "audit fixture ban",
      bannedBy: "brandon",
      expiresAt: null,
    });
  }

  const ALICE_WALLET = "0x000000000000000000000000000000000000a11c";
  const BOB_WALLET = "0x00000000000000000000000000000000000000b0";

  it("createProposal: banned wallet is blocked BEFORE the dust fee", async () => {
    const deps = makeDeps();
    await banWallet(deps, ALICE_WALLET);
    const r = await createProposal(deps, {
      author: "alice",
      auth: testCred("alice"),
      title: "A proposal",
      body: "Some body text",
      closesAt: "2027-01-01T00:00:00Z",
      ...fee(),
    });
    expect(r.status).toBe(403);
  });

  it("createProposal: unsafe title/body is blocked BEFORE the dust fee", async () => {
    const deps = makeDeps();
    const r = await createProposal(deps, {
      author: "alice",
      auth: testCred("alice"),
      title: THREAT,
      body: "Some body text",
      closesAt: "2027-01-01T00:00:00Z",
      ...fee(),
    });
    expect(r.status).toBe(400);
    const r2 = await createProposal(deps, {
      author: "alice",
      auth: testCred("alice"),
      title: "Fine title",
      body: THREAT,
      closesAt: "2027-01-01T00:00:00Z",
      ...fee(),
    });
    expect(r2.status).toBe(400);
  });

  it("castRepVote: banned wallet cannot cast reputation votes", async () => {
    const deps = makeDeps({ purchases: [["alice", "bob"]] });
    await banWallet(deps, ALICE_WALLET);
    const r = await castRepVote(deps, {
      target: "bob",
      voter: "alice",
      auth: testCred("alice"),
      value: 1,
    });
    expect(r.status).toBe(403);
  });

  it("voteProposal: banned wallet cannot vote on proposals", async () => {
    const deps = makeDeps();
    const created = await createProposal(deps, {
      author: "brandon",
      auth: testCred("brandon"),
      id: "audit-prop-1",
      title: "Should we?",
      body: "A question",
      closesAt: "2027-01-01T00:00:00Z",
      ...fee(),
    });
    expect(created.status).toBe(201);
    const id = (created.json as { id: string }).id;
    await banWallet(deps, ALICE_WALLET);
    const r = await voteProposal(deps, id, {
      voter: "alice",
      auth: testCred("alice"),
      choice: "yes",
    });
    expect(r.status).toBe(403);
  });

  it("createEvent: unsafe title/description is blocked", async () => {
    const deps = makeDeps();
    const r = await createEvent(deps, {
      author: "brandon",
      auth: testCred("brandon"),
      title: THREAT,
      description: "A meetup",
      startsAt: "2027-01-01T18:00:00Z",
    });
    expect(r.status).toBe(400);
    const r2 = await createEvent(deps, {
      author: "brandon",
      auth: testCred("brandon"),
      title: "Town hall",
      description: THREAT,
      startsAt: "2027-01-01T18:00:00Z",
    });
    expect(r2.status).toBe(400);
  });

  it("submitReport: unsafe reason text is blocked", async () => {
    const deps = makeDeps();
    const p = await createPost(deps, {
      author: "alice",
      auth: testCred("alice"),
      body: "a post",
      ...fee(),
    });
    expect(p.status).toBe(201);
    const seq = (p.json as { seq: number }).seq;
    const r = await submitReport(deps, {
      auth: testCred("bob"),
      targetKind: "post",
      targetSeq: seq,
      reason: `reporting this because ${THREAT.toLowerCase()} — please review`,
    });
    expect(r.status).toBe(400);
  });

  it("submitAppeal: banned wallets CAN appeal, but unsafe appeal text is blocked", async () => {
    const deps = makeDeps();
    await banWallet(deps, BOB_WALLET);
    // A banned wallet must be able to appeal — no restriction check here.
    const ok = await submitAppeal(deps, {
      auth: testCred("bob"),
      reason: "I believe this ban was a mistake and I would like a second review of my case",
      ...fee(),
    });
    expect(ok.status).toBe(201);

    // A second banned wallet with abusive appeal text is blocked by the filter.
    await banWallet(deps, ALICE_WALLET);
    const blocked = await submitAppeal(deps, {
      auth: testCred("alice"),
      reason: `appealing because ${THREAT.toLowerCase()} if you do not lift this`,
    });
    expect(blocked.status).toBe(400);
  });
});

describe("stream queries (windowed, for SSE)", () => {
  it("queryPostViews returns only posts after the cursor, filtered by board", async () => {
    const deps = makeDeps();
    await writePost(deps, "alice", "one", { board: "general" });
    await writePost(deps, "alice", "two", { board: "general" });
    await writePost(deps, "alice", "three", { board: "help" });

    const all = await queryPostViews(deps, null, 0);
    expect(all.map((p) => p.body)).toEqual(["one", "two", "three"]);
    expect(all[0]).toMatchObject({ board: "general", author: "alice", seq: 1 });

    const general = await queryPostViews(deps, "general", 0);
    expect(general.map((p) => p.body)).toEqual(["one", "two"]);

    const afterOne = await queryPostViews(deps, null, 1);
    expect(afterOne.map((p) => p.seq)).toEqual([2, 3]);
  });

  it("queryPostViews excludes wall-scoped comments from a board stream", async () => {
    const deps = makeDeps();
    await writePost(deps, "alice", "board post", { board: "general" });
    // Wall comment submitted exactly like CommentWall does.
    await writePost(deps, "bob", "wall comment", { board: "general", wall: "alice" });

    const general = await queryPostViews(deps, "general", 0);
    expect(general.map((p) => p.body)).toEqual(["board post"]);
  });

  it("queryProposalEvents emits proposal and vote events with the proposal id", async () => {
    const deps = makeDeps();
    const id = "stream-prop-1";
    await writeProposal(deps, "alice", id, "Fund the fountain", "Build it.");
    await writeProposalVote(deps, "bob", id, "yes");

    const events = await queryProposalEvents(deps, 0);
    expect(events).toEqual([
      { seq: 1, kind: "proposal", id },
      { seq: 2, kind: "proposal-vote", id },
    ]);
    expect(await queryProposalEvents(deps, 1)).toEqual([{ seq: 2, kind: "proposal-vote", id }]);
    expect(await queryProposalEvents(deps, 99)).toEqual([]);
  });

  it("queryListingViews returns listing views with seq for cursor tracking", async () => {
    const deps = makeDeps();
    await writeListing(deps, "alice", "stream-listing-1", {
      title: "Sticker pack",
      description: "Cool stickers",
      priceUsdCents: 500,
      goodsType: "physical",
    });

    const views = await queryListingViews(deps, 0);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ seq: 1, title: "Sticker pack", sellerUsername: "alice", status: "active" });
    expect(await queryListingViews(deps, 1)).toEqual([]);
  });
});

describe("replay protection (hcsTxId single-use)", () => {
  beforeEach(async () => {
    await clearConsumedHcsTxIds();
  });

  it("rejects a reused hcsTxId", async () => {
    const deps = makeDeps();
    const { hcsTxId } = fee();
    const r1 = await createPost(deps, {
      author: "alice", auth: testCred("alice"), body: "hello", hcsTxId,
    });
    expect(r1.status).toBe(201);
    // Same txId presented again — rejected as a replay.
    const r2 = await createPost(deps, {
      author: "alice", auth: testCred("alice"), body: "hello again", hcsTxId,
    });
    expect(r2.status).toBe(400);
    expect((r2.json as { error: string }).error).toMatch(/already used/);
  });

  it("releases the reservation when verification fails, so the real tx stays retryable", async () => {
    const deps = makeDeps();
    const hcsTxId = "0.0.123@1694000000.000000099";
    // Pre-register a tx whose on-chain message does NOT match the request.
    (deps.hcs as MemoryHcsClient).__verifyTx(hcsTxId, T.forum, "0.0.41244", {
      v: 1, kind: "post", author: "mallory", body: "hijacked",
    });
    const r1 = await createPost(deps, {
      author: "alice", auth: testCred("alice"), body: "hello", hcsTxId,
    });
    expect(r1.status).toBe(400);
    expect((r1.json as { error: string }).error).toMatch(/mismatch/);
    // Fix the on-chain message (e.g. user resubmits correctly) and retry
    // with the SAME txId — the failed attempt must have released it.
    (deps.hcs as MemoryHcsClient).__verifyTx(hcsTxId, T.forum, "0.0.41244", {
      v: 1, kind: "post", author: "alice", board: "general", body: "hello", wall: null, replyTo: null,
    });
    const r2 = await createPost(deps, {
      author: "alice", auth: testCred("alice"), body: "hello", hcsTxId,
    });
    expect(r2.status).toBe(201);
  });

  it("concurrent use of the same hcsTxId: only one wins", async () => {
    const deps = makeDeps();
    const { hcsTxId } = fee();
    const mk = () => createPost(deps, {
      author: "alice", auth: testCred("alice"), body: "race", hcsTxId,
    });
    const [a, b] = await Promise.all([mk(), mk()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 400]);
  });
});

describe("content binding (expectedContent)", () => {
  beforeEach(async () => {
    await clearConsumedHcsTxIds();
  });

  it("rejects a proposal whose on-chain title was swapped", async () => {
    const deps = makeDeps();
    const { hcsTxId } = fee();
    (deps.hcs as MemoryHcsClient).__verifyTx(hcsTxId, T.governance, "0.0.41244", {
      v: 1, kind: "proposal", author: "alice", id: "bind-proposal-1",
      title: "ATTACKER TITLE", body: "B", closesAt: "2026-12-01T00:00:00Z",
    });
    const r = await createProposal(deps, {
      author: "alice", auth: testCred("alice"), id: "bind-proposal-1",
      title: "Legit Title", body: "B", closesAt: "2026-12-01T00:00:00Z", hcsTxId,
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/mismatch/);
  });

  it("rejects a listing whose on-chain price was swapped", async () => {
    const deps = makeDeps();
    const { hcsTxId } = fee();
    const seller = "0x000000000000000000000000000000000000a11c";
    (deps.hcs as MemoryHcsClient).__verifyTx(hcsTxId, T.market, "0.0.41244", {
      v: 1, kind: "listing", author: "alice", id: "bind-listing-1",
      seller, sellerUsername: "alice", title: "T", description: "D",
      priceUsdCents: 1, goodsType: "digital", ipfsHash: null, status: "active",
    });
    const r = await createListing(deps, {
      seller, sellerUsername: "alice", auth: testCred("alice"), id: "bind-listing-1",
      title: "T", description: "D", priceUsdCents: 100, goodsType: "digital", hcsTxId, ...SELLER_TERMS,
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/mismatch/);
  });

  it("rejects a vote whose on-chain choice was swapped", async () => {
    const deps = makeDeps();
    const { hcsTxId } = fee();
    (deps.hcs as MemoryHcsClient).__verifyTx(hcsTxId, T.governance, "0.0.176", {
      v: 1, kind: "proposal-vote", author: "bob", proposal: "bind-prop-vote-1", voter: "bob", choice: "no",
    });
    const r = await voteProposal(deps, "bind-prop-vote-1", {
      voter: "bob", auth: testCred("bob"), choice: "yes", hcsTxId,
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: string }).error).toMatch(/mismatch/);
  });
});

describe("towhhall id validation", () => {
  it("rejects malformed proposal, event, and listing ids", async () => {
    const deps = makeDeps();
    const badIds = ["abc", "BAD_ID!", "a".repeat(65), "has space"];
    for (const id of badIds) {
      const rp = await createProposal(deps, {
        author: "alice", auth: testCred("alice"), id,
        title: "T", body: "B", closesAt: "2026-12-01T00:00:00Z", ...fee(),
      });
      expect(rp.status).toBe(400);
      const re = await createEvent(deps, {
        author: "brandon", auth: testCred("brandon"), id,
        title: "T", description: "D", startsAt: "2026-12-01T18:00:00Z", ...fee(),
      });
      expect(re.status).toBe(400);
      const rl = await createListing(deps, {
        seller: "0x000000000000000000000000000000000000a11c",
        sellerUsername: "alice", auth: testCred("alice"), id,
        title: "T", description: "D", priceUsdCents: 100, goodsType: "digital", ...fee(),
      });
      expect(rl.status).toBe(400);
    }
  });

  it("rejects a malformed listing id on status change", async () => {
    const deps = makeDeps();
    const r = await setListingStatus(deps, "nope!", {
      sellerUsername: "alice", auth: testCred("alice"), status: "sold", ...fee(),
    });
    expect(r.status).toBe(400);
  });
});

describe("free off-chain posts (dual-path, Dec 9 2026)", () => {
  let deps: TownhallDeps;
  beforeEach(async () => {
    deps = makeDeps();
    // The off-chain KV store is the shared in-memory singleton: clear it
    // (and the quota buckets) so each test starts clean.
    await getKvStore().clearPrefix("townhall:offchain:");
    await globalQuotaStore().clearAll();
  });

  it("a code session posts free: 201, offchain, negative seq, visible in getPosts", async () => {
    const r = await createPost(deps, {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "hello from a free account",
    });
    expect(r.status).toBe(201);
    const j = r.json as { verified: boolean; offchain: boolean; seq: number };
    expect(j.verified).toBe(false);
    expect(j.offchain).toBe(true);
    expect(j.seq).toBeLessThan(0);
    // Nothing landed on HCS: the forum topic is still empty.
    expect(await deps.hcs.queryAll(T.forum)).toHaveLength(0);
    const page = ((await getPosts(deps, { board: "general" })).json as {
      posts: { seq: number; author: string; body: string; authorKind: string; authorVerified: boolean }[];
    }).posts;
    expect(page).toHaveLength(1);
    expect(page[0]).toMatchObject({
      seq: j.seq,
      author: "alice",
      body: "hello from a free account",
      authorKind: "offchain",
      authorVerified: false,
    });
  });

  it("a passkey session posts free, and a free reply targets a free post", async () => {
    const parent = await createPost(deps, {
      author: "bob",
      auth: testPasskeyCred("bob"),
      body: "free parent",
    });
    expect(parent.status).toBe(201);
    const parentSeq = (parent.json as { seq: number }).seq;
    const child = await createPost(deps, {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "free reply",
      replyTo: parentSeq,
    });
    expect(child.status).toBe(201);
    const page = ((await getPosts(deps, { board: "general" })).json as {
      posts: { seq: number; replyTo: number | null }[];
    }).posts;
    expect(page.map((p) => p.seq).sort((a, b) => a - b)).toEqual(
      [parentSeq, (child.json as { seq: number }).seq].sort((a, b) => a - b),
    );
    const childView = page.find((p) => p.seq === (child.json as { seq: number }).seq);
    expect(childView?.replyTo).toBe(parentSeq);
  });

  it("a code session cannot post as another handle", async () => {
    const r = await createPost(deps, {
      author: "bob",
      auth: testCodeCred("alice"),
      body: "impersonation attempt",
    });
    expect(r.status).toBe(403);
  });

  it("free posts never feed the wallet-only actions: votes and proposals stay 403", async () => {
    const vote = await castRepVote(deps, {
      target: "bob",
      voter: "alice",
      value: 1,
      auth: testCodeCred("alice"),
      hcsTxId: "0.0.123@1694000000.000000001",
    });
    expect(vote.status).toBe(403);
    expect((vote.json as { error: string }).error).toMatch(/wallet sign-in/);
    const proposal = await createProposal(deps, {
      author: "alice",
      auth: testPasskeyCred("alice"),
      id: "free-prop-1",
      title: "T",
      body: "B",
      closesAt: "2026-12-01T00:00:00Z",
      hcsTxId: "0.0.123@1694000000.000000002",
    });
    expect(proposal.status).toBe(403);
  });

  it("a code session chats free in the lobby, but not in the builders room", async () => {
    const r = await postChat(deps, "lobby", {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "hi lobby",
    });
    expect(r.status).toBe(201);
    expect((r.json as { offchain: boolean }).offchain).toBe(true);
    const events = await queryChatMessages(deps, "lobby", 0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ author: "alice", body: "hi lobby", authorKind: "offchain", authorVerified: false });
    const builders = await postChat(deps, "builders", {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "let me in",
    });
    expect(builders.status).toBe(403);
  });

  it("queryPostViews includes free posts on the initial poll only, unless watermarked", async () => {
    const r = await createPost(deps, {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "stream me",
    });
    expect(r.status).toBe(201);
    const ts = (r.json as { ts: string }).ts;
    const initial = await queryPostViews(deps, "general", 0);
    expect(initial).toHaveLength(1);
    expect(initial[0].authorKind).toBe("offchain");
    // Later poll, no watermark: free posts are NOT re-sent.
    expect(await queryPostViews(deps, "general", 5)).toHaveLength(0);
    // Watermarked poll: newer-than-watermark only.
    expect(await queryPostViews(deps, "general", 5, "")).toHaveLength(1);
    expect(await queryPostViews(deps, "general", 5, ts)).toHaveLength(0);
  });

  it("a moderator hides a free post; it disappears from reads", async () => {
    const r = await createPost(deps, {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "hide me",
    });
    expect(r.status).toBe(201);
    const seq = (r.json as { seq: number }).seq;
    const hide = await submitOffchainHide(deps, {
      author: "brandon",
      auth: testCred("brandon"),
      targetSeq: seq,
    });
    expect(hide.status).toBe(201);
    expect((hide.json as { hidden: boolean }).hidden).toBe(true);
    const page = ((await getPosts(deps, { board: "general" })).json as { posts: unknown[] }).posts;
    expect(page).toHaveLength(0);
  });

  it("a non-moderator cannot hide a free post", async () => {
    const r = await createPost(deps, {
      author: "alice",
      auth: testCodeCred("alice"),
      body: "try to hide me",
    });
    expect(r.status).toBe(201);
    const seq = (r.json as { seq: number }).seq;
    const hide = await submitOffchainHide(deps, {
      author: "bob",
      auth: testCred("bob"),
      targetSeq: seq,
    });
    expect(hide.status).toBe(403);
  });

  it("free posts obey the daily quota (20/day default, env-tunable)", async () => {
    process.env.TOWNHALL_OFFCHAIN_WRITE_DAILY_QUOTA = "2";
    try {
      const mk = (n: number) =>
        createPost(deps, { author: "dave", auth: testCodeCred("dave"), body: `post ${n}` });
      expect((await mk(1)).status).toBe(201);
      expect((await mk(2)).status).toBe(201);
      const third = await mk(3);
      expect(third.status).toBe(429);
      expect((third.json as { error: string }).error).toMatch(/daily free-post limit/);
    } finally {
      delete process.env.TOWNHALL_OFFCHAIN_WRITE_DAILY_QUOTA;
    }
  });
});
