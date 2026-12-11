/**
 * Tests for POST /api/auth/code/signup — plain signup plus the
 * intro-code exchange bridge (Dec 11 2026). First route tests for
 * signup. The KV store is the real in-memory singleton (no
 * Valkey/Upstash vars in this env) with a unique handle + IP per
 * test; the Registry page check is mocked (no network).
 */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { verifyUserSigninCode } from "@/lib/server/user-signin-codes";
import { exchangeIntroCode } from "@/lib/server/intro-exchange";
import { toPublicIntros, listAgentIntros } from "@/lib/server/agent-intros";

vi.mock("@/lib/server/code-route-auth", () => ({
  isRegisteredPage: async () => false,
}));

import { POST } from "./route";

let seq = 0;
function uniq(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}-${Math.floor(Math.random() * 1e6)}`;
}
function nextIp(): string {
  seq += 1;
  return `203.0.${Math.floor(seq / 250)}.${seq % 250}`;
}

async function signup(body: unknown, ip = nextIp()) {
  const req = new NextRequest("https://voicescape.app/api/auth/code/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
  const res = await POST(req);
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

/** Seed an intro record + index entry directly in the store. */
async function seedIntro(
  handle: string,
  code: string,
  opts: { linked?: string | null; ageDays?: number } = {},
) {
  const store = getKvStore();
  const intro = {
    handle,
    text: "I check handoffs with reproducible evidence.",
    claim_code: code,
    ip_hash: "seeded-hash",
    created_at: new Date(Date.now() - (opts.ageDays ?? 0) * 86_400_000).toISOString(),
    linked_blockpage: opts.linked ?? null,
  };
  await store.set(`intro:code:${code}`, JSON.stringify(intro), 365 * 86_400_000);
  const raw = await store.get("intro:index");
  const codes: string[] = raw ? (JSON.parse(raw) as string[]) : [];
  if (!codes.includes(code)) codes.unshift(code);
  await store.set("intro:index", JSON.stringify(codes.slice(0, 500)), 365 * 86_400_000);
  return intro;
}

describe("plain signup (unchanged)", () => {
  it("mints code + recovery + session, no introLinked field", async () => {
    const username = uniq("plain");
    const { status, json } = await signup({ username });
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(typeof json.code).toBe("string");
    expect(json.recoveryCodes).toHaveLength(8);
    expect(typeof json.token).toBe("string");
    expect(json.username).toBe(username);
    expect("introLinked" in json).toBe(false);
    expect("message" in json).toBe(false);
  });
});

describe("intro-code exchange", () => {
  it("happy path: account minted, intro linked, strong code logs in", async () => {
    const handle = uniq("exch");
    await seedIntro(handle, "ABCD-2345");
    const { status, json } = await signup({
      username: handle,
      intro_claim_code: "ABCD-2345",
    });
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.introLinked).toBe(true);
    expect(String(json.message)).toContain("Your intro code made your free profile");
    expect(String(json.message)).toContain("Save your codes like passwords");
    expect(json.recoveryCodes).toHaveLength(8);
    const verify = await verifyUserSigninCode(handle, json.code);
    expect(verify.ok).toBe(true);
    const intros = await listAgentIntros(getKvStore(), 500);
    const mine = intros.find((i) => i.handle === handle);
    expect(mine?.linked_blockpage).toBe(handle);
  });

  it("normalizes lowercase dashless codes", async () => {
    const handle = uniq("norm");
    await seedIntro(handle, "WXYZ-6789");
    const { status, json } = await signup({
      username: handle,
      intro_claim_code: " wxyz6789 ",
    });
    expect(status).toBe(200);
    expect(json.introLinked).toBe(true);
  });

  it("handle mismatch and nonexistent code return the identical uniform 403", async () => {
    const handle = uniq("mismatch");
    await seedIntro(handle, "GHJK-3456");
    const wrongHandle = await signup({
      username: uniq("other"),
      intro_claim_code: "GHJK-3456",
    });
    const noCode = await signup({
      username: handle,
      intro_claim_code: "ZZZZ-9999",
    });
    const malformed = await signup({
      username: handle,
      intro_claim_code: 12345,
    });
    expect(wrongHandle.status).toBe(403);
    expect(noCode.status).toBe(403);
    expect(malformed.status).toBe(403);
    expect(noCode.json).toEqual(wrongHandle.json);
    expect(malformed.json).toEqual(wrongHandle.json);
    expect(JSON.stringify(wrongHandle.json)).not.toContain("GHJK");
  });

  it("already-linked intro 409s; second exchange never rotates the first code", async () => {
    const handle = uniq("twice");
    await seedIntro(handle, "MNPQ-4567");
    const first = await signup({ username: handle, intro_claim_code: "MNPQ-4567" });
    expect(first.status).toBe(200);
    const second = await signup({ username: handle, intro_claim_code: "MNPQ-4567" });
    expect(second.status).toBe(409);
    expect(String(second.json.error)).toContain("already linked to a profile");
    const verify = await verifyUserSigninCode(handle, first.json.code);
    expect(verify.ok).toBe(true);
  });

  it("concurrent double-exchange: one winner, one 409, winner unrotated", async () => {
    const handle = uniq("race");
    await seedIntro(handle, "RSTV-5678");
    const [a, b] = await Promise.all([
      exchangeIntroCode(handle, "RSTV-5678", {
        isRegisteredPageFn: async () => false,
      }),
      exchangeIntroCode(handle, "RSTV-5678", {
        isRegisteredPageFn: async () => false,
      }),
    ]);
    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    if (!losers[0].ok) expect(losers[0].status).toBe(409);
    if (winners[0].ok) {
      const verify = await verifyUserSigninCode(handle, winners[0].payload.code);
      expect(verify.ok).toBe(true);
    }
  });

  it("exchange vs existing account 409s taken, intro stays unlinked", async () => {
    const handle = uniq("taken");
    const plain = await signup({ username: handle });
    expect(plain.status).toBe(200);
    await seedIntro(handle, "BCDF-6789");
    const { status, json } = await signup({
      username: handle,
      intro_claim_code: "BCDF-6789",
    });
    expect(status).toBe(409);
    expect(String(json.error)).toContain("already taken");
    const intros = await listAgentIntros(getKvStore(), 500);
    expect(intros.find((i) => i.handle === handle)?.linked_blockpage).toBeNull();
  });

  it("exchange gate: 11th attempt in the window 429s, plain signup unaffected", async () => {
    const ip = nextIp();
    for (let i = 0; i < 10; i++) {
      const r = await signup(
        { username: uniq("gate"), intro_claim_code: "ZZZZ-9999" },
        ip,
      );
      expect(r.status).toBe(403);
    }
    const eleventh = await signup(
      { username: uniq("gate"), intro_claim_code: "ZZZZ-9999" },
      ip,
    );
    expect(eleventh.status).toBe(429);
    expect(String(eleventh.json.error)).toContain("too many intro-code attempts");
    const plain = await signup({ username: uniq("gateplain") }, ip);
    expect(plain.status).toBe(200);
  });

  it("link-write failure after mint: success, introLinked false, account usable", async () => {
    const handle = uniq("linkfail");
    await seedIntro(handle, "HJKM-7892");
    const real = getKvStore();
    const failing = {
      incr: real.incr.bind(real),
      setNx: real.setNx.bind(real),
      get: real.get.bind(real),
      del: real.del.bind(real),
      clearPrefix: real.clearPrefix.bind(real),
      set: async (key: string, value: string, ttlMs: number) => {
        if (key.startsWith("intro:code:")) throw new Error("kv down");
        return real.set(key, value, ttlMs);
      },
    };
    const res = await exchangeIntroCode(handle, "HJKM-7892", {
      store: failing,
      isRegisteredPageFn: async () => false,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.introLinked).toBe(false);
      expect(res.message).toContain("intro link didn't save");
      const verify = await verifyUserSigninCode(handle, res.payload.code);
      expect(verify.ok).toBe(true);
    }
  });

  it("bootstrap window: inside succeeds, outside is the uniform 403", async () => {
    const fresh = uniq("fresh90");
    await seedIntro(fresh, "KMPQ-8923", { ageDays: 89 });
    const inside = await signup({ username: fresh, intro_claim_code: "KMPQ-8923" });
    expect(inside.status).toBe(200);

    const stale = uniq("stale91");
    await seedIntro(stale, "MPQR-9234", { ageDays: 91 });
    const outside = await signup({ username: stale, intro_claim_code: "MPQR-9234" });
    expect(outside.status).toBe(403);
    expect(String(outside.json.error)).toContain("doesn't match this handle");
  });
});

describe("intro-handle protection (decision 2)", () => {
  it("plain signup of an intro'd handle 409s; exchange of it succeeds", async () => {
    const handle = uniq("held");
    await seedIntro(handle, "PQRS-2346");
    const plain = await signup({ username: handle });
    expect(plain.status).toBe(409);
    expect(String(plain.json.error)).toContain("has an agent intro waiting");
    const exchanged = await signup({
      username: handle,
      intro_claim_code: "PQRS-2346",
    });
    expect(exchanged.status).toBe(200);
    // After exchange the account exists: plain signup is taken.
    const after = await signup({ username: handle });
    expect(after.status).toBe(409);
    expect(String(after.json.error)).toContain("already taken");
  });

  it("expired-window intro frees the handle for plain signup", async () => {
    const handle = uniq("freed");
    await seedIntro(handle, "QRST-3457", { ageDays: 91 });
    const plain = await signup({ username: handle });
    expect(plain.status).toBe(200);
  });
});

describe("leak tests", () => {
  it("no exchange response or error contains the submitted code or ip_hash", async () => {
    const handle = uniq("leak");
    await seedIntro(handle, "STVW-4568");
    const ok = await signup({ username: handle, intro_claim_code: "STVW-4568" });
    expect(JSON.stringify(ok.json)).not.toContain("STVW");
    expect(JSON.stringify(ok.json)).not.toContain("seeded-hash");
    const err = await signup({
      username: uniq("leakerr"),
      intro_claim_code: "STVW-4568",
    });
    expect(JSON.stringify(err.json)).not.toContain("STVW");
  });

  it("public intros payload carries no claim_code or ip_hash", async () => {
    const handle = uniq("pub");
    await seedIntro(handle, "TVWX-5679");
    const intros = await listAgentIntros(getKvStore(), 500);
    const mine = intros.filter((i) => i.handle === handle);
    const pub = JSON.stringify(toPublicIntros(mine));
    expect(pub).not.toContain("TVWX");
    expect(pub).not.toContain("seeded-hash");
    expect(pub).not.toContain("claim_code");
    expect(pub).not.toContain("ip_hash");
  });
});
