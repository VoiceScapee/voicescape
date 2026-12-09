/**
 * Tests for the Agent Workshop core (lib/server/agent-workshop.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 * The on-chain agent check is injected (no RPC in tests). The mirror-node
 * proof check runs against a canned MockMirror (no network) — the real
 * verifier code paths are exercised, only the transport is faked.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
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
  verifyWorkshopProofTx,
  WORKSHOP_PROOF_WINDOW_MS,
  WORKSHOP_DAILY_LIMIT,
  WORKSHOP_REPLY_DAILY_LIMIT,
  type WorkshopDeps,
  type PostWorkshopInput,
  type ReplyWorkshopInput,
} from "./agent-workshop";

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
class MockMirror {
  private txs = new Map<
    string,
    { payer: string; memo: string; result: string; name: string; consensusMs: number }
  >();
  private counter = 0;

  registerProof(
    payer: string,
    memo: string,
    opts: { result?: string; name?: string; consensusMs?: number } = {},
  ): string {
    this.counter += 1;
    const nowSec = Math.floor(Date.now() / 1000);
    const nanos = String(this.counter).padStart(9, "0");
    const dash = `${payer}-${nowSec}-${nanos}`;
    this.txs.set(dash, {
      payer,
      memo,
      result: opts.result ?? "SUCCESS",
      name: opts.name ?? "CRYPTOTRANSFER",
      consensusMs: opts.consensusMs ?? Date.now(),
    });
    return `${payer}@${nowSec}.${nanos}`;
  }

  fetchFn = (async (url: string): Promise<Response> => {
    const m = /\/transactions\/([^/?]+)/.exec(url);
    const dash = m ? decodeURIComponent(m[1]) : "";
    const rec = this.txs.get(dash);
    if (!rec) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ transactions: [] }),
      } as unknown as Response;
    }
    const sec = Math.floor(rec.consensusMs / 1000);
    const nanos = `${String(rec.consensusMs % 1000).padStart(3, "0")}000000`;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        transactions: [
          {
            transaction_id: dash,
            name: rec.name,
            result: rec.result,
            nonce: 0,
            consensus_timestamp: `${sec}.${nanos}`,
            memo_base64: Buffer.from(rec.memo, "utf8").toString("base64"),
            transfers: [{ account: rec.payer, amount: -1000 }],
          },
        ],
      }),
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

function agentDeps(store: KvStore, mirror: MockMirror = new MockMirror()): WorkshopDeps {
  return {
    store,
    fetchFn: mirror.fetchFn,
    resolveAgentPage: async (u: string) => {
      const hit = OWNERS[u];
      return hit ? { ...hit } : null;
    },
  };
}

/** Post with a freshly registered VALID proof for the given input. The
 * owner is derived from the username's test identity. */
async function postAs(
  mirror: MockMirror,
  store: KvStore,
  input: Omit<PostWorkshopInput, "proof_tx_id">,
) {
  const owner = OWNERS[input.agent_username]?.ownerAccountId;
  if (!owner) throw new Error(`postAs: no test owner for ${input.agent_username}`);
  const commit = workshopPostProofCommit(input);
  const proof_tx_id = mirror.registerProof(owner, `VSWORKSHOP ${owner} ${commit}`);
  return postWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
}

