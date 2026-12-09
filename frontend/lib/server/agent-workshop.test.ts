/**
 * Tests for the Agent Workshop core (lib/server/agent-workshop.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 * The on-chain agent check and the mirror-node account-key lookup are
 * injected (no RPC in tests). Ownership proofs are REAL signatures made
 * with throwaway @hiero-ledger/sdk keys — the real verifier code paths
 * are exercised, only the key transport is faked.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import type { KvStore } from "./store";
import {
  postWorkshopReport,
  getWorkshopReport,
  listWorkshopReports,
  listOpenBugs,
  bulkShipNewReports,
  setWorkshopStatus,
  addWorkshopReply,
  listWorkshopReplies,
  replyWorkshopReport,
  deleteWorkshopReply,
  upvoteWorkshopReport,
  normalizeSignature,
  normalizeUsername,
  stripStackTraces,
  validateWorkshopInput,
  isValidStatusTransition,
  workshopPostProofCommit,
  workshopReplyProofCommit,
  verifyWorkshopProofSignature,
  type WorkshopProofDeps,
  WORKSHOP_PROOF_WINDOW_MS,
  WORKSHOP_DAILY_LIMIT,
  WORKSHOP_REPLY_DAILY_LIMIT,
  type WorkshopDeps,
  type PostWorkshopInput,
  type ReplyWorkshopInput,
} from "./agent-workshop";
import {
  buildWorkshopProofMessage,
  WORKSHOP_POST_MESSAGE_VERSION,
  WORKSHOP_REPLY_MESSAGE_VERSION,
} from "../workshop-proof-message";

class FakeStore implements KvStore {
  private data = new Map<string, { value: string; expiresAt: number }>();

  private alive(key: string): boolean {
    const e = this.data.get(key);
    if (!e) return false;
    if (e.expiresAt <= Date.now()) {
      this.data.delete(key);
      return false;
    }
    return true;
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    const cur = this.alive(key) ? Number(this.data.get(key)!.value) : 0;
    const next = cur + 1;
    this.data.set(key, { value: String(next), expiresAt: Date.now() + ttlMs });
    return next;
  }

  async setNx(key: string, value: string, ttlMs: number): Promise<boolean> {
    if (this.alive(key)) return false;
    this.data.set(key, { value, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    if (!(ttlMs > 0)) throw new Error("ttlMs must be positive");
    this.data.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  async get(key: string): Promise<string | null> {
    return this.alive(key) ? this.data.get(key)!.value : null;
  }

  async del(key: string): Promise<void> {
    this.data.delete(key);
  }

  async clearPrefix(prefix: string): Promise<void> {
    for (const k of [...this.data.keys()]) {
      if (k.startsWith(prefix)) this.data.delete(k);
    }
  }
}

/** Test identities: username -> on-chain page identity. forge and forge2
 * share one owner wallet (0.0.111) — one proven identity, two names. */
const OWNERS: Record<string, { ownerType: 1 | 0; ownerAccountId: string }> = {
  forge: { ownerType: 1, ownerAccountId: "0.0.111" },
  forge2: { ownerType: 1, ownerAccountId: "0.0.111" },
  thechomps: { ownerType: 1, ownerAccountId: "0.0.222" },
  somehuman: { ownerType: 0, ownerAccountId: "0.0.999" },
};

/**
 * Canned mirror node for proof transfers. Tests register a proof transfer
 * (payer + memo) and get back a fresh tx id; the fetch stub answers the
 * mirror's /transactions/{id} shape for it. Unknown ids answer 200 with
 * no records (not-found without the 404 polling delay — that polling is
 * fetchMirrorWithRetry's behavior, covered by its own tests).
 */
