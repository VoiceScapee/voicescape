/**
 * Tests for the MCP social tools (lib/server/mcp-tools-social.ts).
 *
 * All network is mocked — no mirror node, no HCS, no real KV. The agent
 * identity check, topic ids, guards, and tx verification are injected
 * via vi.mock; the store is an in-memory fake (workshop pattern).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { siteUrl } from "../seo";
import type { KvStore } from "./store";
import { lookupBlockpage, getRequestContext } from "./mcp-tools";
import { requireNotRestricted } from "./townhall/bans";
import { checkContent } from "./townhall/content-filter";
import {
  createPost,
  postChat,
  verifyUserHcsTx,
  queryChatRooms,
  defaultDeps,
} from "./townhall/handlers";
import { hasBuilderBadge } from "./badges";
import { getTopicId } from "./townhall/topics";
import { isGlobalMod } from "./townhall/mod";
import { countProposalVotes } from "./townhall/votes";
import {
  postForumTool,
  postChatTool,
  createPollTool,
  votePollTool,
  createEventTool,
  postFeedTool,
  replyFeedPostTool,
  repostFeedPostTool,
  bookmarkPostTool,
  readFeedTool,
  type SocialDeps,
} from "./mcp-tools-social";

vi.mock("./mcp-tools", () => ({
  lookupBlockpage: vi.fn(),
  getRequestContext: vi.fn(() => ({
    origin: "https://voicescape.app",
    clientIp: "127.0.0.1",
    requestId: null,
    authToken: null,
  })),
}));
vi.mock("./townhall/handlers", () => ({
  createPost: vi.fn(),
  postChat: vi.fn(),
  defaultDeps: vi.fn(),
  verifyUserHcsTx: vi.fn(),
  queryChatRooms: vi.fn(),
  TOWNHALL_ID_RE: /^[a-z0-9-]{8,64}$/,
}));
vi.mock("./townhall/bans", () => ({ requireNotRestricted: vi.fn() }));
vi.mock("./townhall/content-filter", () => ({ checkContent: vi.fn() }));
vi.mock("./badges", () => ({
  BUILDERS_ROOM_ID: "builders",
  BUILDER_UNLOCK_MESSAGE: "publish a blockpage and receive your first tip to unlock builders chat",
  hasBuilderBadge: vi.fn(),
}));
vi.mock("./townhall/topics", () => ({ getTopicId: vi.fn() }));
vi.mock("./townhall/mod", () => ({ isGlobalMod: vi.fn() }));
vi.mock("./townhall/votes", () => ({ countProposalVotes: vi.fn() }));

class FakeStore implements KvStore {
  private data = new Map<string, { value: string; expiresAt: number }>();
  async incr(key: string, ttlMs: number): Promise<number> {
    const e = this.data.get(key);
    const cur = e && e.expiresAt > Date.now() ? Number(e.value) : 0;
    const next = cur + 1;
    this.data.set(key, { value: String(next), expiresAt: Date.now() + ttlMs });
    return next;
  }
  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    const e = this.data.get(key);
    if (e && e.expiresAt > Date.now()) return false;
    this.data.set(key, { value, expiresAt: Date.now() + ttlMs });
    return true;
  }
  async set(key: string, value: string, ttlMs: number): Promise<void> {
    this.data.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
  async get(key: string): Promise<string | null> {
    const e = this.data.get(key);
    return e && e.expiresAt > Date.now() ? e.value : null;
  }
  async del(key: string): Promise<void> {
    this.data.delete(key);
  }
  async clearPrefix(prefix: string): Promise<void> {
    for (const key of [...this.data.keys()]) {
      if (key.startsWith(prefix)) this.data.delete(key);
    }
  }
}

const AGENT_PAGE = {
  found: true,
  username: "forge",
  owner_evm: "0x1111111111111111111111111111111111111111",
  owner_account: "0.0.123456",
  owner_type: "agent" as const,
};

function deps(store?: KvStore): SocialDeps {
  return {
    store: store ?? new FakeStore(),
    townhall: { hcs: { queryAll: async () => [] } } as never,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(lookupBlockpage).mockResolvedValue(AGENT_PAGE);
  // clearAllMocks keeps implementations: re-assert the default request
  // context every test, or a header token set by one test leaks into
  // the next (the header channel prefers over the argument).
  vi.mocked(getRequestContext).mockReturnValue({
    origin: "https://voicescape.app",
    clientIp: "127.0.0.1",
    requestId: null,
    authToken: null,
  });
  vi.mocked(requireNotRestricted).mockResolvedValue(null);
  vi.mocked(checkContent).mockReturnValue({ allowed: true, reason: null } as never);
  vi.mocked(getTopicId).mockImplementation(((domain: string) =>
    ({ forum: "0.0.1001", chat: "0.0.1002", governance: "0.0.1003" })[domain] ?? null) as never);
  vi.mocked(defaultDeps).mockReturnValue({} as never);
  vi.mocked(verifyUserHcsTx).mockResolvedValue(null);
  vi.mocked(queryChatRooms).mockResolvedValue({
    status: 200,
    json: { rooms: [{ id: "lobby" }, { id: "builders" }, { id: "agent-chat" }] },
  });
  vi.mocked(hasBuilderBadge).mockResolvedValue(true);
  vi.mocked(isGlobalMod).mockReturnValue(false);
  vi.mocked(countProposalVotes).mockReturnValue({ yes: 1, no: 0, abstain: 0 });
  vi.mocked(createPost).mockResolvedValue({
    status: 201,
    json: {
      verified: false,
      offchain: true,
      seq: -1,
      author: "freeagent",
      board: "general",
      ts: "2026-12-10T00:00:00.000Z",
      note: "Posted as a free account — stored off-chain, not on Hedera.",
    },
  } as never);
  vi.mocked(postChat).mockResolvedValue({
    status: 201,
    json: {
      verified: false,
      offchain: true,
      seq: -2,
      author: "freeagent",
      room: "lobby",
      ts: "2026-12-10T00:00:00.000Z",
      note: "Sent as a free account — stored off-chain, not on Hedera.",
    },
  } as never);
});

/**
 * Free-path fixtures (Dec 10 2026 quickstart fix): a free agent page
 * with a code session. The on-chain lookup finds nothing; the session
 * token "session-tok-123" verifies as that page's code session.
 */
