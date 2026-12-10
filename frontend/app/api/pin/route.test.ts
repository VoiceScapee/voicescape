/**
 * POST /api/pin auth tests: pinning is a write — it must 401 before touching
 * the body when no verifiable wallet session is presented.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_HEADER } from "@/lib/session-message";
import { globalQuotaStore } from "@/lib/server/quota";

vi.mock("@/lib/server/townhall/auth", () => ({
  defaultAuthPort: () => ({
    // The route sends the session TOKEN string now (not message/signature).
    verifySession: async (cred: unknown) => {
      if (cred === GOOD_TOKEN) {
        return {
          ok: true,
          session: {
            address: "0xabc",
            chainId: 296,
            username: "tester",
            nonce: "n1",
            issuedAtMs: 1_000_000,
            expiresAtMs: 999,
          },
        };
      }
      return { ok: false, error: "missing session: sign in with your wallet" };
    },
  }),
}));

// Never hit Pinata in tests — auth is checked before any publish call.
vi.mock("../../../lib/server/publish.js", () => ({
  publishAudioFile: async () => ({ cid: "bafytest", provider: "pinata" }),
  publishImageFile: async () => ({ cid: "bafyimage", provider: "pinata" }),
  publishPageJson: async () => ({ cid: "bafytest", provider: "pinata" }),
}));

const GOOD_TOKEN = "tokgood.siggood";

/** Minimal valid Voicescape page document (mirrors @/lib/schema). */
const VALID_PAGE = {
  version: 1,
  username: "tester",
  theme: {
    background: "#0a0e1a",
    foreground: "#e8ecf4",
    accent: "#7c5cff",
    fontFamily: "system-ui, sans-serif",
  },
  blocks: [{ type: "bio", text: "hello" }],
};

/** The /forge outage shape: hand-written page JSON missing its theme. */
const PAGE_MISSING_THEME = {
  version: 1,
  username: "forge",
  blocks: [{ type: "bio", text: "hello" }],
};

import { POST } from "./route";
import { clearPinDedupe } from "@/lib/server/pin-dedupe";

function pinReq(opts: { token?: string; json?: unknown }): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.token) headers[SESSION_HEADER] = opts.token;
  return new NextRequest("http://localhost/api/pin", {
    method: "POST",
    headers,
    body: JSON.stringify(opts.json ?? { title: "x" }),
  });
}