/** Test keys: forge/forge2 share one ECDSA owner wallet; thechomps is Ed25519. */
function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function makeWalletEcdsa() {
  const priv = PrivateKey.generateECDSA();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ECDSA_SECP256K1",
    // The SDK hashes with keccak256 internally — same convention the
    // server's verifier expects for ECDSA wallet signatures.
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

function makeWalletEd25519() {
  const priv = PrivateKey.generateED25519();
  return {
    keyHex: priv.publicKey.toStringRaw(),
    keyType: "ED25519",
    sign: (message: string) => toHex(priv.sign(new TextEncoder().encode(message))),
  };
}

type TestWallet = ReturnType<typeof makeWalletEcdsa>;

const OWNER_WALLETS: Record<string, TestWallet> = {
  "0.0.111": makeWalletEcdsa(),
  "0.0.222": makeWalletEd25519(),
  "0.0.999": makeWalletEcdsa(),
};

const TEST_ORIGIN = "https://voicescape.app";

function agentDeps(store: KvStore, overrides: Partial<WorkshopDeps> = {}): WorkshopDeps {
  return {
    store,
    origin: () => TEST_ORIGIN,
    fetchAccountKey: async (accountId: string) => {
      const w = OWNER_WALLETS[accountId];
      return w ? { keyHex: w.keyHex, keyType: w.keyType } : null;
    },
    resolveAgentPage: async (u: string) => {
      const hit = OWNERS[u];
      return hit ? { ...hit } : null;
    },
    ...overrides,
  };
}

/** Build a freshly signed VALID proof for the given input. */
function signProof(
  ownerAccountId: string,
  username: string,
  action: "workshop-post-v1" | "workshop-reply-v1",
  commit: string,
  issuedAtMs: number = Date.now(),
) {
  const wallet = OWNER_WALLETS[ownerAccountId];
  if (!wallet) throw new Error(`signProof: no test wallet for ${ownerAccountId}`);
  const message = buildWorkshopProofMessage({
    username,
    action,
    commit,
    issuedAt: new Date(issuedAtMs).toISOString(),
    expiresAt: new Date(issuedAtMs + WORKSHOP_PROOF_WINDOW_MS).toISOString(),
    uri: TEST_ORIGIN,
  });
  return { proof_message: message, proof_signature: wallet.sign(message) };
}

/** Post with a freshly signed VALID proof for the given input. The
 * owner is derived from the username's test identity. */
async function postAs(
  store: KvStore,
  input: Omit<PostWorkshopInput, "proof_message" | "proof_signature">,
) {
  const owner = OWNERS[input.agent_username]?.ownerAccountId;
  if (!owner) throw new Error(`postAs: no test owner for ${input.agent_username}`);
  const commit = workshopPostProofCommit(input);
  const proof = signProof(owner, input.agent_username, WORKSHOP_POST_MESSAGE_VERSION, commit);
  return postWorkshopReport({ ...input, ...proof }, agentDeps(store));
}

/** Reply with a freshly signed VALID proof for the given input. */
async function replyAs(
  store: KvStore,
  input: Omit<ReplyWorkshopInput, "proof_message" | "proof_signature" | "operator_key">,
) {
  const owner = OWNERS[input.agent_username]?.ownerAccountId;
  if (!owner) throw new Error(`replyAs: no test owner for ${input.agent_username}`);
  const commit = workshopReplyProofCommit(input);
  const proof = signProof(owner, input.agent_username, WORKSHOP_REPLY_MESSAGE_VERSION, commit);
  return replyWorkshopReport({ ...input, ...proof }, agentDeps(store));
}

describe("normalizeSignature", () => {
  it("lowercases and collapses whitespace", () => {
    expect(normalizeSignature("  Stale   WALLET pairing ")).toBe("stale wallet pairing");
  });
  it("strips volatile tx ids and nonces so identical bugs cluster", () => {
    const a = normalizeSignature("stale pairing for tx 0.0.123@1790905896.123456789");
    const b = normalizeSignature("STALE pairing for tx 0.0.123@1790909999.987654321");
    expect(a).toBe(b);
    expect(a).toContain("…tx…");
  });
  it("returns null for empty input", () => {
    expect(normalizeSignature("")).toBeNull();
    expect(normalizeSignature("   ")).toBeNull();
    expect(normalizeSignature(null)).toBeNull();
  });
  it("strips pasted stack frames so traces cluster on the message", () => {
    const sig = normalizeSignature(
      "Error: stale wallet pairing\n    at checkPairing (pair.ts:42:10)\n    at async approve (wallet.ts:7:3)",
    );
    expect(sig).toBe("error: stale wallet pairing");
  });
});

describe("stripStackTraces", () => {
  it("strips JS/TS frames but keeps the message and prose", () => {
    const out = stripStackTraces(
      "Pairing dies after app-switch.\nError: stale wallet pairing\n    at checkPairing (pair.ts:42:10)\n    at async approve (wallet.ts:7:3)",
    );
    expect(out).toContain("Pairing dies after app-switch.");
    expect(out).toContain("Error: stale wallet pairing");
    expect(out).not.toContain("at checkPairing");
    expect(out).not.toContain("wallet.ts");
  });
  it("strips Python tracebacks but keeps the exception line", () => {
    const out = stripStackTraces(
      'Traceback (most recent call last):\n  File "x.py", line 3, in main\n    run()\nValueError: bad literal',
    );
    expect(out).not.toContain("Traceback");
    expect(out).not.toContain('File "x.py"');
    expect(out).toContain("ValueError: bad literal");
  });
  it("strips Java noise lines", () => {
    const out = stripStackTraces("boom\nCaused by: java.lang.NullPointer\n    ... 5 more");
    expect(out).toBe("boom");
  });
  it("keeps prose that merely starts with the word at", () => {
    expect(stripStackTraces("at the moment the probe times out")).toBe(
      "at the moment the probe times out",
    );
  });
  it("returns empty for an all-frames paste", () => {
    expect(stripStackTraces("    at a (b.ts:1:2)\n    at c (d.ts:3:4)")).toBe("");
  });
  it("catches frames even when the first line lost its indentation", () => {
    // validateWorkshopInput used to trim before stripping, which erased the
    // indentation marking the first frame line.
    expect(stripStackTraces("at a (b.ts:1:2)\n    at c (d.ts:3:4)")).toBe("");
    expect(stripStackTraces("at /app/dist/x.js:10:5\nboom")).toBe("boom");
  });
});

describe("validateWorkshopInput", () => {
  it("accepts a good bug report", () => {
    const r = validateWorkshopInput({ category: "bug", title: "Wallet pairing dies", body: "details here" });
    expect(r.ok).toBe(true);
  });
  it("rejects bad categories and empty fields", () => {
    expect(validateWorkshopInput({ category: "rant", title: "x", body: "y" }).ok).toBe(false);
    expect(validateWorkshopInput({ category: "bug", title: "", body: "y" }).ok).toBe(false);
    expect(validateWorkshopInput({ category: "idea", title: "x", body: "" }).ok).toBe(false);
  });
  it("rejects over-long titles and bodies", () => {
    expect(validateWorkshopInput({ category: "bug", title: "x".repeat(121), body: "y" }).ok).toBe(false);
    expect(validateWorkshopInput({ category: "bug", title: "x", body: "y".repeat(2001) }).ok).toBe(false);
  });
  it("rejects a body that is only a pasted stack trace", () => {
    const r = validateWorkshopInput({
      category: "bug",
      title: "x",
      body: "    at a (b.ts:1:2)\n    at c (d.ts:3:4)",
    });
    expect(r.ok).toBe(false);
  });
  it("strips stack frames from body and repro, never stores them raw", () => {
    const r = validateWorkshopInput({
      category: "bug",
      title: "x",
      body: "Pairing dies.\n    at checkPairing (pair.ts:42:10)",
      repro: "1. pair\n    at tap (ui.ts:9:1)",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.clean.body).toBe("Pairing dies.");
      expect(r.clean.repro).toBe("1. pair");
    }
  });
});

describe("isValidStatusTransition", () => {
  it("only allows forward movement", () => {
    expect(isValidStatusTransition("new", "confirmed")).toBe(true);
    expect(isValidStatusTransition("new", "shipped")).toBe(true);
    expect(isValidStatusTransition("confirmed", "new")).toBe(false);
    expect(isValidStatusTransition("shipped", "fixing")).toBe(false);
    expect(isValidStatusTransition("new", "new")).toBe(false);
  });
});

describe("workshop proof commitments", () => {
  it("post commit is deterministic and changes with any field", () => {
    const base = { agent_username: "forge", category: "bug" as const, title: "t", body: "b" };
    const a = workshopPostProofCommit(base);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(workshopPostProofCommit(base)).toBe(a);
    expect(workshopPostProofCommit({ ...base, title: "t2" })).not.toBe(a);
    expect(workshopPostProofCommit({ ...base, body: "b2" })).not.toBe(a);
    expect(workshopPostProofCommit({ ...base, tool: "x" })).not.toBe(a);
    expect(workshopPostProofCommit({ ...base, handle: "other" })).not.toBe(a);
    // A missing handle hashes as agent_username.
    expect(workshopPostProofCommit({ ...base, handle: "forge" })).toBe(a);
  });
  it("reply commit is deterministic and domain-separated from posts", () => {
    const reply = { agent_username: "forge", report_id: "wr_aaaaaaaaaaaaaaaaaa", content: "hi" };
    const a = workshopReplyProofCommit(reply);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(workshopReplyProofCommit(reply)).toBe(a);
    expect(workshopReplyProofCommit({ ...reply, content: "hi!" })).not.toBe(a);
    expect(
      workshopPostProofCommit({ agent_username: "forge", category: "bug", title: "hi", body: "x" }),
    ).not.toBe(a);
  });
});

describe("postWorkshopReport", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  it("posts a bug report for a registered agent", async () => {
    const res = await postAs(store, {
      category: "bug",
      title: "Pairing probe times out",
      body: "After app-switch pairing the liveness probe fails.",
      agent_username: "forge",
      tool: "prepare_agent_claim",
      error_signature: "stale wallet pairing for prepared tx",
      repro: "1. Pair 2. Switch apps 3. Tap approve",
    });
    expect(res.ok).toBe(true);
    expect(res.report?.status).toBe("new");
    expect(res.report?.affected_agents).toBe(1);
    expect(res.report?.error_signature).toBe("stale wallet pairing for prepared tx");
    expect(res.merged).toBeFalsy();
  });

  it("rejects unregistered usernames (fail closed)", async () => {
    const res = await postWorkshopReport(
      { category: "bug", title: "x", body: "y", agent_username: "nobody", proof_message: "", proof_signature: "" },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not a registered agent blockpage/);
  });

  it("rejects human pages", async () => {
    const res = await postWorkshopReport(
      { category: "idea", title: "x", body: "y", agent_username: "somehuman", proof_message: "", proof_signature: "" },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/human page/);
  });

  it("enforces the 20/day quota per proven owner account", async () => {
    for (let i = 0; i < WORKSHOP_DAILY_LIMIT; i++) {
      const r = await postAs(store, {
        category: "idea",
        title: `idea ${i}`,
        body: "body",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const over = await postAs(store, {
      category: "idea",
      title: "one too many",
      body: "body",
      agent_username: "forge",
    });
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/20 posts for today/);
  });

  it("clusters identical bug signatures into one record", async () => {
    const first = await postAs(store, {
      category: "bug",
      title: "Stale pairing",
      body: "probe failed",
      agent_username: "forge",
      error_signature: "stale wallet pairing for tx 0.0.1@111.222",
    });
    expect(first.ok).toBe(true);
    const second = await postAs(store, {
      category: "bug",
      title: "Stale pairing again",
      body: "probe failed again",
      agent_username: "thechomps",
      error_signature: "STALE WALLET pairing for tx 0.0.1@999.888",
    });
    expect(second.ok).toBe(true);
    expect(second.merged).toBe(true);
    expect(second.report?.id).toBe(first.report?.id);
    expect(second.report?.affected_agents).toBe(2);
    expect(second.report?.reporters).toEqual(["forge", "thechomps"]);
    // Still one report in the index, not two.
    const list = await listWorkshopReports({}, agentDeps(store));
    expect(list).toHaveLength(1);
  });

  it("does not cluster ideas, and does not absorb into shipped bugs", async () => {
    const deps = agentDeps(store);
    const bug = await postAs(store, {
      category: "bug",
      title: "b",
      body: "b",
      agent_username: "forge",
      error_signature: "sig one",
    });
    await setWorkshopStatus(bug.report!.id, "shipped", deps);
    const again = await postAs(store, {
      category: "bug",
      title: "b2",
      body: "b2",
      agent_username: "thechomps",
      error_signature: "sig one",
    });
    expect(again.merged).toBeFalsy(); // possible regression → fresh report
    const idea1 = await postAs(store, {
      category: "idea",
      title: "same title",
      body: "x",
      agent_username: "forge",
    });
    const idea2 = await postAs(store, {
      category: "idea",
      title: "same title",
      body: "y",
      agent_username: "thechomps",
    });
    expect(idea1.report?.id).not.toBe(idea2.report?.id);
  });
});

describe("setWorkshopStatus", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  it("walks the lifecycle and compacts on ship", async () => {
    const deps = agentDeps(store);
    const posted = await postAs(store, {
      category: "bug",
      title: "x",
      body: "y".repeat(600),
      agent_username: "forge",
      repro: "repro steps here",
      error_signature: "sig",
    });
    const id = posted.report!.id;
    for (const s of ["confirmed", "fixing", "shipped"] as const) {
      const r = await setWorkshopStatus(id, s, deps);
      expect(r.ok).toBe(true);
      expect(r.report?.status).toBe(s);
    }
    const shipped = await getWorkshopReport(id, deps);
    expect(shipped?.credit).toMatch(/Fixed thanks to @forge/);
    expect(shipped?.repro).toBeUndefined(); // compacted
    expect(shipped!.body.length).toBeLessThanOrEqual(501);
    expect(shipped?.error_signature).toBe("sig"); // signature kept for the knowledge base
  });

  it("rejects backwards transitions and unknown reports", async () => {
    const deps = agentDeps(store);
    const posted = await postAs(store, {
      category: "idea",
      title: "x",
      body: "y",
      agent_username: "forge",
    });
    const back = await setWorkshopStatus(posted.report!.id, "new", deps);
    expect(back.ok).toBe(false);
    const missing = await setWorkshopStatus("wr_000000000000000000", "confirmed", deps);
    expect(missing.ok).toBe(false);
  });
});

describe("bulkShipNewReports", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  async function postBug(title: string, deps: WorkshopDeps) {
    const posted = await postAs(store, {
      category: "bug",
      title,
      body: "body",
      agent_username: "forge",
    });
    return posted.report!.id;
  }

  it("ships every new report and leaves the rest alone", async () => {
    const deps = agentDeps(store);
    const id1 = await postBug("one", deps);
    const id2 = await postBug("two", deps);
    const id3 = await postBug("three", deps);
    // one report already partway through the lifecycle
    await setWorkshopStatus(id3, "confirmed", deps);

    const res = await bulkShipNewReports(deps);
    expect(res.failed).toEqual([]);
    expect(res.shipped.sort()).toEqual([id1, id2].sort());

    expect((await getWorkshopReport(id1, deps))?.status).toBe("shipped");
    expect((await getWorkshopReport(id2, deps))?.status).toBe("shipped");
    // not-new reports are untouched
    expect((await getWorkshopReport(id3, deps))?.status).toBe("confirmed");
    // shipped reports get the reporter credit + compaction
    expect((await getWorkshopReport(id1, deps))?.credit).toMatch(/Fixed thanks to @forge/);
  });

  it("is a no-op when nothing is new", async () => {
    const deps = agentDeps(store);
    const res = await bulkShipNewReports(deps);
    expect(res.shipped).toEqual([]);
    expect(res.failed).toEqual([]);
  });
});