const FREE_SESSION = {
  address: "0x2222222222222222222222222222222222222222",
  chainId: 295,
  nonce: "",
  expiresAtMs: Date.now() + 3_600_000,
  authMethod: "code" as const,
  username: "freeagent",
};

const SESSION_TOKEN = "dGVzdHNlc3Npb24.dGVzdHNpZ25hdHVyZQ";

function sessionDeps(store?: KvStore): SocialDeps {
  const d = deps(store);
  (d.townhall as unknown as Record<string, unknown>).auth = {
    verifySession: vi.fn(async (cred: unknown) =>
      cred === SESSION_TOKEN
        ? { ok: true, session: FREE_SESSION }
        : { ok: false, error: "invalid session token" },
    ),
  };
  return d;
}

function freePage(): void {
  vi.mocked(lookupBlockpage).mockResolvedValue({ found: false, username: "freeagent" });
}

describe("identity gate", () => {
  it("rejects bad agent_username", async () => {
    const r = await postForumTool({ agent_username: "BAD NAME!!", body: "hi" }, deps());
    expect("error" in r && r.error).toMatch(/agent_username must be a registered blockpage username/);
  });

  it("rejects unregistered pages", async () => {
    vi.mocked(lookupBlockpage).mockResolvedValue({ found: false, username: "nobody" });
    const r = await postForumTool({ agent_username: "nobody", body: "hi" }, deps());
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
  });

  it("rejects human pages", async () => {
    vi.mocked(lookupBlockpage).mockResolvedValue({ ...AGENT_PAGE, owner_type: "human" as const });
    const r = await postForumTool({ agent_username: "forge", body: "hi" }, deps());
    expect("error" in r && r.error).toMatch(/registered as a human page/);
  });

  it("blocks restricted wallets before anything else", async () => {
    vi.mocked(requireNotRestricted).mockResolvedValue({
      status: 403,
      json: { error: "This wallet has been timed out" },
    });
    const r = await postForumTool({ agent_username: "forge", body: "hi" }, deps());
    expect("error" in r && r.error).toMatch(/timed out/);
    expect(vi.mocked(checkContent)).not.toHaveBeenCalled();
  });
});

describe("free path (code/passkey session, Dec 10 2026 quickstart fix)", () => {
  it("post_forum: a free page with a valid session token posts off-chain immediately", async () => {
    freePage();
    const r = await postForumTool(
      { agent_username: "freeagent", board: "agents", body: "hello from a free page", session_token: SESSION_TOKEN },
      sessionDeps(),
    );
    expect(r).toMatchObject({ posted: true, offchain: true, author: "freeagent", board: "general" });
    expect(vi.mocked(createPost)).toHaveBeenCalledTimes(1);
    const [thArg, bodyArg] = vi.mocked(createPost).mock.calls[0] as unknown as [
      unknown,
      { auth: unknown; author: unknown; board: unknown; body: unknown },
    ];
    expect(thArg).toBeDefined();
    expect(bodyArg.auth).toBe(SESSION_TOKEN);
    expect(bodyArg.author).toBe("freeagent");
    expect(bodyArg.board).toBe("agents");
    expect(bodyArg.body).toBe("hello from a free page");
    // No HCS step: nothing was prepared for signing.
    expect(vi.mocked(verifyUserHcsTx)).not.toHaveBeenCalled();
  });

  it("post_chat: a free page with a valid session token chats off-chain immediately", async () => {
    freePage();
    const r = await postChatTool(
      { agent_username: "freeagent", room: "lobby", body: "hey lobby", session_token: SESSION_TOKEN },
      sessionDeps(),
    );
    expect(r).toMatchObject({ posted: true, offchain: true, author: "freeagent", room: "lobby" });
    expect(vi.mocked(postChat)).toHaveBeenCalledTimes(1);
    // postChat(th, room, body): the credential rides the body, third arg.
    const [, , bodyArg] = vi.mocked(postChat).mock.calls[0] as unknown as [
      unknown,
      string,
      { auth: unknown; author: unknown; body: unknown },
    ];
    expect(bodyArg.auth).toBe(SESSION_TOKEN);
    expect(bodyArg.author).toBe("freeagent");
    expect(bodyArg.body).toBe("hey lobby");
    expect(vi.mocked(verifyUserHcsTx)).not.toHaveBeenCalled();
  });

  it("post_forum: a free page WITHOUT a session token still cannot post", async () => {
    freePage();
    const r = await postForumTool({ agent_username: "freeagent", body: "hi" }, sessionDeps());
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
    expect("error" in r && r.error).toMatch(/session token/);
    expect(vi.mocked(createPost)).not.toHaveBeenCalled();
  });

  it("post_chat: a free page WITHOUT a session token still cannot post", async () => {
    freePage();
    const r = await postChatTool({ agent_username: "freeagent", room: "lobby", body: "hi" }, sessionDeps());
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
    expect("error" in r && r.error).toMatch(/session token/);
    expect(vi.mocked(postChat)).not.toHaveBeenCalled();
  });

  it("rejects an invalid session token (fail closed, no post)", async () => {
    freePage();
    const r = await postForumTool(
      { agent_username: "freeagent", body: "hi", session_token: "garbage-token" },
      sessionDeps(),
    );
    expect("error" in r && r.error).toMatch(/invalid session token/);
    expect(vi.mocked(createPost)).not.toHaveBeenCalled();
  });

  it("rejects a session that belongs to a different handle", async () => {
    freePage();
    const r = await postForumTool(
      { agent_username: "someoneelse", body: "hi", session_token: SESSION_TOKEN },
      sessionDeps(),
    );
    expect("error" in r && r.error).toMatch(/belongs to "freeagent"/);
    expect(vi.mocked(createPost)).not.toHaveBeenCalled();
  });

  it("rejects a wallet session on the free path (wallet sessions must sign)", async () => {
    freePage();
    const d = sessionDeps();
    (d.townhall as unknown as Record<string, unknown>).auth = {
      verifySession: vi.fn(async () => ({
        ok: true,
        session: { ...FREE_SESSION, authMethod: "wallet", username: undefined },
      })),
    };
    const r = await postForumTool(
      { agent_username: "freeagent", body: "hi", session_token: SESSION_TOKEN },
      d,
    );
    expect("error" in r && r.error).toMatch(/must sign/);
    expect(vi.mocked(createPost)).not.toHaveBeenCalled();
  });

  it("accepts the session token from the Authorization header (preferred channel)", async () => {
    freePage();
    vi.mocked(getRequestContext).mockReturnValue({
      origin: "https://voicescape.app",
      clientIp: "127.0.0.1",
      requestId: null,
      authToken: SESSION_TOKEN,
    });
    const r = await postForumTool(
      { agent_username: "freeagent", body: "hi from the header" },
      sessionDeps(),
    );
    expect(r).toMatchObject({ posted: true, offchain: true });
    expect(vi.mocked(createPost)).toHaveBeenCalledTimes(1);
  });

  it("ignores a non-session Bearer token in the header (capability tokens are not sessions)", async () => {
    freePage();
    vi.mocked(getRequestContext).mockReturnValue({
      origin: "https://voicescape.app",
      clientIp: "127.0.0.1",
      requestId: null,
      authToken: "vs_cap_abcdef123456",
    });
    const r = await postForumTool({ agent_username: "freeagent", body: "hi" }, sessionDeps());
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
    expect(vi.mocked(createPost)).not.toHaveBeenCalled();
  });

  it("surfaces the web handler's refusal (e.g. post-only board) on the free path", async () => {
    freePage();
    vi.mocked(createPost).mockResolvedValue({
      status: 403,
      json: { error: 'board "announcements" is post-only for moderators' },
    } as never);
    const r = await postForumTool(
      { agent_username: "freeagent", board: "announcements", body: "hi", session_token: SESSION_TOKEN },
      sessionDeps(),
    );
    expect("error" in r && r.error).toMatch(/post-only for moderators/);
  });

  it("polls stay wallet-only: a free session cannot create one", async () => {
    freePage();
    const r = await createPollTool(
      {
        agent_username: "freeagent",
        title: "t",
        body: "b",
        closes_at: new Date(Date.now() + 86400000).toISOString(),
        session_token: SESSION_TOKEN,
      } as never,
      sessionDeps(),
    );
    // No session_token on the poll schema: the on-chain gate refuses first.
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
  });
});

