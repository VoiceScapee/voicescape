/**
 * Free off-chain blockpages (dual-path, Dec 9 2026) — core unit tests.
 *
 * All persistence is a fake in-memory KvStore — no network, no real store.
 *
 * Leak-surface rule (seeded-data skill): the stored record and the public
 * shape must NEVER carry a claim code or an IP hash. The seed below carries
 * marker values for both, smuggled in as extra top-level page fields —
 * the save must drop them, and the public shape must contain neither the
 * field names nor the marker values.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { KvStore } from "./store";
import {
  saveOffchainPage,
  getOffchainPage,
  deleteOffchainPage,
  toPublicOffchainPage,
  OFFCHAIN_PAGE_KEY_PREFIX,
  OFFCHAIN_PAGE_DAILY_CAP,
  type OffchainPageRecord,
} from "./offchain-pages";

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
    for (const key of [...this.data.keys()]) {
      if (key.startsWith(prefix)) this.data.delete(key);
    }
  }
}

const VALID_PAGE = {
  version: 1,
  username: "freehandle",
  theme: {
    background: "#000",
    foreground: "#fff",
    accent: "#0ff",
    fontFamily: "sans",
  },
  blocks: [{ type: "bio", text: "I make things." }],
};

/** Seeded markers: must never appear in any stored record or public shape. */
const MARKER_CLAIM_CODE = "SEED-CLAIM-AAAA-1111";
const MARKER_IP_HASH = "SEED-IPHASH-0123456789abcdef";

describe("saveOffchainPage / getOffchainPage", () => {
  let store: FakeStore;

  beforeEach(() => {
    store = new FakeStore();
  });

  it("creates a free page and returns the public shape with the off-chain mark", async () => {
    const out = await saveOffchainPage(
      { username: "freehandle", page: VALID_PAGE, authMethod: "code" },
      store,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.created).toBe(true);
    expect(out.public.offChain).toBe(true);
    expect(out.public.username).toBe("freehandle");
    expect(out.public.page.username).toBe("freehandle");
    expect(typeof out.public.createdAt).toBe("string");
    const fetched = await getOffchainPage("freehandle", store);
    expect(fetched?.page.blocks[0]).toEqual({ type: "bio", text: "I make things." });
  });

  it("rejects a page whose own username does not match the handle", async () => {
    const out = await saveOffchainPage(
      {
        username: "freehandle",
        page: { ...VALID_PAGE, username: "someone-else" },
        authMethod: "code",
      },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/your own handle/i);
  });

  it("rejects a page that fails the schema", async () => {
    const out = await saveOffchainPage(
      {
        username: "freehandle",
        page: { version: 99, username: "freehandle", blocks: [] },
        authMethod: "code",
      },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/schema|missing/i);
  });

  it("rejects content the shared filter blocks (all-caps spam)", async () => {
    const out = await saveOffchainPage(
      {
        username: "freehandle",
        page: {
          ...VALID_PAGE,
          blocks: [{ type: "bio", text: "BUY NOW BUY NOW BUY NOW BUY NOW" }],
        },
        authMethod: "passkey",
      },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/blocked/i);
  });

  it("accepts agent pages — self-asserted, stored with ownerType agent (Dec 9 agent free path)", async () => {
    const out = await saveOffchainPage(
      {
        username: "freehandle",
        page: { ...VALID_PAGE, ownerType: "agent", purpose: "I help with code reviews." },
        authMethod: "code",
      },
      store,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.created).toBe(true);
    // The stored page keeps ownerType "agent" so the renderer can show
    // the distinct self-asserted agent mark — but nothing here verifies
    // it: the on-chain AGENT label only applies after the upgrade.
    expect(out.public.page.ownerType).toBe("agent");
    expect(out.public.offChain).toBe(true);
    const fetched = await getOffchainPage("freehandle", store);
    expect(fetched?.page.ownerType).toBe("agent");
  });

  it("a second save updates the page and keeps the original createdAt", async () => {
    const first = await saveOffchainPage(
      { username: "freehandle", page: VALID_PAGE, authMethod: "code" },
      store,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const updated = await saveOffchainPage(
      {
        username: "freehandle",
        page: {
          ...VALID_PAGE,
          blocks: [{ type: "bio", text: "I make other things now." }],
        },
        authMethod: "code",
      },
      store,
    );
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.created).toBe(false);
    expect(updated.public.createdAt).toBe(first.public.createdAt);
    const fetched = await getOffchainPage("freehandle", store);
    expect(fetched?.page.blocks[0]).toEqual({
      type: "bio",
      text: "I make other things now.",
    });
  });

  it(`enforces the per-account daily cap (${OFFCHAIN_PAGE_DAILY_CAP}/day)`, async () => {
    for (let i = 0; i < OFFCHAIN_PAGE_DAILY_CAP; i++) {
      const out = await saveOffchainPage(
        {
          username: "freehandle",
          page: {
            ...VALID_PAGE,
            blocks: [{ type: "bio", text: `version ${i}` }],
          },
          authMethod: "code",
        },
        store,
      );
      expect(out.ok).toBe(true);
    }
    const over = await saveOffchainPage(
      {
        username: "freehandle",
        page: {
          ...VALID_PAGE,
          blocks: [{ type: "bio", text: "one too many" }],
        },
        authMethod: "code",
      },
      store,
    );
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toMatch(/daily limit/i);
  });

  it("rejects an oversized page document", async () => {
    const out = await saveOffchainPage(
      {
        username: "freehandle",
        page: {
          ...VALID_PAGE,
          blocks: [{ type: "bio", text: "x".repeat(1_048_577) }],
        },
        authMethod: "code",
      },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/too large/i);
  });

  it("returns null for a missing page and for a corrupt record", async () => {
    expect(await getOffchainPage("nobody", store)).toBeNull();
    await store.set(
      `${OFFCHAIN_PAGE_KEY_PREFIX}corrupt`,
      "{not json",
      3_600_000,
    );
    expect(await getOffchainPage("corrupt", store)).toBeNull();
  });

  it("delete removes the record (the upgrade path)", async () => {
    await saveOffchainPage(
      { username: "freehandle", page: VALID_PAGE, authMethod: "code" },
      store,
    );
    expect(await deleteOffchainPage("freehandle", store)).toBe(true);
    expect(await getOffchainPage("freehandle", store)).toBeNull();
    expect(await deleteOffchainPage("freehandle", store)).toBe(false);
  });
});