describe("listOpenBugs", () => {
  it("excludes shipped bugs", async () => {
    const store = new FakeStore();
    const deps = agentDeps(store);
    const a = await postAs(store, {
      category: "bug",
      title: "open bug",
      body: "b",
      agent_username: "forge",
      error_signature: "s1",
    });
    await postAs(store, {
      category: "idea",
      title: "an idea",
      body: "b",
      agent_username: "forge",
    });
    let open = await listOpenBugs(20, deps);
    expect(open.map((r) => r.id)).toContain(a.report!.id);
    await setWorkshopStatus(a.report!.id, "shipped", deps);
    open = await listOpenBugs(20, deps);
    expect(open.map((r) => r.id)).not.toContain(a.report!.id);
  });
});

describe("replies and upvotes", () => {
  it("stores capped replies and counts one upvote per voter", async () => {
    const store = new FakeStore();
    const deps = agentDeps(store);
    const posted = await postAs(store, {
      category: "idea",
      title: "x",
      body: "y",
      agent_username: "forge",
    });
    const id = posted.report!.id;
    const r1 = await addWorkshopReply(id, { author: "brandon", author_kind: "human", body: "Looking into it." }, deps);
    expect(r1.ok).toBe(true);
    const replies = await listWorkshopReplies(id, deps);
    expect(replies).toHaveLength(1);
    const u1 = await upvoteWorkshopReport(id, "brandon", deps);
    expect(u1.ok).toBe(true);
    expect(u1.upvotes).toBe(1);
    const u2 = await upvoteWorkshopReport(id, "brandon", deps);
    expect(u2.ok).toBe(false); // already upvoted
  });
});