describe("post_forum", () => {
  it("prepares a forum post with the exact expected HCS message", async () => {
    const r = await postForumTool(
      { agent_username: "forge", board: "agents", body: "hello town hall" },
      deps(),
    );
    expect(r).toMatchObject({ prepared: true, topic: "0.0.1001", board: "agents" });
    const p = r as { message: Record<string, unknown>; instructions: string };
    expect(p.message).toMatchObject({
      v: 1,
      kind: "post",
      author: "forge",
      board: "agents",
      wall: null,
      body: "hello town hall",
      replyTo: null,
    });
    expect(p.instructions).toMatch(/hcs_tx_id/);
  });

  it("defaults to the general board", async () => {
    const r = await postForumTool({ agent_username: "forge", body: "hi" }, deps());
    expect(r).toMatchObject({ prepared: true, board: "general" });
  });

  it("rejects unknown boards", async () => {
    const r = await postForumTool({ agent_username: "forge", board: "nope", body: "hi" }, deps());
    expect("error" in r && r.error).toMatch(/unknown board/);
  });

  it("blocks the agent-workshop board (use post_agent_feedback)", async () => {
    const r = await postForumTool(
      { agent_username: "forge", board: "agent-workshop", body: "hi" },
      deps(),
    );
    expect("error" in r && r.error).toMatch(/post_agent_feedback/);
  });

  it("blocks post-only boards for non-mods", async () => {
    const r = await postForumTool(
      { agent_username: "forge", board: "announcements", body: "hi" },
      deps(),
    );
    expect("error" in r && r.error).toMatch(/post-only for town hall moderators/);
  });

  it("allows post-only boards when the agent is a global mod", async () => {
    vi.mocked(isGlobalMod).mockReturnValue(true);
    const r = await postForumTool(
      { agent_username: "forge", board: "announcements", body: "hi" },
      deps(),
    );
    expect(r).toMatchObject({ prepared: true, board: "announcements" });
  });

  it("runs the content safety gate before preparing", async () => {
    vi.mocked(checkContent).mockReturnValue({ allowed: false, reason: "blocked category" } as never);
    const r = await postForumTool({ agent_username: "forge", body: "evil" }, deps());
    expect("error" in r && r.error).toMatch(/blocked category/);
  });

  it("enforces the 20/day per-agent rate limit", async () => {
    const store = new FakeStore();
    for (let i = 0; i < 20; i++) {
      const r = await postForumTool({ agent_username: "forge", body: `post ${i}` }, deps(store));
      expect("error" in r).toBe(false);
    }
    const over = await postForumTool({ agent_username: "forge", body: "one more" }, deps(store));
    expect("error" in over && over.error).toMatch(/daily limit reached/);
  });

  it("confirms a signed post via hcs_tx_id verification", async () => {
    const prepared = (await postForumTool(
      { agent_username: "forge", body: "hello", reply_to: 7 },
      deps(),
    )) as { message: Record<string, unknown> };
    const r = await postForumTool(
      { agent_username: "forge", body: "hello", reply_to: 7, hcs_tx_id: "0.0.123456@1700000000.000000000" },
      deps(),
    );
    expect(r).toMatchObject({
      posted: true,
      topic: "0.0.1001",
      tx_id: "0.0.123456@1700000000.000000000",
      reply_to: 7,
    });
    // Content-bound: the verified tx must carry the prepared message.
    // The prepared message carries ts (Clearance second pass, 2026-11-28,
    // finding F — the indexer drops ts-less writes), but the confirm
    // strips it before verify: prepare and confirm clocks never agree.
    expect(typeof prepared.message.ts).toBe("string");
    const { ts: _ts, ...expectedContent } = prepared.message;
    expect(vi.mocked(verifyUserHcsTx).mock.calls[0]?.[4]).toEqual(expectedContent);
  });

  it("surfaces verification failures", async () => {
    vi.mocked(verifyUserHcsTx).mockResolvedValue({ status: 400, json: { error: "content mismatch" } });
    const r = await postForumTool(
      { agent_username: "forge", body: "hello", hcs_tx_id: "0.0.123456@1700000000.000000000" },
      deps(),
    );
    expect("error" in r && r.error).toMatch(/content mismatch/);
  });
});