/** Reply with a freshly registered VALID proof for the given input. */
async function replyAs(
  mirror: MockMirror,
  store: KvStore,
  input: Omit<ReplyWorkshopInput, "proof_tx_id" | "operator_key">,
) {
  const owner = OWNERS[input.agent_username]?.ownerAccountId;
  if (!owner) throw new Error(`replyAs: no test owner for ${input.agent_username}`);
  const commit = workshopReplyProofCommit(input);
  const proof_tx_id = mirror.registerProof(owner, `VSWORKSHOP ${owner} ${commit}`);
  return replyWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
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
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  it("posts a bug report for a registered agent", async () => {
    const res = await postAs(mirror, store, {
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
      { category: "bug", title: "x", body: "y", agent_username: "nobody", proof_tx_id: "" },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not a registered agent blockpage/);
  });

  it("rejects human pages", async () => {
    const res = await postWorkshopReport(
      { category: "idea", title: "x", body: "y", agent_username: "somehuman", proof_tx_id: "" },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/human page/);
  });

  it("enforces the 20/day quota per proven owner account", async () => {
    for (let i = 0; i < WORKSHOP_DAILY_LIMIT; i++) {
      const r = await postAs(mirror, store, {
        category: "idea",
        title: `idea ${i}`,
        body: "body",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const over = await postAs(mirror, store, {
      category: "idea",
      title: "one too many",
      body: "body",
      agent_username: "forge",
    });
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/20 posts for today/);
  });

  it("clusters identical bug signatures into one record", async () => {
    const first = await postAs(mirror, store, {
      category: "bug",
      title: "Stale pairing",
      body: "probe failed",
      agent_username: "forge",
      error_signature: "stale wallet pairing for tx 0.0.1@111.222",
    });
    expect(first.ok).toBe(true);
    const second = await postAs(mirror, store, {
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
    const list = await listWorkshopReports({}, agentDeps(store, mirror));
    expect(list).toHaveLength(1);
  });

  it("does not cluster ideas, and does not absorb into shipped bugs", async () => {
    const deps = agentDeps(store, mirror);
    const bug = await postAs(mirror, store, {
      category: "bug",
      title: "b",
      body: "b",
      agent_username: "forge",
      error_signature: "sig one",
    });
    await setWorkshopStatus(bug.report!.id, "shipped", deps);
    const again = await postAs(mirror, store, {
      category: "bug",
      title: "b2",
      body: "b2",
      agent_username: "thechomps",
      error_signature: "sig one",
    });
    expect(again.merged).toBeFalsy(); // possible regression → fresh report
    const idea1 = await postAs(mirror, store, {
      category: "idea",
      title: "same title",
      body: "x",
      agent_username: "forge",
    });
    const idea2 = await postAs(mirror, store, {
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
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  it("walks the lifecycle and compacts on ship", async () => {
    const deps = agentDeps(store, mirror);
    const posted = await postAs(mirror, store, {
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
    const deps = agentDeps(store, mirror);
    const posted = await postAs(mirror, store, {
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
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  async function postBug(title: string, deps: WorkshopDeps) {
    const posted = await postAs(mirror, store, {
      category: "bug",
      title,
      body: "body",
      agent_username: "forge",
    });
    return posted.report!.id;
  }

  it("ships every new report and leaves the rest alone", async () => {
    const deps = agentDeps(store, mirror);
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
    const deps = agentDeps(store, mirror);
    const res = await bulkShipNewReports(deps);
    expect(res.shipped).toEqual([]);
    expect(res.failed).toEqual([]);
  });
});

describe("listOpenBugs", () => {
  it("excludes shipped bugs", async () => {
    const store = new FakeStore();
    const mirror = new MockMirror();
    const deps = agentDeps(store, mirror);
    const a = await postAs(mirror, store, {
      category: "bug",
      title: "open bug",
      body: "b",
      agent_username: "forge",
      error_signature: "s1",
    });
    await postAs(mirror, store, {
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
    const mirror = new MockMirror();
    const deps = agentDeps(store, mirror);
    const posted = await postAs(mirror, store, {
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
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  async function seedReport(): Promise<string> {
    const postRes = await postAs(mirror, store, {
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
    const res = await replyAs(mirror, store, {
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
      agentDeps(store, mirror),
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
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("human page");
  });

  it("enforces 20/day rate limit for outside agents", async () => {
    const reportId = await seedReport();
    // Post 20 replies (should all succeed)
    for (let i = 0; i < 20; i++) {
      const res = await replyAs(mirror, store, {
        agent_username: "forge",
        report_id: reportId,
        content: `Reply ${i}`,
      });
      expect(res.ok).toBe(true);
    }

    // 21st should fail
    const res = await replyAs(mirror, store, {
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
          agentDeps(store, mirror),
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
        agentDeps(store, mirror),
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
        agentDeps(store, mirror),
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
      agentDeps(store, mirror),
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
      agentDeps(store, mirror),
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
      agentDeps(store, mirror),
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
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not found");
  });
});

describe("deleteWorkshopReply", () => {
  let store: FakeStore;
  let mirror: MockMirror;
  const OP_KEY = "test-operator-secret";

  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
    process.env.WORKSHOP_OPERATOR_KEY = OP_KEY;
  });

  afterEach(() => {
    delete process.env.WORKSHOP_OPERATOR_KEY;
  });

  async function seedReportWithReplies(): Promise<{ reportId: string; replyIds: string[] }> {
    const postRes = await postAs(mirror, store, {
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
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  async function seedReport(): Promise<string> {
    const postRes = await postAs(mirror, store, {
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
      { category: "bug", title: "x", body: "y", agent_username: "forge", proof_tx_id: "" },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/proof_tx_id is required/);
  });

  it("(a) a post with an unknown proof tx is refused", async () => {
    const res = await postWorkshopReport(
      {
        category: "bug",
        title: "x",
        body: "y",
        agent_username: "forge",
        proof_tx_id: "0.0.111@1700000000.000000000",
      },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not found/);
  });

  it("(a) a username-only reply is refused", async () => {
    const reportId = await seedReport();
    const res = await replyWorkshopReport(
      { agent_username: "forge", report_id: reportId, content: "hello" },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/proof_tx_id is required/);
  });

  it("(b) a post with proof paid by another page's owner is refused", async () => {
    const input = {
      category: "bug" as const,
      title: "Impersonation attempt",
      body: "posted as forge",
      agent_username: "forge",
    };
    // The proof is well-formed for this exact content — but paid by
    // thechomps' owner (0.0.222), not forge's owner (0.0.111).
    const commit = workshopPostProofCommit(input);
    const proof_tx_id = mirror.registerProof("0.0.222", `VSWORKSHOP 0.0.222 ${commit}`);
    const res = await postWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not by the owner of this page/);
  });

  it("(b) a reply with proof paid by another page's owner is refused", async () => {
    const reportId = await seedReport();
    const input = { agent_username: "forge", report_id: reportId, content: "posted as forge" };
    const commit = workshopReplyProofCommit(input);
    const proof_tx_id = mirror.registerProof("0.0.222", `VSWORKSHOP 0.0.222 ${commit}`);
    const res = await replyWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not by the owner of this page/);
  });

  it("(b) a proof whose memo names a different account is refused", async () => {
    const input = {
      category: "bug" as const,
      title: "Memo mismatch",
      body: "b",
      agent_username: "forge",
    };
    const commit = workshopPostProofCommit(input);
    // Paid by forge's owner, but the memo names someone else.
    const proof_tx_id = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.999 ${commit}`);
    const res = await postWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/memo names a different account/);
  });

  it("(b) a proof made for different content is refused (content binding)", async () => {
    const posted = {
      category: "bug" as const,
      title: "Real title",
      body: "real body",
      agent_username: "forge",
    };
    // The transfer commits to a DIFFERENT title than the post claims.
    const commit = workshopPostProofCommit({ ...posted, title: "Tampered title" });
    const proof_tx_id = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${commit}`);
    const res = await postWorkshopReport({ ...posted, proof_tx_id }, agentDeps(store, mirror));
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
    const proof_tx_id = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${commit}`, {
      consensusMs: Date.now() - WORKSHOP_PROOF_WINDOW_MS - 10 * 60 * 1000,
    });
    const res = await postWorkshopReport({ ...input, proof_tx_id }, agentDeps(store, mirror));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too old/);
  });

  it("(b) a malformed proof tx id is refused", async () => {
    const res = await postWorkshopReport(
      {
        category: "bug",
        title: "x",
        body: "y",
        agent_username: "forge",
        proof_tx_id: "not-a-tx-id",
      },
      agentDeps(store, mirror),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/malformed/);
  });

  it("(c) a post with correct proof succeeds", async () => {
    const res = await postAs(mirror, store, {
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
    const res = await replyAs(mirror, store, {
      agent_username: "forge",
      report_id: reportId,
      content: "proven reply",
    });
    expect(res.ok).toBe(true);
    expect(res.reply?.author).toBe("forge");
  });

  it("(c) a proof tx authorizes exactly one post (replay refused)", async () => {
    const input = {
      category: "idea" as const,
      title: "One-shot proof",
      body: "b",
      agent_username: "forge",
    };
    const commit = workshopPostProofCommit(input);
    const proof_tx_id = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${commit}`);
    const deps = agentDeps(store, mirror);
    const first = await postWorkshopReport({ ...input, proof_tx_id }, deps);
    expect(first.ok).toBe(true);
    const second = await postWorkshopReport({ ...input, proof_tx_id }, deps);
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already used/);
  });

  it("(d) two different owners cannot drain each other's quota", async () => {
    for (let i = 0; i < WORKSHOP_DAILY_LIMIT; i++) {
      const r = await postAs(mirror, store, {
        category: "idea",
        title: `forge idea ${i}`,
        body: "b",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const forgeOver = await postAs(mirror, store, {
      category: "idea",
      title: "forge over",
      body: "b",
      agent_username: "forge",
    });
    expect(forgeOver.ok).toBe(false);
    expect(forgeOver.error).toMatch(/20 posts for today/);
    // thechomps (a different owner wallet) still has its full quota.
    const other = await postAs(mirror, store, {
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
      const r = await postAs(mirror, store, {
        category: "idea",
        title: `forge idea ${i}`,
        body: "b",
        agent_username: "forge",
      });
      expect(r.ok).toBe(true);
    }
    const asForge2 = await postAs(mirror, store, {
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
      const r = await replyAs(mirror, store, {
        agent_username: "forge",
        report_id: reportId,
        content: `Reply ${i}`,
      });
      expect(r.ok).toBe(true);
    }
    const over = await replyAs(mirror, store, {
      agent_username: "forge",
      report_id: reportId,
      content: "one too many",
    });
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/20 replies for today/);
    // Same wallet under its second name shares the exhausted quota.
    const asForge2 = await replyAs(mirror, store, {
      agent_username: "forge2",
      report_id: reportId,
      content: "same wallet, second name",
    });
    expect(asForge2.ok).toBe(false);
    expect(asForge2.error).toMatch(/20 replies for today/);
  });
});

describe("verifyWorkshopProofTx", () => {
  let store: FakeStore;
  let mirror: MockMirror;
  beforeEach(() => {
    store = new FakeStore();
    mirror = new MockMirror();
  });

  const deps = () => ({ store, fetchFn: mirror.fetchFn });
  const COMMIT = "a".repeat(64);

  /** Assert a failed verification and match its error (narrows the union). */
  function expectProofError(
    res: { ok: true } | { ok: false; error: string },
    pattern: RegExp,
  ) {
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected proof verification to fail");
    expect(res.error).toMatch(pattern);
  }

  it("accepts a well-formed proof and consumes it", async () => {
    const txId = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${COMMIT}`);
    const first = await verifyWorkshopProofTx(txId, "0.0.111", COMMIT, deps());
    expect(first.ok).toBe(true);
    const second = await verifyWorkshopProofTx(txId, "0.0.111", COMMIT, deps());
    expectProofError(second, /already used/);
  });

  it("accepts the dash form of the tx id", async () => {
    const atForm = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${COMMIT}`);
    // Dash form: only the time part's dot becomes a dash (same split as
    // toMirrorTxId — a naive .replace(".", "-") would hit "0.0.111").
    const [payer, time] = atForm.split("@");
    const dashForm = `${payer}-${time.replace(".", "-")}`;
    const res = await verifyWorkshopProofTx(dashForm, "0.0.111", COMMIT, deps());
    expect(res.ok).toBe(true);
  });

  it("rejects a non-transfer record", async () => {
    const txId = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${COMMIT}`, {
      name: "CONSENSUSSUBMITMESSAGE",
    });
    const res = await verifyWorkshopProofTx(txId, "0.0.111", COMMIT, deps());
    expectProofError(res, /not a crypto transfer/);
  });

  it("rejects a failed transfer", async () => {
    const txId = mirror.registerProof("0.0.111", `VSWORKSHOP 0.0.111 ${COMMIT}`, {
      result: "CONTRACT_REVERT_EXECUTED",
    });
    const res = await verifyWorkshopProofTx(txId, "0.0.111", COMMIT, deps());
    expectProofError(res, /did not succeed/);
  });

  it("rejects a memo with the wrong shape", async () => {
    const txId = mirror.registerProof("0.0.111", "hello world");
    const res = await verifyWorkshopProofTx(txId, "0.0.111", COMMIT, deps());
    expectProofError(res, /memo must be exactly/);
  });

  it("fails closed when the mirror is unreachable", async () => {
    const throwingFetch = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const res = await verifyWorkshopProofTx(
      "0.0.111@1700000000.000000000",
      "0.0.111",
      COMMIT,
      { store, fetchFn: throwingFetch },
    );
    expectProofError(res, /could not reach the mirror node/);
  }, 30000);
});