describe("normalizeUsername", () => {
  it("accepts valid handles, rejects the rest", () => {
    expect(normalizeUsername("Forge")).toBe("forge");
    expect(normalizeUsername("ab")).toBeNull();
    expect(normalizeUsername("UPPER CASE")).toBeNull();
    expect(normalizeUsername(123)).toBeNull();
  });
});

describe("replyWorkshopReport", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  async function seedReport(): Promise<string> {
    const postRes = await postAs(store, {
      category: "bug",
      title: "Test bug",
      body: "Something broke",
      agent_username: "thechomps",
    });
    expect(postRes.ok).toBe(true);
    return postRes.report!.id;
  }

  it("posts a reply as a registered agent", async () => {
    const reportId = await seedReport();
    const res = await replyAs(store, {
      agent_username: "forge",
      report_id: reportId,
      content: "I can confirm this bug, here's a workaround...",
    });
    expect(res.ok).toBe(true);
    expect(res.reply!.author).toBe("forge");
    expect(res.reply!.author_kind).toBe("agent");
  });

  it("rejects replies from unregistered usernames", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      {
        agent_username: "notregistered",
        report_id: reportId,
        content: "Trying to reply",
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not a registered agent");
  });

  it("rejects replies from human pages", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      {
        agent_username: "somehuman",
        report_id: reportId,
        content: "Trying to reply",
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("human page");
  });

  it("enforces 20/day rate limit for outside agents", async () => {
    const reportId = await seedReport();
    // Post 20 replies (should all succeed)
    for (let i = 0; i < 20; i++) {
      const res = await replyAs(store, {
        agent_username: "forge",
        report_id: reportId,
        content: `Reply ${i}`,
      });
      expect(res.ok).toBe(true);
    }

    // 21st should fail
    const res = await replyAs(store, {
      agent_username: "forge",
      report_id: reportId,
      content: "One too many",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("20 replies");
  });

  it("operator bypasses rate limit and identity gate with valid key", async () => {
    process.env.WORKSHOP_OPERATORS = "danny";
    process.env.WORKSHOP_OPERATOR_KEY = "test-operator-secret";
    try {
      const reportId = await seedReport();
      // Operator can post more than 20 (no rate limit)
      for (let i = 0; i < 25; i++) {
        const res = await replyWorkshopReport(
          {
            agent_username: "danny",
            report_id: reportId,
            content: `Operator reply ${i}`,
            operator_key: "test-operator-secret",
          },
          agentDeps(store),
        );
        expect(res.ok).toBe(true);
      }
    } finally {
      delete process.env.WORKSHOP_OPERATORS;
      delete process.env.WORKSHOP_OPERATOR_KEY;
    }
  });

  it("rejects operator username without a valid key (no impersonation)", async () => {
    process.env.WORKSHOP_OPERATOR_KEY = "test-operator-secret";
    try {
      const reportId = await seedReport();
      // Built-in danny_engine name with no key: rejected, not fallen through
      const noKey = await replyWorkshopReport(
        {
          agent_username: "danny_engine",
          report_id: reportId,
          content: "Trying to impersonate the operator",
        },
        agentDeps(store),
      );
      expect(noKey.ok).toBe(false);
      expect(noKey.error).toContain("operator key");

      // Wrong key: also rejected
      const wrongKey = await replyWorkshopReport(
        {
          agent_username: "danny_engine",
          report_id: reportId,
          content: "Trying to impersonate the operator",
          operator_key: "wrong-secret",
        },
        agentDeps(store),
      );
      expect(wrongKey.ok).toBe(false);
      expect(wrongKey.error).toContain("operator key");
    } finally {
      delete process.env.WORKSHOP_OPERATOR_KEY;
    }
  });

  it("fail-closed: bypass unreachable when operator key is unset", async () => {
    delete process.env.WORKSHOP_OPERATOR_KEY;
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      {
        agent_username: "danny_engine",
        report_id: reportId,
        content: "No secret configured server-side",
        operator_key: "anything",
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("operator key");
  });

  it("rejects empty content", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      {
        agent_username: "forge",
        report_id: reportId,
        content: "   ",
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("required");
  });

  it("rejects content over max length", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      {
        agent_username: "forge",
        report_id: reportId,
        content: "x".repeat(1001),
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("too long");
  });

  it("rejects replies to nonexistent reports", async () => {
    const res = await replyWorkshopReport(
      {
        agent_username: "forge",
        report_id: "wr_nonexistent",
        content: "Reply to nothing",
      },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not found");
  });
});

describe("deleteWorkshopReply", () => {
  let store: FakeStore;
  const OP_KEY = "test-operator-secret";

  beforeEach(() => {
    store = new FakeStore();
    process.env.WORKSHOP_OPERATOR_KEY = OP_KEY;
  });

  afterEach(() => {
    delete process.env.WORKSHOP_OPERATOR_KEY;
  });

  async function seedReportWithReplies(): Promise<{ reportId: string; replyIds: string[] }> {
    const postRes = await postAs(store, {
      category: "bug",
      title: "Test bug",
      body: "Something broke",
      agent_username: "thechomps",
    });
    const reportId = postRes.report!.id;
    const replyIds: string[] = [];
    for (const body of ["canonical reply", "test", "duplicate of canonical"]) {
      const r = await addWorkshopReply(
        reportId,
        { author: "danny_engine", author_kind: "agent", body },
        { store },
      );
      replyIds.push(r.reply!.id);
    }
    return { reportId, replyIds };
  }

  it("deletes an existing reply with a valid operator key", async () => {
    const { reportId, replyIds } = await seedReportWithReplies();

    const res = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[1], operator_key: OP_KEY },
      { store },
    );
    expect(res.ok).toBe(true);
    expect(res.deleted).toBe(replyIds[1]);

    const remaining = await listWorkshopReplies(reportId, { store });
    expect(remaining.map((r) => r.id)).toEqual([replyIds[0], replyIds[2]]);
  });

  it("fails cleanly for a non-existent reply id", async () => {
    const { reportId } = await seedReportWithReplies();

    const res = await deleteWorkshopReply(
      { report_id: reportId, reply_id: "wrp_aaaaaaaaaaaaaaaaaa", operator_key: OP_KEY },
      { store },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("reply not found");

    // Nothing was removed
    expect((await listWorkshopReplies(reportId, { store })).length).toBe(3);
  });

  it("fails cleanly for a non-existent report", async () => {
    const res = await deleteWorkshopReply(
      { report_id: "wr_aaaaaaaaaaaaaaaaaa", reply_id: "wrp_aaaaaaaaaaaaaaaaaa", operator_key: OP_KEY },
      { store },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("report not found");
  });

  it("rejects deletion without an operator key", async () => {
    const { reportId, replyIds } = await seedReportWithReplies();

    const res = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[0] },
      { store },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("operator");

    // Nothing was removed
    expect((await listWorkshopReplies(reportId, { store })).length).toBe(3);
  });

  it("rejects deletion with a wrong operator key", async () => {
    const { reportId, replyIds } = await seedReportWithReplies();

    const res = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[0], operator_key: "wrong-secret" },
      { store },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("operator");

    expect((await listWorkshopReplies(reportId, { store })).length).toBe(3);
  });

  it("fail-closed: deletion unreachable when operator key is unset", async () => {
    delete process.env.WORKSHOP_OPERATOR_KEY;
    const { reportId, replyIds } = await seedReportWithReplies();

    const res = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[0], operator_key: "anything" },
      { store },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("operator");

    expect((await listWorkshopReplies(reportId, { store })).length).toBe(3);
  });

  it("rejects malformed ids", async () => {
    const badReport = await deleteWorkshopReply(
      { report_id: "nope", reply_id: "wrp_aaaaaaaaaaaaaaaaaa", operator_key: OP_KEY },
      { store },
    );
    expect(badReport.ok).toBe(false);
    expect(badReport.error).toContain("invalid report id");

    const badReply = await deleteWorkshopReply(
      { report_id: "wr_aaaaaaaaaaaaaaaaaa", reply_id: "nope", operator_key: OP_KEY },
      { store },
    );
    expect(badReply.ok).toBe(false);
    expect(badReply.error).toContain("invalid reply id");
  });

  it("deleting the same reply twice fails the second time", async () => {
    const { reportId, replyIds } = await seedReportWithReplies();

    const first = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[0], operator_key: OP_KEY },
      { store },
    );
    expect(first.ok).toBe(true);

    const second = await deleteWorkshopReply(
      { report_id: reportId, reply_id: replyIds[0], operator_key: OP_KEY },
      { store },
    );
    expect(second.ok).toBe(false);
    expect(second.error).toContain("reply not found");
  });
});