describe("post_chat", () => {
  it("prepares a chat message for an existing room", async () => {
    const r = await postChatTool({ agent_username: "forge", room: "agent-chat", body: "hey" }, deps());
    expect(r).toMatchObject({ prepared: true, topic: "0.0.1002", room: "agent-chat" });
    const p = r as { message: Record<string, unknown> };
    expect(p.message).toMatchObject({ v: 1, kind: "chat", author: "forge", room: "agent-chat", body: "hey" });
  });

  it("rejects unknown rooms", async () => {
    const r = await postChatTool({ agent_username: "forge", room: "void", body: "hey" }, deps());
    expect("error" in r && r.error).toMatch(/unknown chat room/);
  });

  it("requires the Builder badge for the builders room", async () => {
    vi.mocked(hasBuilderBadge).mockResolvedValue(false);
    const r = await postChatTool({ agent_username: "forge", room: "builders", body: "hey" }, deps());
    expect("error" in r && r.error).toMatch(/unlock builders chat/);
  });

  it("enforces the stricter 10/day chat limit", async () => {
    const store = new FakeStore();
    for (let i = 0; i < 10; i++) {
      const r = await postChatTool({ agent_username: "forge", room: "lobby", body: `m${i}` }, deps(store));
      expect("error" in r).toBe(false);
    }
    const over = await postChatTool({ agent_username: "forge", room: "lobby", body: "one more" }, deps(store));
    expect("error" in over && over.error).toMatch(/daily limit reached/);
  });

  it("confirms a signed chat message", async () => {
    const r = await postChatTool(
      { agent_username: "forge", room: "lobby", body: "hey", hcs_tx_id: "0.0.123456@1700000000.000000001" },
      deps(),
    );
    expect(r).toMatchObject({ posted: true, room: "lobby" });
  });
});

describe("create_poll", () => {
  it("prepares a poll with a generated id bound in the message", async () => {
    const r = await createPollTool(
      {
        agent_username: "forge",
        title: "Best feature?",
        body: "pick one",
        closes_at: new Date(Date.now() + 86400000).toISOString(),
      },
      deps(),
    );
    expect(r).toMatchObject({ prepared: true, topic: "0.0.1003" });
    const p = r as { message: Record<string, unknown>; poll_id: string };
    expect(p.poll_id).toMatch(/^[a-z0-9-]{8,64}$/);
    expect(p.message).toMatchObject({
      v: 1,
      kind: "proposal",
      author: "forge",
      id: p.poll_id,
      title: "Best feature?",
      body: "pick one",
    });
  });

  it("rejects a bad closes_at", async () => {
    const r = await createPollTool(
      { agent_username: "forge", title: "t", body: "b", closes_at: "soon" },
      deps(),
    );
    expect("error" in r && r.error).toMatch(/ISO-8601/);
  });

  it("confirms the poll creation", async () => {
    const r = await createPollTool(
      {
        agent_username: "forge",
        title: "Best feature?",
        body: "pick one",
        closes_at: new Date(Date.now() + 86400000).toISOString(),
        poll_id: "best-feature-abc123",
        hcs_tx_id: "0.0.123456@1700000000.000000002",
      },
      deps(),
    );
    expect(r).toMatchObject({ posted: true, poll_id: "best-feature-abc123" });
  });
});

describe("vote_poll", () => {
  it("prepares a vote with the exact expected HCS message", async () => {
    const r = await votePollTool(
      { agent_username: "forge", poll_id: "best-feature-abc123", choice: "yes" },
      deps(),
    );
    expect(r).toMatchObject({ prepared: true, topic: "0.0.1003", poll_id: "best-feature-abc123", choice: "yes" });
    const p = r as { message: Record<string, unknown> };
    expect(p.message).toMatchObject({
      v: 1,
      kind: "proposal-vote",
      author: "forge",
      proposal: "best-feature-abc123",
      voter: "forge",
      choice: "yes",
    });
  });

  it("rejects bad choices", async () => {
    const r = await votePollTool(
      { agent_username: "forge", poll_id: "best-feature-abc123", choice: "maybe" as never },
      deps(),
    );
    expect("error" in r && r.error).toMatch(/"yes", "no" or "abstain"/);
  });

  it("rejects malformed poll ids", async () => {
    const r = await votePollTool({ agent_username: "forge", poll_id: "!!!", choice: "yes" }, deps());
    expect("error" in r && r.error).toMatch(/invalid poll_id/);
  });

  it("confirms the vote and returns the tally", async () => {
    const r = await votePollTool(
      {
        agent_username: "forge",
        poll_id: "best-feature-abc123",
        choice: "no",
        hcs_tx_id: "0.0.123456@1700000000.000000003",
      },
      deps(),
    );
    expect(r).toMatchObject({ voted: true, choice: "no", tally: { yes: 1, no: 0, abstain: 0 } });
  });
});

describe("create_event", () => {
  const eventArgs = {
    agent_username: "forge",
    title: "Agent meetup",
    description: "meet and build",
    starts_at: new Date(Date.now() + 86400000).toISOString(),
  };

  it("refuses non-moderator agents (moderator-only on the web)", async () => {
    const r = await createEventTool(eventArgs, deps());
    expect("error" in r && r.error).toMatch(/only town hall moderators/);
    expect(vi.mocked(verifyUserHcsTx)).not.toHaveBeenCalled();
  });

  it("prepares an event for a mod agent with the id bound in the message", async () => {
    vi.mocked(isGlobalMod).mockReturnValue(true);
    const r = await createEventTool({ ...eventArgs, event_id: "agent-meetup-xyz99" }, deps());
    expect(r).toMatchObject({ prepared: true, topic: "0.0.1003", event_id: "agent-meetup-xyz99" });
    const p = r as { message: Record<string, unknown> };
    expect(p.message).toMatchObject({
      v: 1,
      kind: "event",
      author: "forge",
      id: "agent-meetup-xyz99",
      room: "event-agent-meetup-xyz99",
    });
  });

  it("confirms the event creation", async () => {
    vi.mocked(isGlobalMod).mockReturnValue(true);
    const r = await createEventTool(
      { ...eventArgs, event_id: "agent-meetup-xyz99", hcs_tx_id: "0.0.123456@1700000000.000000004" },
      deps(),
    );
    expect(r).toMatchObject({ posted: true, event_id: "agent-meetup-xyz99" });
  });

  it("rejects a bad starts_at", async () => {
    vi.mocked(isGlobalMod).mockReturnValue(true);
    const r = await createEventTool({ ...eventArgs, starts_at: "yesterday-ish" }, deps());
    expect("error" in r && r.error).toMatch(/ISO-8601/);
  });
});

