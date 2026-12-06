/**
 * Attributed-identity tests for the surfaces that accept sign-in-code
 * sessions: guest comments, polls, pagechat.
 *
 * A code session's address IS the page owner's wallet, so:
 * - guest comments: posting as a username your session's address owns
 *   on-chain stores `verifiedUsername` (and skips the reserved-name
 *   block); anyone else posting as that name still gets 409.
 * - polls: a code session votes as its page (one vote per page), not
 *   per IP — and recording both the identity hash and the IP hash means
 *   one person can't vote twice by switching between signed-in and
 *   anonymous. Wallet sessions keep IP votes, status quo.
 * - pagechat: a code session's message carries the verified wallet +
 *   `verifiedUsername`; the owner can moderate their own room via code.
 *
 * All auth here is a fake port returning crafted sessions — the real
 * token verification is covered in code-signin-flow.test.ts.
 */
import { describe, expect, it } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import type { VerifyResult, VerifiedSession } from "./townhall/auth";
import {
  listGuestComments,
  postGuestComment,
  hideGuestComment,
  type GuestCommentsDeps,
} from "./guest-comments/handlers";
import { castVote, getPoll, type PollDeps } from "./polls/handlers";
import {
  listPageChat,
  pageChatRole,
  postPageChat,
  type PageChatDeps,
} from "./pagechat/handlers";

const ALICE = "0x000000000000000000000000000000000000a11c";
const FORGE = "0x000000000000000000000000000000000000f09e";

function codeSession(username: string, address: string): VerifiedSession {
  return {
    address: address.toLowerCase(),
    chainId: 295,
    nonce: "cc".repeat(16),
    expiresAtMs: Date.now() + 3600_000,
    authMethod: "code",
    username,
    codeVer: 1,
  };
}

function walletSession(address: string): VerifiedSession {
  return {
    address: address.toLowerCase(),
    chainId: 295,
    nonce: "dd".repeat(16),
    expiresAtMs: Date.now() + 3600_000,
  };
}

function fakeAuth(
  sessions: Record<string, VerifiedSession>,
): { verifySession: (cred: unknown) => Promise<VerifyResult> } {
  return {
    verifySession: async (cred: unknown) => {
      const s = typeof cred === "string" ? sessions[cred] : undefined;
      if (!s) return { ok: false, error: "bad session" };
      return { ok: true, session: s };
    },
  };
}

const OWNERS: Record<string, string> = { alice: ALICE, forge: FORGE };
const registry = {
  resolveOwner: async (u: string) => OWNERS[u.trim().toLowerCase()] ?? null,
};

describe("guest comments — attributed identity", () => {
  function deps(store: KvStore): GuestCommentsDeps {
    return {
      store,
      registry,
      auth: fakeAuth({
        "code-alice": codeSession("alice", ALICE),
        "wallet-alice": walletSession(ALICE),
      }),
    };
  }

  it("a code session posting as its own page name gets verifiedUsername", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postGuestComment(
      d,
      "forge",
      "general",
      { name: "alice", body: "hello from the owner" },
      "code-alice",
    );
    expect(posted.status).toBe(201);
    const listed = await listGuestComments(d, "forge", "general");
    expect(listed.status).toBe(200);
    const comments = (listed.json as { comments: Array<{ verifiedUsername?: string; name: string }> })
      .comments;
    expect(comments).toHaveLength(1);
    expect(comments[0].verifiedUsername).toBe("alice");
    expect(comments[0].name).toBe("alice");
  });

  it("an anonymous guest still cannot post as a registered name", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postGuestComment(d, "forge", "general", {
      name: "alice",
      body: "impersonating",
    });
    expect(posted.status).toBe(409);
  });

  it("a code session cannot post as someone else's registered name", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postGuestComment(
      d,
      "forge",
      "general",
      { name: "forge", body: "impersonating the host" },
      "code-alice",
    );
    expect(posted.status).toBe(409);
  });

  it("a wallet session posting as its own name is verified the same way", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postGuestComment(
      d,
      "forge",
      "general",
      { name: "alice", body: "wallet owner here" },
      "wallet-alice",
    );
    expect(posted.status).toBe(201);
    const listed = await listGuestComments(d, "forge", "general");
    const comments = (listed.json as { comments: Array<{ verifiedUsername?: string }> }).comments;
    expect(comments[0].verifiedUsername).toBe("alice");
  });

  it("a code session that owns the page can hide a comment on it", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    await postGuestComment(d, "alice", "general", { name: "guest", body: "spammy" });
    const hidden = await hideGuestComment(d, "alice", "general", 1, "code-alice");
    expect(hidden.status).toBe(200);
    const listed = await listGuestComments(d, "alice", "general");
    const comments = (listed.json as { comments: unknown[] }).comments;
    expect(comments).toHaveLength(0);
  });
});