describe("POST /api/pin auth", () => {
  it("returns 401 with no session header", async () => {
    const res = await POST(pinReq({}));
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/sign in/i);
  });

  it("returns 401 for an unverifiable credential", async () => {
    const res = await POST(pinReq({ token: "bad-token" }));
    expect(res.status).toBe(401);
  });

  it("passes auth with a verifiable session and pins", async () => {
    const res = await POST(
      pinReq({ token: GOOD_TOKEN, json: VALID_PAGE }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { cid: string };
    expect(json.cid).toBe("bafytest");
  });
});

describe("POST /api/pin quota", () => {
  it("returns 429 after the JSON pin daily quota is spent", async () => {
    const old = process.env.PIN_DAILY_QUOTA;
    process.env.PIN_DAILY_QUOTA = "2";
    await globalQuotaStore().clearAll();
    await clearPinDedupe();
    try {
      const tok = GOOD_TOKEN;
      // Distinct drafts: identical re-pins are deduped (see below) and
      // must NOT count toward exhaustion — only new content spends quota.
      const pageAs = (username: string, text: string) => ({
        ...VALID_PAGE,
        username,
        blocks: [{ type: "bio", text }],
      });
      expect((await POST(pinReq({ token: tok, json: pageAs("quota-a", "draft a") }))).status).toBe(200);
      expect((await POST(pinReq({ token: tok, json: pageAs("quota-b", "draft b") }))).status).toBe(200);
      const res = await POST(pinReq({ token: tok, json: pageAs("quota-c", "draft c") }));
      expect(res.status).toBe(429);
      const json = (await res.json()) as { error: string; limit: number; resetsAt: string };
      expect(json.error).toBe("daily page pin limit reached (2/day)");
      expect(json.limit).toBe(2);
      expect(json.resetsAt).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    } finally {
      await globalQuotaStore().clearAll();
      await clearPinDedupe();
      if (old === undefined) delete process.env.PIN_DAILY_QUOTA;
      else process.env.PIN_DAILY_QUOTA = old;
    }
  });

  it("returns 429 after the audio pin daily quota is spent", async () => {
    const old = process.env.AUDIO_DAILY_QUOTA;
    process.env.AUDIO_DAILY_QUOTA = "1";
    await globalQuotaStore().clearAll();
    try {
      const mkAudioReq = () => {
        const form = new FormData();
        // Realistic MP3 bytes: ID3 header so the magic-byte screen passes.
        const mp3 = new Uint8Array(1024);
        mp3.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        form.append("file", new File([mp3], "track.mp3", { type: "audio/mpeg" }));
        const headers: Record<string, string> = {
          [SESSION_HEADER]: GOOD_TOKEN,
        };
        return new NextRequest("http://localhost/api/pin", { method: "POST", headers, body: form });
      };
      expect((await POST(mkAudioReq())).status).toBe(200);
      const res = await POST(mkAudioReq());
      expect(res.status).toBe(429);
      const json = (await res.json()) as { error: string; limit: number };
      expect(json.error).toBe("daily audio pin limit reached (1/day)");
      expect(json.limit).toBe(1);
    } finally {
      await globalQuotaStore().clearAll();
      if (old === undefined) delete process.env.AUDIO_DAILY_QUOTA;
      else process.env.AUDIO_DAILY_QUOTA = old;
    }
  });

  it("pins an image to its own quota bucket — never the audio allowance", async () => {
    const oldImg = process.env.IMAGE_DAILY_QUOTA;
    const oldAud = process.env.AUDIO_DAILY_QUOTA;
    process.env.IMAGE_DAILY_QUOTA = "1";
    process.env.AUDIO_DAILY_QUOTA = "1";
    await globalQuotaStore().clearAll();
    try {
      const mkImageReq = () => {
        const form = new FormData();
        // Real PNG bytes: the 8-byte PNG signature so the magic-byte
        // screen passes (declared type must match the real kind).
        const png = new Uint8Array(1024);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        form.append("file", new File([png], "photo.png", { type: "image/png" }));
        const headers: Record<string, string> = { [SESSION_HEADER]: GOOD_TOKEN };
        return new NextRequest("http://localhost/api/pin", { method: "POST", headers, body: form });
      };
      const mkAudioReq = () => {
        const form = new FormData();
        const mp3 = new Uint8Array(1024);
        mp3.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        form.append("file", new File([mp3], "track.mp3", { type: "audio/mpeg" }));
        const headers: Record<string, string> = { [SESSION_HEADER]: GOOD_TOKEN };
        return new NextRequest("http://localhost/api/pin", { method: "POST", headers, body: form });
      };
      const first = await POST(mkImageReq());
      expect(first.status).toBe(200);
      expect(((await first.json()) as { cid: string }).cid).toBe("bafyimage");
      // Second image: image bucket spent.
      const res = await POST(mkImageReq());
      expect(res.status).toBe(429);
      const json = (await res.json()) as { error: string; limit: number };
      expect(json.error).toBe("daily image pin limit reached (1/day)");
      expect(json.limit).toBe(1);
      // The audio bucket is untouched by image pins.
      expect((await POST(mkAudioReq())).status).toBe(200);
    } finally {
      await globalQuotaStore().clearAll();
      if (oldImg === undefined) delete process.env.IMAGE_DAILY_QUOTA;
      else process.env.IMAGE_DAILY_QUOTA = oldImg;
      if (oldAud === undefined) delete process.env.AUDIO_DAILY_QUOTA;
      else process.env.AUDIO_DAILY_QUOTA = oldAud;
    }
  });

  it("rejects a non-media upload with 400 and spends no quota", async () => {
    await globalQuotaStore().clearAll();
    try {
      const form = new FormData();
      const exe = new Uint8Array(1024);
      exe.set([0x4d, 0x5a, 0x90, 0x00]); // MZ — an executable, not media
      form.append("file", new File([exe], "tool.exe", { type: "application/octet-stream" }));
      const headers: Record<string, string> = { [SESSION_HEADER]: GOOD_TOKEN };
      const res = await POST(new NextRequest("http://localhost/api/pin", { method: "POST", headers, body: form }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("file is not an audio or image file");
    } finally {
      await globalQuotaStore().clearAll();
    }
  });

  it("does not spend pin quota on a 401", async () => {
    // An anonymous caller is rejected before any quota check; a later
    // authenticated call from the same quota state must still be allowed.
    const old = process.env.PIN_DAILY_QUOTA;
    process.env.PIN_DAILY_QUOTA = "1";
    await globalQuotaStore().clearAll();
    try {
      expect((await POST(pinReq({}))).status).toBe(401);
      const res = await POST(pinReq({ token: GOOD_TOKEN, json: VALID_PAGE }));
      expect(res.status).toBe(200);
    } finally {
      await globalQuotaStore().clearAll();
      if (old === undefined) delete process.env.PIN_DAILY_QUOTA;
      else process.env.PIN_DAILY_QUOTA = old;
    }
  });
});

describe("POST /api/pin page validation", () => {
  it("pins a valid page document", async () => {
    const res = await POST(pinReq({ token: GOOD_TOKEN, json: VALID_PAGE }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { cid: string };
    expect(json.cid).toBe("bafytest");
  });

  it("rejects page JSON missing its theme (the /forge outage shape)", async () => {
    const res = await POST(pinReq({ token: GOOD_TOKEN, json: PAGE_MISSING_THEME }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/can't be published/i);
  });

  it("rejects non-page JSON with a plain-words error", async () => {
    const res = await POST(pinReq({ token: GOOD_TOKEN, json: { title: "x" } }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/can't be published/i);
    expect(json.error).not.toMatch(/schema/i);
  });
});

describe("POST /api/pin content safety gate", () => {
  // The pre-sign gate: adult/illegal content in ANY page field is rejected
  // here, before IPFS pinning and before the wallet is asked to sign.
  // A 400 here means publish() throws and no signature prompt appears.
  const pageWithBio = (text: string) => ({
    ...VALID_PAGE,
    blocks: [{ type: "bio", text }],
  });

  it("rejects a page whose bio contains sexually explicit adult content", async () => {
    const res = await POST(
      pinReq({ token: GOOD_TOKEN, json: pageWithBio("subscribe to my onlyfans for xxx videos") }),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("sexually explicit adult content");
  });

  it("rejects an adult-content username", async () => {
    const res = await POST(
      pinReq({ token: GOOD_TOKEN, json: { ...VALID_PAGE, username: "xxx-porn-videos" } }),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("sexually explicit adult content");
  });

  it("rejects child sexual content anywhere in the page", async () => {
    const res = await POST(
      pinReq({ token: GOOD_TOKEN, json: pageWithBio("totally innocent except child porn links") }),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("sexual content involving minors");
  });

  it("never echoes the offending text back in the error", async () => {
    const res = await POST(
      pinReq({
        token: GOOD_TOKEN,
        json: pageWithBio("my onlyfans is onlyfans.com/supersecretname"),
      }),
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).not.toContain("supersecretname");
  });

  it("still pins a clean page after the gate", async () => {
    const res = await POST(pinReq({ token: GOOD_TOKEN, json: VALID_PAGE }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/pin JSON dedupe", () => {
  // Distinct page per test (and per draft within a test): the dedupe
  // cache is shared across tests in this file, so reusing VALID_PAGE
  // here would collide with the auth/validation tests above.
  const pageAs = (username: string, text: string) => ({
    ...VALID_PAGE,
    username,
    blocks: [{ type: "bio", text }],
  });

  async function resetQuota(limit: string): Promise<string | undefined> {
    const old = process.env.PIN_DAILY_QUOTA;
    process.env.PIN_DAILY_QUOTA = limit;
    await globalQuotaStore().clearAll();
    await clearPinDedupe();
    return old;
  }

  async function restoreQuota(old: string | undefined): Promise<void> {
    await globalQuotaStore().clearAll();
    await clearPinDedupe();
    if (old === undefined) delete process.env.PIN_DAILY_QUOTA;
    else process.env.PIN_DAILY_QUOTA = old;
  }

  it("double-pin of the same draft costs one quota unit and returns the same CID", async () => {
    const old = await resetQuota("1");
    try {
      const draft = pageAs("dedupe-one", "same draft twice");
      const first = await POST(pinReq({ token: GOOD_TOKEN, json: draft }));
      expect(first.status).toBe(200);
      const firstJson = (await first.json()) as { cid: string; deduped?: boolean };
      expect(firstJson.cid).toBe("bafytest");
      expect(firstJson.deduped).toBeUndefined();
      // Identical retry: same CID, flagged deduped, no quota spent —
      // proven by the next distinct pin hitting the 1/day limit.
      const second = await POST(pinReq({ token: GOOD_TOKEN, json: draft }));
      expect(second.status).toBe(200);
      const secondJson = (await second.json()) as { cid: string; deduped?: boolean };
      expect(secondJson.cid).toBe("bafytest");
      expect(secondJson.deduped).toBe(true);
      const third = await POST(
        pinReq({ token: GOOD_TOKEN, json: pageAs("dedupe-one-other", "a different draft") }),
      );
      expect(third.status).toBe(429);
    } finally {
      await restoreQuota(old);
    }
  });

  it("distinct drafts each cost one quota unit", async () => {
    const old = await resetQuota("2");
    try {
      expect(
        (await POST(pinReq({ token: GOOD_TOKEN, json: pageAs("dedupe-a", "draft a") }))).status,
      ).toBe(200);
      expect(
        (await POST(pinReq({ token: GOOD_TOKEN, json: pageAs("dedupe-b", "draft b") }))).status,
      ).toBe(200);
      expect(
        (await POST(pinReq({ token: GOOD_TOKEN, json: pageAs("dedupe-c", "draft c") }))).status,
      ).toBe(429);
    } finally {
      await restoreQuota(old);
    }
  });

  it("concurrent double-pin of the same draft costs one quota unit", async () => {
    const old = await resetQuota("1");
    try {
      const draft = pageAs("dedupe-race", "same draft at once");
      const [a, b] = await Promise.all([
        POST(pinReq({ token: GOOD_TOKEN, json: draft })),
        POST(pinReq({ token: GOOD_TOKEN, json: draft })),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      const aJson = (await a.json()) as { cid: string; deduped?: boolean };
      const bJson = (await b.json()) as { cid: string; deduped?: boolean };
      expect(aJson.cid).toBe("bafytest");
      expect(bJson.cid).toBe("bafytest");
      // Exactly one of the two did the real pin; the other was deduped.
      expect([aJson.deduped === true, bJson.deduped === true].filter(Boolean).length).toBe(1);
      // And only one quota unit was spent across both.
      const third = await POST(
        pinReq({ token: GOOD_TOKEN, json: pageAs("dedupe-race-other", "a different draft") }),
      );
      expect(third.status).toBe(429);
    } finally {
      await restoreQuota(old);
    }
  });
});