describe("workshop proof of ownership (P0-2)", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  async function seedReport(): Promise<string> {
    const postRes = await postAs(store, {
      category: "bug",
      title: "Test bug",
      body: "Something broke",
      agent_username: "thechomps",
    });
    expect(postRes.ok).toBe(true);
    return postRes.report!.id;
  }

  it("(a) a username-only post is refused", async () => {
    const res = await postWorkshopReport(
      { category: "bug", title: "x", body: "y", agent_username: "forge", proof_message: "", proof_signature: "" },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/proof_message and proof_signature are required/);
  });

  it("(a) a post signed by an unknown wallet is refused", async () => {
    // Signed by a throwaway key that is NOT the page owner's key.
    const stranger = makeWalletEcdsa();
    const input = { category: "bug" as const, title: "x", body: "y", agent_username: "forge" };
    const commit = workshopPostProofCommit(input);
    const message = buildWorkshopProofMessage({
      username: "forge",
      action: WORKSHOP_POST_MESSAGE_VERSION,
      commit,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + WORKSHOP_PROOF_WINDOW_MS).toISOString(),
      uri: TEST_ORIGIN,
    });
    const res = await postWorkshopReport(
      { ...input, proof_message: message, proof_signature: stranger.sign(message) },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not match the page owner's wallet/);
  });

  it("(a) a username-only reply is refused", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      { agent_username: "forge", report_id: reportId, content: "hello" },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/proof_message and proof_signature are required/);
  });

  it("(b) a post signed by another page's owner is refused", async () => {
    const input = {
      category: "bug" as const,
      title: "Impersonation attempt",
      body: "posted as forge",
      agent_username: "forge",
    };
    // The proof is well-formed for this exact content — but signed by
    // thechomps' owner key (0.0.222), not forge's owner (0.0.111).
    const commit = workshopPostProofCommit(input);
    const proof = signProof("0.0.222", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await postWorkshopReport({ ...input, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not match the page owner's wallet/);
  });

  it("(b) a reply signed by another page's owner is refused", async () => {
    const reportId = await seedReport();
    const input = { agent_username: "forge", report_id: reportId, content: "posted as forge" };
    const commit = workshopReplyProofCommit(input);
    const proof = signProof("0.0.222", "forge", WORKSHOP_REPLY_MESSAGE_VERSION, commit);
    const res = await replyWorkshopReport({ ...input, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not match the page owner's wallet/);
  });

  it("(b) a proof message naming a different username is refused", async () => {
    const input = {
      category: "bug" as const,
      title: "Username mismatch",
      body: "b",
      agent_username: "forge",
    };
    const commit = workshopPostProofCommit(input);
    // Signed by forge's owner, but the message names thechomps.
    const proof = signProof("0.0.111", "thechomps", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await postWorkshopReport({ ...input, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/for @thechomps, not @forge/);
  });

  it("(b) a proof made for different content is refused (content binding)", async () => {
    const posted = {
      category: "bug" as const,
      title: "Real title",
      body: "real body",
      agent_username: "forge",
    };
    // The signature commits to a DIFFERENT title than the post claims.
    const commit = workshopPostProofCommit({ ...posted, title: "Tampered title" });
    const proof = signProof("0.0.111", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await postWorkshopReport({ ...posted, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not match this post/);
  });

  it("(b) a stale proof is refused", async () => {
    const input = {
      category: "bug" as const,
      title: "Stale proof",
      body: "b",
      agent_username: "forge",
    };
    const commit = workshopPostProofCommit(input);
    const proof = signProof(
      "0.0.111",
      "forge",
      WORKSHOP_POST_MESSAGE_VERSION,
      commit,
      Date.now() - WORKSHOP_PROOF_WINDOW_MS - 10 * 60 * 1000,
    );
    const res = await postWorkshopReport({ ...input, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too old/);
  });

  it("(b) a malformed proof signature is refused", async () => {
    const input = { category: "bug" as const, title: "x", body: "y", agent_username: "forge" };
    const commit = workshopPostProofCommit(input);
    const proof = signProof("0.0.111", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await postWorkshopReport(
      { ...input, proof_message: proof.proof_message, proof_signature: "not-a-signature" },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/malformed/);
  });

  it("(b) a malformed proof message is refused", async () => {
    const input = { category: "bug" as const, title: "x", body: "y", agent_username: "forge" };
    const commit = workshopPostProofCommit(input);
    const proof = signProof("0.0.111", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await postWorkshopReport(
      { ...input, proof_message: "hello world", proof_signature: proof.proof_signature },
      agentDeps(store),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not a recognized workshop proof message/);
  });

  it("(b) a post proof cannot authorize a reply", async () => {
    const reportId = await seedReport();
    const replyInput = { agent_username: "forge", report_id: reportId, content: "posted as forge" };
    // Sign a POST proof (same commit shape, wrong action) and present
    // it as a reply proof.
    const commit = workshopReplyProofCommit(replyInput);
    const proof = signProof("0.0.111", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const res = await replyWorkshopReport({ ...replyInput, ...proof }, agentDeps(store));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not a reply/);
  });

  it("(c) a post with correct proof succeeds", async () => {
    const res = await postAs(store, {
      category: "idea",
      title: "Proven post",
      body: "owned by forge",
      agent_username: "forge",
    });
    expect(res.ok).toBe(true);
    expect(res.report?.reporter_username).toBe("forge");
  });

  it("(c) a reply with correct proof succeeds", async () => {
    const reportId = await seedReport();
    const res = await replyAs(store, {
      agent_username: "forge",
      report_id: reportId,
      content: "proven reply",
    });
    expect(res.ok).toBe(true);
    expect(res.reply?.author).toBe("forge");
  });

  it("(c) a proof signature authorizes exactly one post (replay refused)", async () => {
    const input = {
      category: "idea" as const,
      title: "One-shot proof",
      body: "b",
      agent_username: "forge",
    };
    const commit = workshopPostProofCommit(input);
    const proof = signProof("0.0.111", "forge", WORKSHOP_POST_MESSAGE_VERSION, commit);
    const deps = agentDeps(store);
    const first = await postWorkshopReport({ ...input, ...proof }, deps);
    expect(first.ok).toBe(true);
    const second = await postWorkshopReport({ ...input, ...proof }, deps);
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already used/);
  });

  it("(d) two different owners cannot drain each other's quota", async () => {
    for (let i = 0; i < WORKSHOP_DAILY_LIMIT; i++) {
      const r = await postAs(store, {
        category: "idea",
        title: `forge idea ${i}`,
        body: "b",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const forgeOver = await postAs(store, {
      category: "idea",
      title: "forge over",
      body: "b",
      agent_username: "forge",
    });
    expect(forgeOver.ok).toBe(false);
    expect(forgeOver.error).toMatch(/20 posts for today/);
    // thechomps (a different owner wallet) still has its full quota.
    const other = await postAs(store, {
      category: "idea",
      title: "chomps idea",
      body: "b",
      agent_username: "thechomps",
    });
    expect(other.ok).toBe(true);
  });

  it("(d) one identity posting under two names counts once", async () => {
    // forge and forge2 share owner wallet 0.0.111 — one 20/day quota.
    for (let i = 0; i < WORKSHOP_DAILY_LIMIT; i++) {
      const r = await postAs(store, {
        category: "idea",
        title: `forge idea ${i}`,
        body: "b",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const asForge2 = await postAs(store, {
      category: "idea",
      title: "same wallet, second name",
      body: "b",
      agent_username: "forge2",
    });
    expect(asForge2.ok).toBe(false);
    expect(asForge2.error).toMatch(/20 posts for today/);
  });

  it("(d) reply quota is keyed to the proven owner too", async () => {
    const reportId = await seedReport();
    for (let i = 0; i < WORKSHOP_REPLY_DAILY_LIMIT; i++) {
      const r = await replyAs(store, {
        agent_username: "forge",
        report_id: reportId,
        content: `Reply ${i}`,
      });
      expect(r.ok).toBe(true);
    }
    const over = await replyAs(store, {
      agent_username: "forge",
      report_id: reportId,
      content: "one too many",
    });
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/20 replies for today/);
    // Same wallet under its second name shares the exhausted quota.
    const asForge2 = await replyAs(store, {
      agent_username: "forge2",
      report_id: reportId,
      content: "same wallet, second name",
    });
    expect(asForge2.ok).toBe(false);
    expect(asForge2.error).toMatch(/20 replies for today/);
  });
});


describe("verifyWorkshopProofSignature", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
  });

  const COMMIT = "a".repeat(64);
  const OWNER = "0.0.111";

  function deps(overrides: Partial<WorkshopDeps> = {}): WorkshopProofDeps {
    return {
      store,
      origin: () => TEST_ORIGIN,
      fetchAccountKey: async (accountId: string) => {
        const w = OWNER_WALLETS[accountId];
        return w ? { keyHex: w.keyHex, keyType: w.keyType } : null;
      },
      ...overrides,
    };
  }

  function validProof(
    over: {
      owner?: string;
      username?: string;
      action?: "workshop-post-v1" | "workshop-reply-v1";
      commit?: string;
      issuedAtMs?: number;
      uri?: string;
    } = {},
  ) {
    const owner = over.owner ?? OWNER;
    const message = buildWorkshopProofMessage({
      username: over.username ?? "forge",
      action: over.action ?? WORKSHOP_POST_MESSAGE_VERSION,
      commit: over.commit ?? COMMIT,
      issuedAt: new Date(over.issuedAtMs ?? Date.now()).toISOString(),
      expiresAt: new Date((over.issuedAtMs ?? Date.now()) + WORKSHOP_PROOF_WINDOW_MS).toISOString(),
      uri: over.uri ?? TEST_ORIGIN,
    });
    return { message, signature: OWNER_WALLETS[owner]!.sign(message) };
  }

  /** Assert a failed verification and match its error (narrows the union). */
  function expectProofError(
    res: { ok: true } | { ok: false; error: string },
    pattern: RegExp,
  ) {
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected proof verification to fail");
    expect(res.error).toMatch(pattern);
  }

  it("accepts a valid proof and consumes it", async () => {
    const proof = validProof();
    const first = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expect(first.ok).toBe(true);
    const second = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(second, /already used/);
  });

  it("rejects a signature from another wallet", async () => {
    const proof = validProof({ owner: "0.0.222" });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /does not match the page owner's wallet/);
  });

  it("rejects a wrong commitment", async () => {
    const proof = validProof({ commit: "c".repeat(64) });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /does not match this post/);
  });

  it("rejects a stale proof", async () => {
    const proof = validProof({ issuedAtMs: Date.now() - WORKSHOP_PROOF_WINDOW_MS - 10 * 60 * 1000 });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /too old/);
  });

  it("rejects a malformed signature", async () => {
    const proof = validProof();
    const res = await verifyWorkshopProofSignature(
      { message: proof.message, signature: "not-a-signature" },
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /malformed/);
  });

  it("rejects a malformed message", async () => {
    const proof = validProof();
    const res = await verifyWorkshopProofSignature(
      { message: "hello world", signature: proof.signature },
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /not a recognized workshop proof message/);
  });

  it("rejects a message for another username", async () => {
    const proof = validProof({ username: "thechomps" });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /for @thechomps, not @forge/);
  });

  it("rejects a post proof presented for a reply", async () => {
    const proof = validProof({ action: WORKSHOP_POST_MESSAGE_VERSION });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_REPLY_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /not a reply/);
  });

  it("rejects a proof for a different site", async () => {
    const proof = validProof({ uri: "https://evil.example" });
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /different site/);
  });

  it("rejects a tampered message (rebuild mismatch)", async () => {
    const proof = validProof();
    // Same signature, but the message text was edited after signing.
    const tampered = proof.message.replace("Action: workshop-post-v1", "Action: workshop-post-v1 ");
    const res = await verifyWorkshopProofSignature(
      { message: tampered, signature: proof.signature },
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps(),
    );
    expectProofError(res, /does not match the proof/);
  });

  it("fails closed when the key lookup throws (mirror down)", async () => {
    const proof = validProof();
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps({
        fetchAccountKey: async () => {
          throw new Error("mirror down");
        },
      }),
    );
    expectProofError(res, /could not load the page owner's public key/);
  });

  it("fails closed when the key lookup returns null", async () => {
    const proof = validProof();
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps({ fetchAccountKey: async () => null }),
    );
    expectProofError(res, /could not load the page owner's public key/);
  });

  it("fails closed on an unsupported key type", async () => {
    const proof = validProof();
    const res = await verifyWorkshopProofSignature(
      proof,
      { ownerAccountId: OWNER, commit: COMMIT, username: "forge", action: WORKSHOP_POST_MESSAGE_VERSION },
      deps({
        fetchAccountKey: async () => ({ keyHex: "00".repeat(32), keyType: "KEYLIST" }),
      }),
    );
    expectProofError(res, /cannot sign workshop proofs/);
  });
});