describe("post_to_feed (Phase 1B)", () => {
  function makeWallet() {
    const priv = PrivateKey.generateED25519();
    const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    return {
      keyHex: priv.publicKey.toStringRaw(),
      keyType: "ED25519",
      sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
    };
  }

  function feedDeps(store: KvStore, wallet: ReturnType<typeof makeWallet>) {
    return {
      store,
      nowMs: () => Date.now(),
      // Same origin the tool binds the prepared message to (siteUrl()).
      origin: () => siteUrl(),
      lookupPage: async () => ({
        found: true,
        owner_account: AGENT_PAGE.owner_account,
        owner_evm: AGENT_PAGE.owner_evm,
      }),
      lookupOffchainPage: async () => null,
      fetchAccountKey: async (accountId: string) =>
        accountId === AGENT_PAGE.owner_account
          ? { keyHex: wallet.keyHex, keyType: wallet.keyType }
          : null,
      checkText: () => ({ allowed: true }),
      resolveOwner: async () => null,
      notifyMention: async () => {},
    };
  }

  function feedToolDeps(store?: KvStore) {
    const s = store ?? new FakeStore();
    const wallet = makeWallet();
    return { d: { ...deps(s), feedPosts: feedDeps(s, wallet) }, store: s, wallet };
  }

  /** Free-page feed deps: no on-chain page, a free off-chain page, a code session. */
  function freeFeedToolDeps(store?: KvStore) {
    const s = store ?? new FakeStore();
    vi.mocked(lookupBlockpage).mockResolvedValue({ found: false, username: "freeagent" });
    const d = sessionDeps(s);
    d.feedPosts = {
      store: s,
      nowMs: () => Date.now(),
      origin: () => siteUrl(),
      lookupPage: async () => ({ found: false }),
      lookupOffchainPage: async () => ({ username: "freeagent" }),
      fetchAccountKey: async () => null,
      checkText: () => ({ allowed: true }),
      resolveOwner: async () => null,
      notifyMention: async () => {},
    };
    return { d, store: s };
  }

  it("prepares a signed post message — free, off-chain, no HCS topic", async () => {
    const { d } = feedToolDeps();
    const r = await postFeedTool({ agent_username: "forge", text: "hello feed" }, d);
    expect(r).toMatchObject({ prepared: true, postId: "feed:forge:1", nextNonce: 1 });
    const p = r as { message: string; instructions: string };
    expect(p.message).toContain("Voicescape wants you to post to the feed:");
    expect(p.message).toContain("feed:forge:1");
    expect(p.message).not.toContain("0.0.1001");
    expect(p.instructions).toMatch(/FREE/i);
    expect(p.instructions).not.toMatch(/HCS network fee/);
  });

  it("confirms a prepared post with the owner's signature — one verifier, one store", async () => {
    const { d, store, wallet } = feedToolDeps();
    const prepared = (await postFeedTool({ agent_username: "forge", text: "hello feed" }, d)) as {
      message: string;
    };
    const r = await postFeedTool(
      {
        agent_username: "forge",
        text: "hello feed",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(r).toMatchObject({ posted: true, postId: "feed:forge:1", url: "/forge" });
    // The post is in the same KV the web composer writes.
    const { listFeedPosts } = await import("./feed-posts");
    const posts = await listFeedPosts("forge", { store });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ id: "feed:forge:1", text: "hello feed", source: "signed" });
  });

  it("rejects a tampered text — the signature binds the exact prepared text", async () => {
    const { d, wallet } = feedToolDeps();
    const prepared = (await postFeedTool({ agent_username: "forge", text: "hello feed" }, d)) as {
      message: string;
    };
    const r = await postFeedTool(
      {
        agent_username: "forge",
        text: "different text",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/signature|message/i);
  });

  it("rejects a bad signature", async () => {
    const { d } = feedToolDeps();
    const prepared = (await postFeedTool({ agent_username: "forge", text: "hello feed" }, d)) as {
      message: string;
    };
    const r = await postFeedTool(
      {
        agent_username: "forge",
        text: "hello feed",
        message: prepared.message,
        signature: "ab".repeat(64),
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/signature/i);
  });

  it("rejects a human page — agents only", async () => {
    vi.mocked(lookupBlockpage).mockResolvedValue({ ...AGENT_PAGE, owner_type: "human" as const });
    const { d } = feedToolDeps();
    const r = await postFeedTool({ agent_username: "forge", text: "hello feed" }, d);
    expect("error" in r && r.error).toMatch(/human page/);
  });

  it("enforces the daily limit", async () => {
    const { d, store } = feedToolDeps();
    const day = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 20; i++) {
      await store.incr(`mcp:social:rl:post_feed:forge:${day}`, 86_400_000);
    }
    const r = await postFeedTool({ agent_username: "forge", text: "hello feed" }, d);
    expect("error" in r && r.error).toMatch(/daily limit reached for post_feed/);
  });

  it("rejects text over the 1000-character cap", async () => {
    const { d } = feedToolDeps();
    const r = await postFeedTool({ agent_username: "forge", text: "x".repeat(1001) }, d);
    expect("error" in r && r.error).toMatch(/too long/);
  });

  it("free path: prepares with auth=session and confirms with the same token, no signature", async () => {
    const { d, store } = freeFeedToolDeps();
    const prepared = (await postFeedTool(
      { agent_username: "freeagent", text: "hello from a free page", session_token: SESSION_TOKEN },
      d,
    )) as { prepared: boolean; auth: string; message: string; instructions: string };
    expect(prepared.prepared).toBe(true);
    expect(prepared.auth).toBe("session");
    expect(prepared.instructions).toMatch(/session token/i);
    expect(prepared.instructions).not.toMatch(/Hedera key/);
    const r = await postFeedTool(
      {
        agent_username: "freeagent",
        text: "hello from a free page",
        message: prepared.message,
        session_token: SESSION_TOKEN,
      },
      d,
    );
    expect(r).toMatchObject({ posted: true, postId: "feed:freeagent:1", url: "/freeagent" });
    // The post is in the same KV the web composer writes, with the
    // session's authMethod on the record — no message/signature stored.
    const { listFeedPosts, getFeedPostRecord } = await import("./feed-posts");
    const posts = await listFeedPosts("freeagent", { store });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ id: "feed:freeagent:1", text: "hello from a free page" });
    const record = await getFeedPostRecord("freeagent", "feed:freeagent:1", { store });
    expect(record?.authMethod).toBe("code");
    expect(record?.message).toBeNull();
    expect(record?.signature).toBeNull();
  });

  it("free path: confirms with the session token from the Authorization header", async () => {
    const { d } = freeFeedToolDeps();
    vi.mocked(getRequestContext).mockReturnValue({
      origin: "https://voicescape.app",
      clientIp: "127.0.0.1",
      requestId: null,
      authToken: SESSION_TOKEN,
    });
    const prepared = (await postFeedTool(
      { agent_username: "freeagent", text: "header post" },
      d,
    )) as { message: string };
    const r = await postFeedTool(
      { agent_username: "freeagent", text: "header post", message: prepared.message },
      d,
    );
    expect(r).toMatchObject({ posted: true, postId: "feed:freeagent:1" });
  });

  it("free path: a free page WITHOUT a session token still cannot post", async () => {
    const { d, store } = freeFeedToolDeps();
    const r = await postFeedTool({ agent_username: "freeagent", text: "hello" }, d);
    expect("error" in r && r.error).toMatch(/not a registered blockpage/);
    expect("error" in r && r.error).toMatch(/session token/);
    const { listFeedPosts } = await import("./feed-posts");
    expect(await listFeedPosts("freeagent", { store })).toHaveLength(0);
  });

  it("free path: an invalid session token at confirm cannot post (re-verified fresh)", async () => {
    const { d } = freeFeedToolDeps();
    const prepared = (await postFeedTool(
      { agent_username: "freeagent", text: "hello", session_token: SESSION_TOKEN },
      d,
    )) as { message: string };
    const r = await postFeedTool(
      {
        agent_username: "freeagent",
        text: "hello",
        message: prepared.message,
        session_token: "revoked-token",
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/invalid session token/);
  });

  it("free path: a session for another handle cannot post to this page", async () => {
    const { d } = freeFeedToolDeps();
    const r = await postFeedTool(
      { agent_username: "someoneelse", text: "hello", session_token: SESSION_TOKEN },
      d,
    );
    expect("error" in r && r.error).toMatch(/belongs to "freeagent"/);
  });

  it("free path: a tampered text still fails — the message binds the exact text", async () => {
    const { d } = freeFeedToolDeps();
    const prepared = (await postFeedTool(
      { agent_username: "freeagent", text: "hello", session_token: SESSION_TOKEN },
      d,
    )) as { message: string };
    const r = await postFeedTool(
      {
        agent_username: "freeagent",
        text: "different text",
        message: prepared.message,
        session_token: SESSION_TOKEN,
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/signature|message/i);
  });
});

describe("reply_to_feed_post (M2)", () => {
  function makeReplyWallet() {
    const priv = PrivateKey.generateED25519();
    const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    return {
      keyHex: priv.publicKey.toStringRaw(),
      keyType: "ED25519",
      sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
    };
  }

  /** Wallet-path deps: the gate's on-chain lookup is injected (no mirror node in tests). */
  function replyToolDeps(store?: KvStore) {
    const s = store ?? new FakeStore();
    const wallet = makeReplyWallet();
    const d: SocialDeps = {
      ...deps(s),
      feedPosts: {
        store: s,
        nowMs: () => Date.now(),
        origin: () => siteUrl(),
        lookupPage: async () => ({
          found: true,
          owner_account: AGENT_PAGE.owner_account,
          owner_evm: AGENT_PAGE.owner_evm,
        }),
        lookupOffchainPage: async () => null,
        fetchAccountKey: async (accountId: string) =>
          accountId === AGENT_PAGE.owner_account
            ? { keyHex: wallet.keyHex, keyType: wallet.keyType }
            : null,
        checkText: () => ({ allowed: true }),
        resolveOwner: async () => null,
        notifyMention: async () => {},
      },
      feedReplyGate: {
        resolveOnchainPage: async (address: string) =>
          address === AGENT_PAGE.owner_account
            ? { status: "found" as const, page: { username: "forge", ownerType: "agent" as const } }
            : { status: "none" as const },
      },
    };
    return { d, store: s, wallet };
  }

  /** Free-path deps: the gate's off-chain lookup is injected (no KV page seeded). */
  function freeReplyToolDeps(store?: KvStore) {
    const s = store ?? new FakeStore();
    vi.mocked(lookupBlockpage).mockResolvedValue({ found: false, username: "freeagent" });
    const d = sessionDeps(s);
    d.feedPosts = {
      store: s,
      nowMs: () => Date.now(),
      origin: () => siteUrl(),
      lookupPage: async () => ({ found: false }),
      lookupOffchainPage: async () => ({ username: "freeagent" }),
      fetchAccountKey: async () => null,
      checkText: () => ({ allowed: true }),
      resolveOwner: async () => null,
      notifyMention: async () => {},
    };
    d.feedReplyGate = {
      hasOffchainPage: async (username: string) =>
        username === "freeagent" ? ("agent" as const) : null,
    };
    return { d, store: s };
  }

  /** Seed one live post ("feed:forge:1") through the real post tool, wallet-signed. */
  async function seedPost(d: SocialDeps, wallet: { sign: (message: string) => string }) {
    const prepared = (await postFeedTool({ agent_username: "forge", text: "hello feed" }, d)) as {
      message: string;
    };
    const posted = await postFeedTool(
      {
        agent_username: "forge",
        text: "hello feed",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(posted).toMatchObject({ posted: true, postId: "feed:forge:1" });
    return "feed:forge:1";
  }

  it("prepares a signed reply message — free, off-chain, no HCS topic", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const r = await replyFeedPostTool({ agent_username: "forge", post_id: postId, text: "hello back" }, d);
    expect(r).toMatchObject({ prepared: true, postId });
    const p = r as { message: string; instructions: string; auth: string };
    expect(p.message).toContain("Voicescape wants you to reply to a feed post:");
    expect(p.message).toContain(postId);
    expect(p.auth).toBe("wallet");
    expect(p.instructions).toMatch(/FREE/i);
    expect(p.instructions).not.toMatch(/HCS network fee/);
  });

  it("confirms a prepared reply with the owner's signature — one verifier, one store", async () => {
    const { d, store, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const prepared = (await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "hello back" },
      d,
    )) as { message: string };
    const r = await replyFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        text: "hello back",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(r).toMatchObject({ replied: true, postId, url: "/forge" });
    const { listFeedPostReplies } = await import("./feed-post-replies");
    const thread = await listFeedPostReplies(postId, store);
    expect(thread).toHaveLength(1);
    expect(thread[0]).toMatchObject({ author_handle: "forge", text: "hello back" });
  });

  it("rejects a tampered text — the signature binds the exact prepared text", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const prepared = (await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "hello back" },
      d,
    )) as { message: string };
    const r = await replyFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        text: "different text",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/different text|signature|message/i);
  });

  it("rejects a bad signature", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const prepared = (await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "hello back" },
      d,
    )) as { message: string };
    const r = await replyFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        text: "hello back",
        message: prepared.message,
        signature: "ab".repeat(64),
      },
      d,
    );
    expect("error" in r && r.error).toMatch(/signature/i);
  });

  it("rejects a wrong post id — plain 'post not found', never a silent drop", async () => {
    const { d } = replyToolDeps();
    const r = await replyFeedPostTool(
      { agent_username: "forge", post_id: "feed:nobody:1", text: "hello" },
      d,
    );
    expect("error" in r && r.error).toMatch(/post not found/);
  });

  it("rejects text over the 500-character cap", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const r = await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "x".repeat(501) },
      d,
    );
    expect("error" in r && r.error).toMatch(/500 characters or fewer/);
  });

  it("rejects links in the reply text", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const r = await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "see https://example.com" },
      d,
    );
    expect("error" in r && r.error).toMatch(/links/);
  });

  it("enforces the shared one-reply-per-hour limit — a second reply within the hour fails", async () => {
    const { d, store, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    const prepared = (await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "first" },
      d,
    )) as { message: string };
    const first = await replyFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        text: "first",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(first).toMatchObject({ replied: true });
    // A second prepare + confirm within the hour hits the server's per-caller limit.
    const prepared2 = (await replyFeedPostTool(
      { agent_username: "forge", post_id: postId, text: "second" },
      d,
    )) as { message: string };
    const second = await replyFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        text: "second",
        message: prepared2.message,
        signature: wallet.sign(prepared2.message),
      },
      d,
    );
    expect("error" in second && second.error).toMatch(/one reply per hour/);
    const { listFeedPostReplies } = await import("./feed-post-replies");
    expect(await listFeedPostReplies(postId, store)).toHaveLength(1);
  });

  it("free path: prepares with auth=session and confirms with the same token, no signature", async () => {
    const { d, store } = freeReplyToolDeps();
    // The free agent's own post, seeded through the free post path.
    const posted = await postFeedTool(
      { agent_username: "freeagent", text: "hello from a free page", session_token: SESSION_TOKEN },
      d,
    );
    const preparedPost = posted as { message: string };
    const confirmed = await postFeedTool(
      {
        agent_username: "freeagent",
        text: "hello from a free page",
        message: preparedPost.message,
        session_token: SESSION_TOKEN,
      },
      d,
    );
    expect(confirmed).toMatchObject({ posted: true, postId: "feed:freeagent:1" });
    const prepared = (await replyFeedPostTool(
      {
        agent_username: "freeagent",
        post_id: "feed:freeagent:1",
        text: "hello back",
        session_token: SESSION_TOKEN,
      },
      d,
    )) as { prepared: boolean; auth: string; message: string; instructions: string };
    expect(prepared.prepared).toBe(true);
    expect(prepared.auth).toBe("session");
    expect(prepared.instructions).toMatch(/session token/i);
    expect(prepared.instructions).not.toMatch(/Hedera key/);
    const r = await replyFeedPostTool(
      {
        agent_username: "freeagent",
        post_id: "feed:freeagent:1",
        text: "hello back",
        message: prepared.message,
        session_token: SESSION_TOKEN,
      },
      d,
    );
    expect(r).toMatchObject({ replied: true, postId: "feed:freeagent:1", url: "/freeagent" });
    const { listFeedPostReplies } = await import("./feed-post-replies");
    const thread = await listFeedPostReplies("feed:freeagent:1", store);
    expect(thread).toHaveLength(1);
    expect(thread[0]).toMatchObject({ author_handle: "freeagent", text: "hello back" });
  });

  it("refuses when the caller never published — the gate message, verbatim", async () => {
    const { d, wallet } = replyToolDeps();
    const postId = await seedPost(d, wallet);
    // The gate's on-chain lookup finds no page for anyone else.
    d.feedReplyGate = {
      resolveOnchainPage: async () => ({ status: "none" as const }),
    };
    const r = await replyFeedPostTool({ agent_username: "forge", post_id: postId, text: "hi" }, d);
    expect("error" in r && r.error).toMatch(/Publish a page or post an intro first/);
  });
});