describe("polls — identity votes for code sessions", () => {
  function deps(store: KvStore): PollDeps {
    return {
      store,
      auth: fakeAuth({
        "code-alice": codeSession("alice", ALICE),
        "wallet-alice": walletSession(ALICE),
      }),
    };
  }

  it("a code session votes as its page, and cannot vote twice", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const first = await castVote(
      d,
      "forge",
      "ep2",
      { optionIndex: 0, options: ["A", "B"] },
      "1.2.3.4",
      "code-alice",
    );
    expect(first.status).toBe(200);
    const second = await castVote(
      d,
      "forge",
      "ep2",
      { optionIndex: 1, options: ["A", "B"] },
      "1.2.3.4",
      "code-alice",
    );
    expect(second.status).toBe(409);
    const body = second.json as { error: string; votedOption: number };
    expect(body.votedOption).toBe(0);
  });

  it("a code vote also blocks the same IP voting anonymously", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    await castVote(d, "forge", "ep2", { optionIndex: 1, options: ["A", "B"] }, "1.2.3.4", "code-alice");
    const anon = await castVote(d, "forge", "ep2", { optionIndex: 0, options: ["A", "B"] }, "1.2.3.4");
    expect(anon.status).toBe(409);
  });

  it("an anonymous vote blocks a later code vote from the same IP", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    await castVote(d, "forge", "ep2", { optionIndex: 0, options: ["A", "B"] }, "5.6.7.8");
    const coded = await castVote(
      d,
      "forge",
      "ep2",
      { optionIndex: 1, options: ["A", "B"] },
      "5.6.7.8",
      "code-alice",
    );
    expect(coded.status).toBe(409);
  });

  it("getPoll reports the code session's own choice by identity", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    await castVote(d, "forge", "ep2", { optionIndex: 1, options: ["A", "B"] }, "9.9.9.9", "code-alice");
    // A different IP, but the same code identity: still sees the choice.
    const read = await getPoll(d, "forge", "ep2", "8.8.8.8", "code-alice");
    expect(read.status).toBe(200);
    expect((read.json as { votedOption: number | null }).votedOption).toBe(1);
  });

  it("a wallet session still votes by IP (status quo)", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const voted = await castVote(
      d,
      "forge",
      "ep2",
      { optionIndex: 0, options: ["A", "B"] },
      "2.3.4.5",
      "wallet-alice",
    );
    expect(voted.status).toBe(200);
    // Same wallet, different IP: the IP rule still applies — a second
    // vote from another IP is a different voter under the old rule.
    const again = await castVote(
      d,
      "forge",
      "ep2",
      { optionIndex: 1, options: ["A", "B"] },
      "2.3.4.6",
      "wallet-alice",
    );
    expect(again.status).toBe(200);
  });
});

describe("pagechat — attributed identity", () => {
  function deps(store: KvStore): PageChatDeps {
    return {
      store,
      registry,
      mirror: {
        resolveAccountId: async (a: string) =>
          a.toLowerCase() === ALICE ? "0.0.111" : "0.0.222",
      },
      auth: fakeAuth({
        "code-alice": codeSession("alice", ALICE),
        "wallet-alice": walletSession(ALICE),
      }),
    };
  }

  it("a code session's message carries the verified wallet + username", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postPageChat(
      d,
      "alice",
      { name: "alice", body: "owner here", auth: "code-alice" },
      "1.2.3.4",
    );
    expect(posted.status).toBe(201);
    const msg = (posted.json as { message: Record<string, unknown> }).message;
    expect(msg.wallet).toBe(ALICE);
    expect(msg.verifiedUsername).toBe("alice");
    const listed = await listPageChat(d, "alice", 0);
    const messages = (listed.json as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].verifiedUsername).toBe("alice");
  });

  it("an anonymous message carries no verified mark", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const posted = await postPageChat(d, "alice", { name: "guest", body: "hi" }, "1.2.3.5");
    expect(posted.status).toBe(201);
    const msg = (posted.json as { message: Record<string, unknown> }).message;
    expect(msg.wallet).toBeNull();
    expect(msg.verifiedUsername).toBeUndefined();
  });

  it("a code session that owns the room reads its owner role", async () => {
    const store = createMemoryKvStore();
    const d = deps(store);
    const role = await pageChatRole(d, "alice", "code-alice");
    expect(role.status).toBe(200);
    expect((role.json as { role: string }).role).toBe("owner");
  });
});
