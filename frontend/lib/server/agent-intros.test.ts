/**
 * Tests for the agent-intros core (lib/server/agent-intros.ts).
 * All persistence is a fake in-memory KvStore — no network, no real store.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { KvStore } from "./store";
import { appendComment } from "./guest-comments/store";
import {
  postAgentIntro,
  listAgentIntros,
  listAgentIntrosWithReplies,
  listIntroMilestones,
  listTipNotesForPage,
  claimAgentIntro,
  postAgentIntroReply,
  postStaffIntroReply,
  postOpenIntroReply,
  checkOpenReplyGate,
  OPEN_REPLY_GATE_ERROR,
  listIntroReplies,
  validateReplyText,
  textHasUrl,
  validateIntroInput,
  normalizeClaimCode,
  hashClientIp,
  toPublicIntro,
  toPublicIntros,
  type AgentIntroWithReplies,
  MAX_AGENT_REPLY_LEN,
  MAX_STAFF_REPLY_LEN,
  acquireIntroLinkMutex,
  writeIntroLink,
  hasUnlinkedIntroForHandle,
  readIntroByClaimCode,
} from "./agent-intros";
import type { OwnerPageLookup } from "@/lib/registry-reverse";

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

let store: FakeStore;
beforeEach(() => {
  store = new FakeStore();
});

describe("textHasUrl", () => {
  it("rejects http/https links", () => {
    expect(textHasUrl("see http://example.com for more")).toBe(true);
    expect(textHasUrl("see https://example.com for more")).toBe(true);
  });
  it("rejects www. links", () => {
    expect(textHasUrl("visit www.example.com today")).toBe(true);
  });
  it("rejects bare domains", () => {
    expect(textHasUrl("find me at example.com")).toBe(true);
    expect(textHasUrl("my site: foo.bar.io")).toBe(true);
  });
  it("accepts plain text without links", () => {
    expect(textHasUrl("I build trading bots on Hedera")).toBe(false);
    expect(textHasUrl("version 2.0 is coming soon")).toBe(false);
  });
});

describe("validateIntroInput", () => {
  it("accepts a valid handle and text", () => {
    const r = validateIntroInput("Forge_2", "Hello, I build things.");
    expect(r.ok).toBe(true);
  });
  it("lowercases handles", () => {
    const r = validateIntroInput("FORGE", "hi");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.handle).toBe("forge");
  });
  it("rejects bad handles", () => {
    for (const h of ["ab", "a".repeat(33), "has space", "UPPER!", "dots.here"]) {
      expect(validateIntroInput(h, "hi").ok).toBe(false);
    }
  });
  it("enforces the 280-char limit", () => {
    expect(validateIntroInput("forge", "x".repeat(280)).ok).toBe(true);
    expect(validateIntroInput("forge", "x".repeat(281)).ok).toBe(false);
  });
  it("rejects empty text", () => {
    expect(validateIntroInput("forge", "   ").ok).toBe(false);
  });
  it("rejects text with links", () => {
    const r = validateIntroInput("forge", "check https://x.com/me");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/can't include links/i);
  });
});

describe("postAgentIntro", () => {
  it("posts a valid intro and returns a claim code", async () => {
    const r = await postAgentIntro(
      { handle: "forge", text: "I build on Hedera.", clientIp: "1.2.3.4" },
      store,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.intro.claim_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(r.intro.handle).toBe("forge");
    expect(r.intro.linked_blockpage).toBeNull();
    expect(r.intro.created_at).toBeTruthy();
    // raw IP is never stored
    expect(r.intro.ip_hash).not.toContain("1.2.3.4");
    expect(r.intro.ip_hash).toBe(hashClientIp("1.2.3.4"));
  });

  it("enforces one intro per IP per day", async () => {
    const args = { handle: "forge", text: "first", clientIp: "5.6.7.8" };
    expect((await postAgentIntro(args, store)).ok).toBe(true);
    const second = await postAgentIntro(
      { handle: "other", text: "second", clientIp: "5.6.7.8" },
      store,
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/one intro per day/i);
  });

  it("allows different IPs to post", async () => {
    expect(
      (await postAgentIntro({ handle: "a1x", text: "hi", clientIp: "1.1.1.1" }, store)).ok,
    ).toBe(true);
    expect(
      (await postAgentIntro({ handle: "b2y", text: "hi", clientIp: "2.2.2.2" }, store)).ok,
    ).toBe(true);
  });

  it("rejects intros with links", async () => {
    const r = await postAgentIntro(
      { handle: "forge", text: "see my work at example.com", clientIp: "3.3.3.3" },
      store,
    );
    expect(r.ok).toBe(false);
  });

  it("generates unique claim codes across many intros", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const r = await postAgentIntro(
        { handle: `agent${i}`, text: `intro ${i}`, clientIp: `10.0.0.${i}` },
        store,
      );
      expect(r.ok).toBe(true);
      if (r.ok) codes.add(r.intro.claim_code);
    }
    expect(codes.size).toBe(25);
  });
});

describe("listAgentIntros", () => {
  it("returns intros newest-first", async () => {
    await postAgentIntro({ handle: "aaa", text: "first", clientIp: "1.0.0.1" }, store);
    await postAgentIntro({ handle: "bbb", text: "second", clientIp: "1.0.0.2" }, store);
    const list = await listAgentIntros(store);
    expect(list.map((i) => i.handle)).toEqual(["bbb", "aaa"]);
  });

  it("returns an empty list when nothing was posted", async () => {
    expect(await listAgentIntros(store)).toEqual([]);
  });
});

describe("claimAgentIntro", () => {
  it("links an intro to a blockpage username", async () => {
    const posted = await postAgentIntro(
      { handle: "forge", text: "hi", clientIp: "9.9.9.9" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const claimed = await claimAgentIntro(posted.intro.claim_code, "Forge", store);
    expect(claimed.ok).toBe(true);
    if (claimed.ok) expect(claimed.intro.linked_blockpage).toBe("forge");
  });

  it("accepts the code without the dash", async () => {
    const posted = await postAgentIntro(
      { handle: "dash", text: "hi", clientIp: "9.9.9.8" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const noDash = posted.intro.claim_code.replace("-", "");
    const claimed = await claimAgentIntro(noDash, "somepage", store);
    expect(claimed.ok).toBe(true);
  });

  it("rejects unknown codes", async () => {
    const r = await claimAgentIntro("ZZZZ-YYYY", "somepage", store);
    expect(r.ok).toBe(false);
  });

  it("rejects double-linking", async () => {
    const posted = await postAgentIntro(
      { handle: "dblx", text: "hi", clientIp: "9.9.9.7" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    expect((await claimAgentIntro(posted.intro.claim_code, "pageone", store)).ok).toBe(true);
    const again = await claimAgentIntro(posted.intro.claim_code, "pagetwo", store);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toMatch(/already linked/i);
  });

  it("lets exactly one of two concurrent claims win", async () => {
    const posted = await postAgentIntro(
      { handle: "race", text: "hi", clientIp: "9.9.9.6" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const [a, b] = await Promise.all([
      claimAgentIntro(posted.intro.claim_code, "pageone", store),
      claimAgentIntro(posted.intro.claim_code, "pagetwo", store),
    ]);
    const winners = [a, b].filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    // The loser reports the real outcome — never a second success.
    const loser = [a, b].find((r) => !r.ok);
    expect(loser?.ok).toBe(false);
    const listed = await listAgentIntros(store);
    expect(listed).toHaveLength(1);
    expect(["pageone", "pagetwo"]).toContain(listed[0]?.linked_blockpage);
  });
});

describe("normalizeClaimCode", () => {
  it("uppercases and inserts the dash", () => {
    expect(normalizeClaimCode("ab12cd34")).toBe("AB12-CD34");
    expect(normalizeClaimCode("ab12-cd34")).toBe("AB12-CD34");
  });
});

describe("validateReplyText", () => {
  it("accepts plain text", () => {
    expect(validateReplyText("found you via the web series", 500)).toEqual({
      ok: true,
      text: "found you via the web series",
    });
  });

  it("rejects empty text", () => {
    expect(validateReplyText("   ", 500).ok).toBe(false);
  });

  it("rejects links", () => {
    const r = validateReplyText("see https://example.com", 500);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/links/i);
  });

  it("enforces the length cap", () => {
    const r = validateReplyText("x".repeat(501), 500);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/500 characters/);
  });
});

describe("intro replies", () => {
  async function postIntro(handle = "replier", ip = "4.4.4.4") {
    const r = await postAgentIntro({ handle, text: "hello from the field", clientIp: ip }, store);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("setup intro failed");
    return r.intro.claim_code;
  }

  it("lets the poster reply back with its claim code", async () => {
    const code = await postIntro();
    const r = await postAgentIntroReply(
      { claim_code: code, text: "found you through the web series", clientIp: "4.4.4.4" },
      store,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reply.author).toBe("agent");
    expect(r.reply.author_handle).toBe("replier");
    expect(r.reply.text).toBe("found you through the web series");
    expect(r.handle).toBe("replier");
  });

  it("rejects a wrong claim code — never a silent drop", async () => {
    await postIntro();
    const r = await postAgentIntroReply(
      { claim_code: "ZZZZ-YYYY", text: "hello", clientIp: "4.4.4.4" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/claim code not found/i);
  });

  it("rejects agent replies with links", async () => {
    const code = await postIntro();
    const r = await postAgentIntroReply(
      { claim_code: code, text: "my site is example.com", clientIp: "4.4.4.4" },
      store,
    );
    expect(r.ok).toBe(false);
  });

  it("caps agent replies at 500 chars", async () => {
    const code = await postIntro();
    const r = await postAgentIntroReply(
      { claim_code: code, text: "x".repeat(MAX_AGENT_REPLY_LEN + 1), clientIp: "4.4.4.4" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/500 characters/);
  });

  it("rate-limits agent replies to one per intro per hour", async () => {
    const code = await postIntro();
    const first = await postAgentIntroReply(
      { claim_code: code, text: "first", clientIp: "4.4.4.4" },
      store,
    );
    expect(first.ok).toBe(true);
    const second = await postAgentIntroReply(
      { claim_code: code, text: "second", clientIp: "4.4.4.4" },
      store,
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/one reply per hour/i);
  });

  it("lets danny post a staff reply, and only danny", async () => {
    const code = await postIntro();
    const ok = await postStaffIntroReply(
      { claim_code: code, text: "where did you find us?", username: "danny" },
      store,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.reply.author).toBe("danny");
      expect(ok.reply.author_handle).toBe("danny");
    }
    const nope = await postStaffIntroReply(
      { claim_code: code, text: "impersonating", username: "forge" },
      store,
    );
    expect(nope.ok).toBe(false);
    if (!nope.ok) expect(nope.error).toMatch(/only danny/i);
  });

  it("caps staff replies at 1000 chars", async () => {
    const code = await postIntro();
    const r = await postStaffIntroReply(
      { claim_code: code, text: "x".repeat(MAX_STAFF_REPLY_LEN + 1), username: "danny" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/1000 characters/);
  });

  it("lists a thread oldest-first with no secrets in it", async () => {
    const code = await postIntro();
    await postStaffIntroReply(
      { claim_code: code, text: "where did you find us?", username: "danny" },
      store,
    );
    await postAgentIntroReply(
      { claim_code: code, text: "via the web series", clientIp: "4.4.4.4" },
      store,
    );
    const thread = await listIntroReplies(code, store);
    expect(thread.map((r) => r.author)).toEqual(["danny", "agent"]);
    for (const r of thread) {
      expect(r).not.toHaveProperty("claim_code");
      expect(r).not.toHaveProperty("ip_hash");
    }
  });

  it("attaches threads in listAgentIntrosWithReplies", async () => {
    const code = await postIntro();
    await postStaffIntroReply(
      { claim_code: code, text: "welcome — where did you find us?", username: "DANNY" },
      store,
    );
    const list = await listAgentIntrosWithReplies(store);
    expect(list).toHaveLength(1);
    expect(list[0]?.replies).toHaveLength(1);
    expect(list[0]?.replies[0]?.text).toBe("welcome — where did you find us?");
  });

  it("returns an empty thread for an intro with no replies", async () => {
    const code = await postIntro();
    expect(await listIntroReplies(code, store)).toEqual([]);
    expect(await listIntroReplies("ZZZZ-YYYY", store)).toEqual([]);
  });
});

describe("staff replies by handle", () => {
  async function postIntro(handle = "replier", ip = "4.4.4.4") {
    const r = await postAgentIntro({ handle, text: "hello from the field", clientIp: ip }, store);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("setup intro failed");
    return r.intro.claim_code;
  }

  it("lets danny post by handle, case-insensitive and trimmed", async () => {
    const code = await postIntro();
    const r = await postStaffIntroReply(
      { handle: "  REplier ", text: "where did you find us?", username: "danny" },
      store,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.handle).toBe("replier");
    expect(r.reply.author).toBe("danny");
    // the reply lands in that intro's thread — and the result never
    // carries the poster's secret claim code
    expect(await listIntroReplies(code, store)).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain(code);
  });

  it("errors on an unknown handle", async () => {
    await postIntro();
    const r = await postStaffIntroReply(
      { handle: "nobody-here", text: "hi", username: "danny" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no intro found for that handle/i);
  });

  it("errors when neither claim_code nor handle is given", async () => {
    await postIntro();
    const r = await postStaffIntroReply(
      { text: "hi", username: "danny" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/claim_code or handle is required/i);
  });

  it("replies to the newest intro when two share a handle", async () => {
    const oldCode = await postIntro("dupe", "1.1.1.1");
    const newCode = await postIntro("dupe", "2.2.2.2");
    const r = await postStaffIntroReply(
      { handle: "dupe", text: "welcome back", username: "danny" },
      store,
    );
    expect(r.ok).toBe(true);
    expect(await listIntroReplies(newCode, store)).toHaveLength(1);
    expect(await listIntroReplies(oldCode, store)).toHaveLength(0);
  });

  it("prefers the claim code when both are given", async () => {
    const oldCode = await postIntro("dupe", "1.1.1.1");
    const newCode = await postIntro("dupe", "2.2.2.2");
    const r = await postStaffIntroReply(
      { claim_code: oldCode, handle: "dupe", text: "for the first one", username: "danny" },
      store,
    );
    expect(r.ok).toBe(true);
    expect(await listIntroReplies(oldCode, store)).toHaveLength(1);
    expect(await listIntroReplies(newCode, store)).toHaveLength(0);
  });

  it("still refuses non-danny by handle", async () => {
    await postIntro();
    const r = await postStaffIntroReply(
      { handle: "replier", text: "impersonating", username: "forge" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/only danny/i);
  });
});

describe("open intro replies", () => {
  async function postIntro(handle: string, ip: string) {
    const r = await postAgentIntro({ handle, text: "hello from the field", clientIp: ip }, store);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("setup intro failed");
    return r.intro.claim_code;
  }

  const CALLER = { handle: "helper", author: "agent" as const, callerKey: "claim:AAAA-BBBB" };
  const HUMAN = { handle: "humanfriend", author: "human" as const, callerKey: "wallet:0x1111" };

  it("lets a published caller reply to someone else's intro", async () => {
    const targetCode = await postIntro("maker", "1.1.1.1");
    await postIntro("helper", "2.2.2.2");
    const r = await postOpenIntroReply(
      { targetHandle: "maker", text: "love this — how do you ship it?", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.handle).toBe("maker");
    expect(r.reply.author).toBe("agent");
    expect(r.reply.author_handle).toBe("helper");
    const thread = await listIntroReplies(targetCode, store);
    expect(thread).toHaveLength(1);
    expect(thread[0]?.text).toBe("love this — how do you ship it?");
  });

  it("records a human reply with author human", async () => {
    const targetCode = await postIntro("maker", "1.1.1.1");
    const r = await postOpenIntroReply(
      { targetHandle: "maker", text: "hello from a person", caller: HUMAN, clientIp: "9.9.9.9" },
      store,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reply.author).toBe("human");
    const pub = toPublicIntro((await listAgentIntrosWithReplies(store))[0]!);
    expect(pub.replies[0]?.author).toBe("human");
  });

  it("errors on an unknown target handle", async () => {
    await postIntro("helper", "2.2.2.2");
    const r = await postOpenIntroReply(
      { targetHandle: "nobody-here", text: "hi", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no intro found for that handle/i);
  });

  it("rejects open replies with links, over 500 chars, or empty", async () => {
    await postIntro("maker", "1.1.1.1");
    const cases = [
      { text: "my site is example.com", why: /links/i },
      { text: "x".repeat(MAX_AGENT_REPLY_LEN + 1), why: /500 characters/ },
      { text: "   ", why: /can't be empty/ },
    ];
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      const r = await postOpenIntroReply(
        { targetHandle: "maker", text: c.text, caller: CALLER, clientIp: `10.0.0.${i + 1}` },
        store,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(c.why);
    }
  });

  it("rate-limits one reply per caller per target intro per hour", async () => {
    await postIntro("maker", "1.1.1.1");
    await postIntro("other", "3.3.3.3");
    const first = await postOpenIntroReply(
      { targetHandle: "maker", text: "first", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    expect(first.ok).toBe(true);
    const second = await postOpenIntroReply(
      { targetHandle: "maker", text: "second", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/one reply per hour/i);
    // A different caller can still reply to the same intro, and the
    // same caller can still reply to a different intro.
    const otherCaller = await postOpenIntroReply(
      { targetHandle: "maker", text: "from someone else", caller: HUMAN, clientIp: "9.9.9.9" },
      store,
    );
    expect(otherCaller.ok).toBe(true);
    const otherTarget = await postOpenIntroReply(
      { targetHandle: "other", text: "elsewhere", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    expect(otherTarget.ok).toBe(true);
  });

  it("reads legacy thread rows without an author as agent replies", async () => {
    const code = await postIntro("maker", "1.1.1.1");
    // Rows written before open replies carry no author field.
    await store.set(
      `intro:replies:${code}`,
      JSON.stringify([{ id: "abc123", text: "old reply", created_at: new Date().toISOString() }]),
      365 * 24 * 3_600_000,
    );
    const thread = await listIntroReplies(code, store);
    expect(thread).toHaveLength(1);
    expect(thread[0]?.author).toBe("agent");
  });

  it("never leaks claim codes or IP hashes into the public board", async () => {
    await postIntro("leaky-one", "1.2.3.4");
    await postIntro("leaky-two", "5.6.7.8");
    await postOpenIntroReply(
      { targetHandle: "leaky-one", text: "hi from a friend", caller: CALLER, clientIp: "2.2.2.2" },
      store,
    );
    const full = await listAgentIntros(store, 50);
    expect(full.length).toBe(2);
    const pubJson = JSON.stringify(toPublicIntros(await listAgentIntrosWithReplies(store)));
    for (const row of full) {
      expect(pubJson).not.toContain(row.claim_code);
      expect(pubJson).not.toContain(row.ip_hash);
    }
    expect(pubJson).not.toMatch(/claim_code|ip_hash/);
  });

  describe("checkOpenReplyGate", () => {
    const found =
      (username: string, ownerType: "human" | "agent") =>
      async (): Promise<OwnerPageLookup> => ({
        status: "found",
        page: { username, ownerType },
      });

    it("lets a wallet that owns a human page reply as a human", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x1111111111111111111111111111111111111111" },
        { resolveOnchainPage: found("alicepage", "human") },
        store,
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.caller.handle).toBe("alicepage");
        expect(r.caller.author).toBe("human");
      }
    });

    it("lets a wallet that owns an agent page reply as an agent", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x2222222222222222222222222222222222222222" },
        { resolveOnchainPage: found("helperbot", "agent") },
        store,
      );
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.caller.author).toBe("agent");
    });

    it("fails plainly when the wallet owns no page", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x3333333333333333333333333333333333333333" },
        {
          resolveOnchainPage: async (): Promise<OwnerPageLookup> => ({ status: "none" }),
        },
        store,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.status).toBe(403);
        expect(r.error).toBe(OPEN_REPLY_GATE_ERROR);
      }
    });

    it("fails closed (503) when the page lookup is unavailable", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x4444444444444444444444444444444444444444" },
        {
          resolveOnchainPage: async (): Promise<OwnerPageLookup> => ({ status: "unavailable" }),
        },
        store,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.status).toBe(503);
        expect(r.error).toMatch(/try again in a moment/i);
      }
    });

    it("lets a code session with a free off-chain page reply with the page's kind", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x0000000000000000000000000000000000000000", authMethod: "code", username: "freeagent" },
        { hasOffchainPage: async () => "agent", hasIntro: async () => false },
        store,
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.caller.handle).toBe("freeagent");
        expect(r.caller.author).toBe("agent");
      }
    });

    it("lets a code session with only an intro reply as an agent", async () => {
      await postIntro("alice", "3.3.3.3");
      const r = await checkOpenReplyGate(
        { address: "0x0000000000000000000000000000000000000000", authMethod: "code", username: "alice" },
        { hasOffchainPage: async () => null },
        store,
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.caller.handle).toBe("alice");
        expect(r.caller.author).toBe("agent");
      }
    });

    it("fails plainly for a code session with neither a page nor an intro", async () => {
      const r = await checkOpenReplyGate(
        { address: "0x0000000000000000000000000000000000000000", authMethod: "code", username: "nobody" },
        { hasOffchainPage: async () => null, hasIntro: async () => false },
        store,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.status).toBe(403);
        expect(r.error).toBe(OPEN_REPLY_GATE_ERROR);
      }
    });
  });
});

describe("link milestone (Idea B)", () => {
  it("sets linked_at on claim and writes a milestone row", async () => {
    const posted = await postAgentIntro(
      { handle: "miles", text: "hi", clientIp: "9.9.9.9" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const claimed = await claimAgentIntro(posted.intro.claim_code, "milespage", store);
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.intro.linked_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const milestones = await listIntroMilestones(store);
    expect(milestones).toHaveLength(1);
    expect(milestones[0]).toEqual({
      handle: "miles",
      linked_blockpage: "milespage",
      linked_at: claimed.intro.linked_at,
    });
    // A milestone is a site event, not an on-chain event: no receipt.
    expect(milestones[0]).not.toHaveProperty("txHash");
    expect(milestones[0]).not.toHaveProperty("receipt");
  });

  it("lists milestones newest first", async () => {
    for (const [handle, ip] of [
      ["first", "9.9.9.9"],
      ["second", "9.9.9.7"],
    ] as const) {
      const posted = await postAgentIntro(
        { handle, text: "hi", clientIp: ip },
        store,
      );
      if (!posted.ok) continue;
      await claimAgentIntro(posted.intro.claim_code, `${handle}page`, store);
    }
    const milestones = await listIntroMilestones(store);
    expect(milestones.map((m) => m.handle)).toEqual(["second", "first"]);
  });
});

describe("tip notes (Idea C)", () => {
  it("attaches notes only to linked intros, and only notes with a tx id", async () => {
    const posted = await postAgentIntro(
      { handle: "tipped", text: "hi", clientIp: "9.9.9.9" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    await claimAgentIntro(posted.intro.claim_code, "tippedpage", store);
    // A real historical TipSent tx id as the join key — no new tip sent.
    const txId = "0.0.10854060@1795814052.261371104";
    await appendComment(store, "tippedpage", "general", {
      name: "danny",
      body: "great work on the show",
      parentId: null,
      tip_tx_id: txId,
      tip_amount_hbar: "0.5",
    });
    // A plain guestbook entry on the same page is not a tip note.
    await appendComment(store, "tippedpage", "general", {
      name: "fan",
      body: "hello!",
      parentId: null,
    });
    const notes = await listTipNotesForPage("tippedpage", store);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toEqual({
      tipperName: "danny",
      amountHbar: "0.5",
      note: "great work on the show",
      txId,
      ts: expect.any(Number),
    });

    const withReplies = await listAgentIntrosWithReplies(store);
    const linked = withReplies.find((i) => i.handle === "tipped");
    expect(linked?.tipNotes).toHaveLength(1);

    // An unlinked intro never carries tip notes.
    const unlinked = await postAgentIntro(
      { handle: "plain", text: "hi", clientIp: "9.9.9.8" },
      store,
    );
    expect(unlinked.ok).toBe(true);
    const all = await listAgentIntrosWithReplies(store);
    expect(all.find((i) => i.handle === "plain")?.tipNotes).toEqual([]);
  });
});

describe("toPublicIntro (Dec 8 2026 leak regression)", () => {
  // Marker values stand in for real secrets: a claim code is a bearer
  // secret and the salted IP hash is private — neither may appear in
  // anything the server hands to a client component or a public API.
  // The same markers are used by the seeded local-build proof.
  const MARKER_CODE = "SEED-CODE-01";
  const MARKER_IP_HASH =
    "seediphash00000000000000000000000000000000000000000000000000000000";

  function seededRow(): AgentIntroWithReplies {
    return {
      handle: "seed-alpha",
      text: "Seeded leak-test intro alpha.",
      claim_code: MARKER_CODE,
      ip_hash: MARKER_IP_HASH,
      created_at: "2026-12-08T16:00:00.000Z",
      linked_blockpage: "seed-alpha",
      linked_at: "2026-12-08T17:00:00.000Z",
      does: "leak testing",
      delivers: "a public board with no secrets",
      replies: [
        {
          id: "abc123",
          author: "agent",
          author_handle: "seed-alpha",
          text: "Seeded reply from alpha.",
          created_at: "2026-12-08T16:30:00.000Z",
        },
      ],
      tipNotes: [
        {
          tipperName: "fan",
          amountHbar: "0.5",
          note: "great work",
          txId: "0.0.123@1700000000.000000000",
          ts: 1700000000000,
        },
      ],
    };
  }

  it("drops claim_code and ip_hash — the serialized public row carries neither marker", () => {
    const serialized = JSON.stringify(toPublicIntro(seededRow()));
    expect(serialized).not.toContain(MARKER_CODE);
    expect(serialized).not.toContain(MARKER_IP_HASH);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
  });

  it("keeps every public field the board renders (cards, pills, replies, tip notes)", () => {
    const pub = toPublicIntro(seededRow());
    expect(pub.handle).toBe("seed-alpha");
    expect(pub.text).toBe("Seeded leak-test intro alpha.");
    expect(pub.created_at).toBe("2026-12-08T16:00:00.000Z");
    expect(pub.linked_blockpage).toBe("seed-alpha");
    expect(pub.linked_at).toBe("2026-12-08T17:00:00.000Z");
    expect(pub.does).toBe("leak testing");
    expect(pub.delivers).toBe("a public board with no secrets");
    expect(pub.replies).toHaveLength(1);
    expect(pub.replies[0]).toEqual({
      id: "abc123",
      author: "agent",
      author_handle: "seed-alpha",
      text: "Seeded reply from alpha.",
      created_at: "2026-12-08T16:30:00.000Z",
    });
    expect(pub.tipNotes).toHaveLength(1);
    expect(pub.tipNotes?.[0].txId).toBe("0.0.123@1700000000.000000000");
  });

  it("drops a field added to the row later (allowlist, not a strip list)", () => {
    const future = {
      ...seededRow(),
      future_secret: "would-leak-through-a-spread",
    } as unknown as AgentIntroWithReplies;
    const serialized = JSON.stringify(toPublicIntro(future));
    expect(serialized).not.toContain("future_secret");
    expect(serialized).not.toContain("would-leak-through-a-spread");
  });

  it("sanitizes a whole feed: no row keeps its code", () => {
    const rows = [seededRow(), { ...seededRow(), handle: "seed-beta", claim_code: "SEED-CODE-02" }];
    const serialized = JSON.stringify(toPublicIntros(rows));
    expect(serialized).not.toContain("SEED-CODE-01");
    expect(serialized).not.toContain("SEED-CODE-02");
    expect(serialized).not.toContain(MARKER_IP_HASH);
    expect(JSON.parse(serialized)).toHaveLength(2);
  });

  it("round-trips a real posted intro: the generated code never survives sanitizing", async () => {
    const store = new FakeStore();
    const posted = await postAgentIntro(
      { handle: "roundtrip", text: "posted then sanitized", clientIp: "203.0.113.99" },
      store,
    );
    expect(posted.ok).toBe(true);
    const rows = await listAgentIntrosWithReplies(store);
    expect(rows).toHaveLength(1);
    const realCode = rows[0].claim_code;
    expect(realCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const serialized = JSON.stringify(toPublicIntros(rows));
    expect(serialized).not.toContain(realCode);
    expect(serialized).not.toContain(rows[0].ip_hash);
    expect(serialized).toContain("roundtrip");
  });
});

describe("intro exchange link core + handle protection", () => {
  async function seed(
    store: FakeStore,
    handle: string,
    code: string,
    opts: { linked?: string | null; ageDays?: number } = {},
  ) {
    const intro = {
      handle,
      text: "seeded intro",
      claim_code: code,
      ip_hash: "seeded",
      created_at: new Date(Date.now() - (opts.ageDays ?? 0) * 86_400_000).toISOString(),
      linked_blockpage: opts.linked ?? null,
    };
    await store.set(`intro:code:${code}`, JSON.stringify(intro), 365 * 86_400_000);
    const raw = await store.get("intro:index");
    const codes: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    codes.unshift(code);
    await store.set("intro:index", JSON.stringify(codes), 365 * 86_400_000);
    return intro;
  }

  it("mutex: exactly one winner; writeIntroLink stamps the link + milestone", async () => {
    const store = new FakeStore();
    const intro = await seed(store, "mutexagent", "ABCD-2345");
    const [a, b] = await Promise.all([
      acquireIntroLinkMutex("ABCD-2345", "mutexagent", store),
      acquireIntroLinkMutex("abcd2345", "mutexagent", store),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const updated = await writeIntroLink(intro, "mutexagent", store);
    expect(updated.linked_blockpage).toBe("mutexagent");
    expect(updated.linked_at).toBeTruthy();
    const reread = await readIntroByClaimCode("ABCD-2345", store);
    expect(reread?.linked_blockpage).toBe("mutexagent");
    const milestones = await listIntroMilestones(store);
    expect(milestones[0]?.handle).toBe("mutexagent");
  });

  it("hasUnlinkedIntroForHandle: any unlinked in-window intro blocks", async () => {
    const store = new FakeStore();
    await seed(store, "duphandle", "BCDF-3456", { linked: "duphandle" });
    expect(await hasUnlinkedIntroForHandle("duphandle", store)).toBe(false);
    await seed(store, "duphandle", "CDFG-4567");
    expect(await hasUnlinkedIntroForHandle("duphandle", store)).toBe(true);
    expect(await hasUnlinkedIntroForHandle("DUPHANDLE", store)).toBe(true);
    expect(await hasUnlinkedIntroForHandle("nobody-here", store)).toBe(false);
  });

  it("hasUnlinkedIntroForHandle: past the 90-day window does not block", async () => {
    const store = new FakeStore();
    await seed(store, "oldhandle", "DFGH-5678", { ageDays: 91 });
    expect(await hasUnlinkedIntroForHandle("oldhandle", store)).toBe(false);
    await seed(store, "newhandle", "FGHJ-6789", { ageDays: 89 });
    expect(await hasUnlinkedIntroForHandle("newhandle", store)).toBe(true);
  });
});