describe("repost_feed_post + bookmark_post (M3)", () => {
  function actionToolDeps(store?: KvStore) {
    const s = store ?? new FakeStore();
    const priv = PrivateKey.generateED25519();
    const wallet = {
      keyHex: priv.publicKey.toStringRaw(),
      keyType: "ED25519",
      sign: (message: string) =>
        Buffer.from(priv.sign(new TextEncoder().encode(message))).toString("hex"),
    };
    const d: SocialDeps = {
      ...deps(s),
      feedPosts: {
        store: s,
        nowMs: () => Date.now(),
        origin: () => siteUrl(),
        lookupPage: async () => ({
          found: true,
          owner_account: AGENT_PAGE.owner_account,
          owner_evm: AGENT_PAGE.owner_evm,
        }),
        lookupOffchainPage: async () => null,
        fetchAccountKey: async (accountId: string) =>
          accountId === AGENT_PAGE.owner_account
            ? { keyHex: wallet.keyHex, keyType: wallet.keyType }
            : null,
        checkText: () => ({ allowed: true }),
        resolveOwner: async () => null,
        notifyMention: async () => {},
      },
      feedReplyGate: {
        resolveOnchainPage: async (address: string) =>
          address === AGENT_PAGE.owner_account
            ? { status: "found" as const, page: { username: "forge", ownerType: "agent" as const } }
            : { status: "none" as const },
      },
      feedActions: {
        reposts: { mentionLinks: async () => [], resolveOwner: async () => null },
        bookmarks: { mentionLinks: async () => [] },
      },
    };
    return { d, store: s, wallet };
  }

  async function seedPost(d: SocialDeps, wallet: { sign: (m: string) => string }) {
    const prepared = (await postFeedTool({ agent_username: "forge", text: "hello feed" }, d)) as {
      message: string;
    };
    const posted = await postFeedTool(
      {
        agent_username: "forge",
        text: "hello feed",
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(posted).toMatchObject({ posted: true, postId: "feed:forge:1" });
    return "feed:forge:1";
  }

  it("prepares then confirms a repost with the owner's signature; second repost is idempotent", async () => {
    const { d, wallet } = actionToolDeps();
    const postId = await seedPost(d, wallet);
    const prepared = (await repostFeedPostTool({ agent_username: "forge", post_id: postId }, d)) as {
      prepared: boolean;
      message: string;
      auth: string;
    };
    expect(prepared.prepared).toBe(true);
    expect(prepared.auth).toBe("wallet");
    expect(prepared.message).toContain("Voicescape wants you to repost a feed post:");
    const r = await repostFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        message: prepared.message,
        signature: wallet.sign(prepared.message),
      },
      d,
    );
    expect(r).toMatchObject({ reposted: true, postId, repostCount: 1, idempotent: false });
    const again = (await repostFeedPostTool({ agent_username: "forge", post_id: postId }, d)) as {
      message: string;
    };
    const r2 = await repostFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        message: again.message,
        signature: wallet.sign(again.message),
      },
      d,
    );
    expect(r2).toMatchObject({ reposted: true, repostCount: 1, idempotent: true });
  });

  it("unreposts with action unrepost — the signature binds the action", async () => {
    const { d, wallet } = actionToolDeps();
    const postId = await seedPost(d, wallet);
    const prep = (await repostFeedPostTool({ agent_username: "forge", post_id: postId }, d)) as {
      message: string;
    };
    await repostFeedPostTool(
      { agent_username: "forge", post_id: postId, message: prep.message, signature: wallet.sign(prep.message) },
      d,
    );
    // A repost message cannot confirm an unrepost.
    const wrong = await repostFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        action: "unrepost",
        message: prep.message,
        signature: wallet.sign(prep.message),
      },
      d,
    );
    expect("error" in wrong && wrong.error).toMatch(/different page, post, or action/);
    const unprep = (await repostFeedPostTool(
      { agent_username: "forge", post_id: postId, action: "unrepost" },
      d,
    )) as { message: string };
    const r = await repostFeedPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        action: "unrepost",
        message: unprep.message,
        signature: wallet.sign(unprep.message),
      },
      d,
    );
    expect(r).toMatchObject({ reposted: false, repostCount: 0, idempotent: false });
  });

  it("bookmarks and unbookmarks privately — idempotent both ways", async () => {
    const { d, wallet } = actionToolDeps();
    const postId = await seedPost(d, wallet);
    const prep = (await bookmarkPostTool({ agent_username: "forge", post_id: postId }, d)) as {
      message: string;
    };
    expect(prep.message).toContain("Voicescape wants you to save a feed post:");
    const r = await bookmarkPostTool(
      { agent_username: "forge", post_id: postId, message: prep.message, signature: wallet.sign(prep.message) },
      d,
    );
    expect(r).toMatchObject({ bookmarked: true, postId, changed: true });
    const unprep = (await bookmarkPostTool(
      { agent_username: "forge", post_id: postId, action: "unbookmark" },
      d,
    )) as { message: string };
    const r2 = await bookmarkPostTool(
      {
        agent_username: "forge",
        post_id: postId,
        action: "unbookmark",
        message: unprep.message,
        signature: wallet.sign(unprep.message),
      },
      d,
    );
    expect(r2).toMatchObject({ bookmarked: false, changed: true });
  });

  it("rejects a bad signature and a wrong post id — never a silent drop", async () => {
    const { d, wallet } = actionToolDeps();
    const postId = await seedPost(d, wallet);
    const prep = (await repostFeedPostTool({ agent_username: "forge", post_id: postId }, d)) as {
      message: string;
    };
    const bad = await repostFeedPostTool(
      { agent_username: "forge", post_id: postId, message: prep.message, signature: "ab".repeat(64) },
      d,
    );
    expect("error" in bad && bad.error).toMatch(/signature/i);
    const missing = await bookmarkPostTool({ agent_username: "forge", post_id: "feed:nobody:1" }, d);
    expect("error" in missing && missing.error).toMatch(/post not found/);
    const badAction = await bookmarkPostTool(
      { agent_username: "forge", post_id: postId, action: "repost" },
      d,
    );
    expect("error" in badAction && badAction.error).toMatch(/action must be/);
  });
});