describe("offchain leak surface (seeded markers)", () => {
  it("drops smuggled claim_code / ip_hash fields — stored record and public shape carry neither", async () => {
    const store = new FakeStore();
    const smuggled = {
      ...VALID_PAGE,
      claim_code: MARKER_CLAIM_CODE,
      ip_hash: MARKER_IP_HASH,
    };
    const out = await saveOffchainPage(
      { username: "freehandle", page: smuggled, authMethod: "code" },
      store,
    );
    expect(out.ok).toBe(true);
    // The raw stored record: no field names, no marker values.
    const raw = await store.get(`${OFFCHAIN_PAGE_KEY_PREFIX}freehandle`);
    expect(raw).not.toBeNull();
    expect(raw as string).not.toContain("claim_code");
    expect(raw as string).not.toContain("ip_hash");
    expect(raw as string).not.toContain(MARKER_CLAIM_CODE);
    expect(raw as string).not.toContain(MARKER_IP_HASH);
    // The public shape: exact allowlist keys, no field names, no markers.
    if (!out.ok) return;
    expect(Object.keys(out.public).sort()).toEqual([
      "createdAt",
      "offChain",
      "page",
      "updatedAt",
      "username",
    ]);
    const serialized = JSON.stringify(out.public);
    expect(serialized).not.toContain("claim_code");
    expect(serialized).not.toContain("ip_hash");
    expect(serialized).not.toContain(MARKER_CLAIM_CODE);
    expect(serialized).not.toContain(MARKER_IP_HASH);
    // Same for the allowlist helper on a hand-built record.
    const record: OffchainPageRecord = {
      username: "freehandle",
      page: VALID_PAGE as never,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      authMethod: "code",
    };
    expect(JSON.stringify(toPublicOffchainPage(record))).not.toContain(
      "claim_code",
    );
    expect(JSON.stringify(toPublicOffchainPage(record))).not.toContain(
      "ip_hash",
    );
  });
});