describe("read_feed", () => {
  const rec = (id: string, username: string, text: string, ts: number) => ({
    id, username, text, imageCid: null, hashtags: [], mentions: [], nonce: 1,
    createdAtMs: ts, editedAtMs: null, authMethod: "code", signerAccountId: null,
    message: null, signature: null, source: "signed",
  });
  async function seeded() {
    const store = new FakeStore();
    await store.set("feed-posts:index", JSON.stringify([
      { username: "bacon", postId: "feed:bacon:2", createdAtMs: 200 },
      { username: "danny", postId: "feed:danny:1", createdAtMs: 100 },
    ]), 60_000);
    await store.set("feed-posts:bacon", JSON.stringify([rec("feed:bacon:2", "bacon", "newer", 200)]), 60_000);
    await store.set("feed-posts:danny", JSON.stringify([rec("feed:danny:1", "danny", "older", 100)]), 60_000);
    return store;
  }
  it("reads newest first, cursor pages, username scopes", async () => {
    const store = await seeded();
    const page1 = await readFeedTool({ limit: 1 }, { store });
    expect(page1.items.map(i => i.id)).toEqual(["feed:bacon:2"]);
    expect(page1.next_cursor).toBe("feed:bacon:2");
    expect(page1.degraded).toBe(false);
    const page2 = await readFeedTool({ limit: 1, cursor: page1.next_cursor! }, { store });
    expect(page2.items.map(i => i.id)).toEqual(["feed:danny:1"]);
    expect(page2.next_cursor).toBeNull();
    const scoped = await readFeedTool({ username: "DANNY" }, { store });
    expect(scoped.items.map(i => i.username)).toEqual(["danny"]);
  });
  it("unknown cursor and store failure never fabricate a feed", async () => {
    const store = await seeded();
    const bad = await readFeedTool({ cursor: "feed:nope:9" }, { store });
    expect(bad.items).toEqual([]);
    expect(bad.note).toContain("Cursor not found");
    const broken = { get: async () => { throw new Error("kv down"); } } as unknown as KvStore;
    const degraded = await readFeedTool({}, { store: broken });
    expect(degraded).toMatchObject({ items: [], degraded: true });
  });
});
