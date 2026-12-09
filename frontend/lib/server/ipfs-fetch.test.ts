/**
 * Shared server-side multi-gateway IPFS fetch — unit tests (Phase 1,
 * 2026-11-29).
 *
 * No network: global fetch is stubbed per test. The helper must try
 * gateways in order until one serves valid JSON under the byte cap, and
 * must never serve an oversize / empty / HTML / invalid-JSON body as a
 * page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchPageJsonFromIpfs,
  ipfsGateways,
  MAX_IPFS_PAGE_JSON_BYTES,
  PAGE_JSON_NEGATIVE_TTL_MS,
  pageJsonCacheKey,
  pageJsonNegativeCacheKey,
} from "./ipfs-fetch";
import { getKvStore } from "./store";

const PAGE = { version: 1, blocks: [] };

/**
 * The real UnixFS CID of the exact bytes `JSON.stringify(PAGE)`
 * (`{"version":1,"blocks":[]}` — vector V2 in lib/ipfs-cid.test.ts).
 * Only bytes that re-derive to the requested CID are cached, so cache
 * tests must use a real CID, not "QmTestCid".
 */
const REAL_CID = "QmWYxpHQ6ijcgTgDgFfVGynSW2y2dWzczBBPMGmd2db9ye";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

function textResponse(text: string, contentLength: string | null = null) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === "content-length" ? contentLength : null) },
    text: async () => text,
  } as unknown as Response;
}

/** Fake streaming body: getReader() yields the given chunks, then done. */
function streamResponse(chunks: Uint8Array[]) {
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => {
          if (i >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[i++] };
        },
        releaseLock: () => {},
      }),
    },
  } as unknown as Response;
}

const enc = new TextEncoder();

let savedGatewayEnv: string | undefined;

beforeEach(async () => {
  savedGatewayEnv = process.env.NEXT_PUBLIC_IPFS_GATEWAY;
  // The page-JSON cache is keyed by CID and shared across tests in this
  // file (all fixtures use "QmTestCid") — clear it so each test reads
  // from its own stubbed gateways.
  await getKvStore().clearPrefix("agents:pagejson:");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await getKvStore().clearPrefix("agents:pagejson:");
  if (savedGatewayEnv === undefined) delete process.env.NEXT_PUBLIC_IPFS_GATEWAY;
  else process.env.NEXT_PUBLIC_IPFS_GATEWAY = savedGatewayEnv;
});

describe("ipfsGateways", () => {
  it("tries pinata first, then the configured gateway, then cloudflare", () => {
    process.env.NEXT_PUBLIC_IPFS_GATEWAY = "https://ipfs.io/ipfs/";
    expect(ipfsGateways()).toEqual([
      "https://gateway.pinata.cloud/ipfs/",
      "https://ipfs.io/ipfs/",
      "https://cloudflare-ipfs.com/ipfs/",
    ]);
  });

  it("dedupes a configured gateway that equals a fallback", () => {
    process.env.NEXT_PUBLIC_IPFS_GATEWAY = "https://cloudflare-ipfs.com/ipfs/";
    const gateways = ipfsGateways();
    expect(gateways).toEqual([
      "https://gateway.pinata.cloud/ipfs/",
      "https://cloudflare-ipfs.com/ipfs/",
    ]);
    expect(new Set(gateways).size).toBe(gateways.length);
    expect(gateways[0]).toBe("https://gateway.pinata.cloud/ipfs/");
  });

  it("defaults to pinata first when nothing is configured", () => {
    delete process.env.NEXT_PUBLIC_IPFS_GATEWAY;
    expect(ipfsGateways()).toEqual([
      "https://gateway.pinata.cloud/ipfs/",
      "https://ipfs.io/ipfs/",
      "https://cloudflare-ipfs.com/ipfs/",
    ]);
  });
});

describe("fetchPageJsonFromIpfs", () => {
  it("returns the first gateway's page and records one successful attempt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(PAGE)),
    );
    const r = await fetchPageJsonFromIpfs("QmTestCid");
    expect(r.data).toEqual(PAGE);
    expect(r.gateway).toBe(ipfsGateways()[0]);
    expect(r.attempts).toEqual([{ gateway: ipfsGateways()[0], ok: true }]);
  });

  it("falls back to the second gateway when the first fails (multi-gateway fallback)", async () => {
    const gateways = ipfsGateways();
    expect(gateways.length).toBeGreaterThanOrEqual(2);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.startsWith(gateways[0])) return jsonResponse({ error: "down" }, 500);
        if (u.startsWith(gateways[1])) return jsonResponse(PAGE);
        return jsonResponse({ error: "down" }, 500);
      }),
    );
    const r = await fetchPageJsonFromIpfs("QmTestCid");
    expect(r.data).toEqual(PAGE);
    expect(r.gateway).toBe(gateways[1]);
    expect(r.attempts).toHaveLength(2);
    expect(r.attempts[0].ok).toBe(false);
    expect(r.attempts[0].error).toMatch(/HTTP 500/);
    expect(r.attempts[1]).toEqual({ gateway: gateways[1], ok: true });
  });

  it("tries a caller-supplied firstGateway before the default list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.startsWith("https://custom.example/ipfs/")) return jsonResponse(PAGE);
        return jsonResponse({ error: "down" }, 500);
      }),
    );
    const r = await fetchPageJsonFromIpfs("QmTestCid", {
      firstGateway: "https://custom.example/ipfs/",
    });
    expect(r.data).toEqual(PAGE);
    expect(r.gateway).toBe("https://custom.example/ipfs/");
    expect(r.attempts).toHaveLength(1);
  });

  it("throws the last gateway's error when every gateway fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "down" }, 502)),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/HTTP 502/);
  });

  it("skips gateways serving HTML or invalid JSON and throws when all do", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.startsWith(ipfsGateways()[0])) return textResponse("<html><body>gateway error</body></html>");
        return textResponse("this is not json");
      }),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/invalid JSON/);
  });

  it("skips gateways serving an empty body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => textResponse("   ")));
    await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/empty body/);
  });

  it("refuses a body whose Content-Length declares over the cap, without reading it", async () => {
    const big = textResponse("{}", String(MAX_IPFS_PAGE_JSON_BYTES + 1));
    vi.stubGlobal("fetch", vi.fn(async () => big));
    await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/too large/);
  });

  it("refuses an oversize body read via text()", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => textResponse("x".repeat(200))),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid", { maxBytes: 100 })).rejects.toThrow(
      /too large/,
    );
  });

  it("refuses an oversize body read via a stream, abandoning it mid-stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => streamResponse([enc.encode("123456"), enc.encode("789012")])),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid", { maxBytes: 10 })).rejects.toThrow(
      /too large/,
    );
  });

  it("reads a body under the cap from a stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        streamResponse([enc.encode('{"version":'), enc.encode("1}")]),
      ),
    );
    const r = await fetchPageJsonFromIpfs("QmTestCid");
    expect(r.data).toEqual({ version: 1 });
  });

  it("supports json()-only fetch doubles (no body stream, no text())", async () => {
    // The shape the directory tests' IPFS mock returns: { ok, json } only.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => PAGE }) as unknown as Response),
    );
    const r = await fetchPageJsonFromIpfs("QmTestCid");
    expect(r.data).toEqual(PAGE);
  });

  it("refuses a json()-only body that serializes over the cap", async () => {
    const big = { pad: "x".repeat(200) };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => big }) as unknown as Response),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid", { maxBytes: 100 })).rejects.toThrow(
      /too large/,
    );
  });

  it("times out a stalled gateway and tries the next one", async () => {
    // A fetch that never resolves until its signal aborts.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { signal?: AbortSignal }) => {
        await new Promise<never>((_resolve, reject) => {
          const sig = init?.signal;
          if (!sig) return; // no signal: hang (test timeout guards this)
          if (sig.aborted) {
            reject(new DOMException("aborted", "AbortError"));
            return;
          }
          sig.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        });
      }),
    );
    await expect(fetchPageJsonFromIpfs("QmTestCid", { timeoutMs: 5 })).rejects.toThrow(
      /timed out after 0\.005s/,
    );
  });

  it("caches a fetched page by CID: the second read never touches the network", async () => {
    // Directory-build-timeout fix (2026-11-29): a page's bytes are
    // addressed by CID and never change, so a second read of the same
    // CID is a cache hit instead of a multi-gateway fetch (measured:
    // 9.7–12.9 s per agent on a cold build).
    // The fixture CID is the real UnixFS CID of the exact bytes served
    // (see lib/ipfs-cid.test.ts) — only verified bytes are cached, so
    // the cache test must serve bytes that re-derive to the CID.
    const f = vi.fn(async () => textResponse(JSON.stringify(PAGE)));
    vi.stubGlobal("fetch", f);
    const first = await fetchPageJsonFromIpfs(REAL_CID);
    expect(first.data).toEqual(PAGE);
    expect(first.verified).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    const second = await fetchPageJsonFromIpfs(REAL_CID);
    expect(second.data).toEqual(PAGE);
    expect(second.gateway).toBe("kv-cache");
    expect(second.verified).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a corrupt cache entry falls through to the gateways and is overwritten", async () => {
    await getKvStore().set(pageJsonCacheKey(REAL_CID), "this is not json{", 60_000);
    const f = vi.fn(async () => textResponse(JSON.stringify(PAGE)));
    vi.stubGlobal("fetch", f);
    const r = await fetchPageJsonFromIpfs(REAL_CID);
    expect(r.data).toEqual(PAGE);
    expect(r.verified).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    // The good fetch overwrote the corrupt entry.
    expect(await getKvStore().get(pageJsonCacheKey(REAL_CID))).toBe(JSON.stringify(PAGE));
  });

  it("rejects bytes that do not match the CID on every gateway and never caches them", async () => {
    // Audit M10/G1: a gateway returning well-formed wrong JSON must
    // never be cached and served as that CID's page for 7 days.
    // Here every gateway serves V2's bytes under V1's CID.
    vi.stubGlobal("fetch", vi.fn(async () => textResponse('{"version":1,"blocks":[]}')));
    await expect(
      fetchPageJsonFromIpfs("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
    ).rejects.toThrow(/do not match CID/);
    expect(
      await getKvStore().get(
        pageJsonCacheKey("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
      ),
    ).toBeNull();
  });

  it("skips a gateway serving wrong-CID bytes and succeeds on the next one", async () => {
    const gateways = ipfsGateways();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.startsWith(gateways[0])) return textResponse('{"version":1,"blocks":[]}');
        return textResponse('{"version":1,"username":"alice","blocks":[]}');
      }),
    );
    const r = await fetchPageJsonFromIpfs("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1");
    expect(r.data).toEqual({ version: 1, username: "alice", blocks: [] });
    expect(r.gateway).toBe(gateways[1]);
    expect(r.verified).toBe(true);
    expect(r.attempts[0].ok).toBe(false);
    expect(r.attempts[0].error).toMatch(/do not match CID/);
  });

  it("serves unverifiable bytes but never caches them", async () => {
    // A CID that does not parse cannot be verified: availability is
    // kept (the bytes are served) but nothing unverified may become a
    // 7-day cache entry.
    const f = vi.fn(async () => textResponse(JSON.stringify(PAGE)));
    vi.stubGlobal("fetch", f);
    const first = await fetchPageJsonFromIpfs("QmTestCid");
    expect(first.data).toEqual(PAGE);
    expect(first.verified).toBe(false);
    const second = await fetchPageJsonFromIpfs("QmTestCid");
    expect(second.data).toEqual(PAGE);
    expect(second.gateway).not.toBe("kv-cache");
    expect(f).toHaveBeenCalledTimes(2);
    expect(await getKvStore().get(pageJsonCacheKey("QmTestCid"))).toBeNull();
  });

  it("serves a json()-only body unverified and never caches it", async () => {
    // A fetch double with no raw body cannot be CID-verified (the text
    // is a re-serialization, not the pinned bytes): serve, don't cache.
    const f = vi.fn(async () => ({ ok: true, json: async () => PAGE }) as unknown as Response);
    vi.stubGlobal("fetch", f);
    const r = await fetchPageJsonFromIpfs(REAL_CID);
    expect(r.data).toEqual(PAGE);
    expect(r.verified).toBe(false);
    expect(await getKvStore().get(pageJsonCacheKey(REAL_CID))).toBeNull();
  });

  describe("negative caching (audit G10)", () => {
    it("the negative window is 5 minutes", () => {
      expect(PAGE_JSON_NEGATIVE_TTL_MS).toBe(5 * 60_000);
    });

    it("a failed fetch is not retried within the window: the second call throws without touching the network", async () => {
      // A dead CID re-requested on every directory build or page load
      // used to re-pay the full multi-gateway fan-out (3 x up-to-15 s)
      // each time; now the failure is remembered and the repeat fails
      // fast with the same error.
      const f = vi.fn(async () => jsonResponse({ error: "down" }, 502));
      vi.stubGlobal("fetch", f);
      await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/HTTP 502/);
      expect(f).toHaveBeenCalledTimes(ipfsGateways().length);
      // The marker holds the failure message — no page bytes.
      const marker = await getKvStore().get(pageJsonNegativeCacheKey("QmTestCid"));
      expect(marker).toMatch(/HTTP 502/);
      await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(
        /HTTP 502.*negative cache/,
      );
      expect(f).toHaveBeenCalledTimes(ipfsGateways().length);
    });

    it("after the marker expires the next call retries the gateways and succeeds", async () => {
      // Expiry is by KV TTL; deleting the marker simulates the window
      // passing (the in-memory test store honors TTLs but no test waits
      // 5 minutes).
      const failing = vi.fn(async () => jsonResponse({ error: "down" }, 502));
      vi.stubGlobal("fetch", failing);
      await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/HTTP 502/);
      await getKvStore().del(pageJsonNegativeCacheKey("QmTestCid"));
      const succeeding = vi.fn(async () => textResponse(JSON.stringify(PAGE)));
      vi.stubGlobal("fetch", succeeding);
      const r = await fetchPageJsonFromIpfs("QmTestCid");
      expect(r.data).toEqual(PAGE);
      expect(succeeding).toHaveBeenCalledTimes(1);
      // A success leaves no marker behind to block the next read.
      expect(await getKvStore().get(pageJsonNegativeCacheKey("QmTestCid"))).toBeNull();
    });

    it("a corrupt negative marker falls through to the gateways", async () => {
      await getKvStore().set(pageJsonNegativeCacheKey("QmTestCid"), "this is not json{", 60_000);
      const f = vi.fn(async () => textResponse(JSON.stringify(PAGE)));
      vi.stubGlobal("fetch", f);
      const r = await fetchPageJsonFromIpfs("QmTestCid");
      expect(r.data).toEqual(PAGE);
      expect(f).toHaveBeenCalledTimes(1);
    });

    it("a negative marker for one CID does not block another CID", async () => {
      const gateways = ipfsGateways();
      const f = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("QmTestCid")) return jsonResponse({ error: "down" }, 502);
        return textResponse(JSON.stringify(PAGE));
      });
      vi.stubGlobal("fetch", f);
      await expect(fetchPageJsonFromIpfs("QmTestCid")).rejects.toThrow(/HTTP 502/);
      const r = await fetchPageJsonFromIpfs("QmOtherCid");
      expect(r.data).toEqual(PAGE);
      expect(r.gateway).toBe(gateways[0]);
    });
  });
});

describe("fetchPageJsonFromIpfs — skipCache (?fresh=1 support)", () => {
  const CID = "QmFreshTestCid";
  const STALE = { version: 1, blocks: [], marker: "stale-kv" };
  const LIVE = { version: 1, blocks: [], marker: "live-gateway" };

  async function seedStaleKv() {
    await getKvStore().set(pageJsonCacheKey(CID), JSON.stringify(STALE), 7 * 24 * 60 * 60_000);
  }

  function gatewayServesLive() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => textResponse(JSON.stringify(LIVE))),
    );
  }

  it("serves the KV hit by default: a seeded stale entry wins over the gateways", async () => {
    await seedStaleKv();
    gatewayServesLive();
    const res = await fetchPageJsonFromIpfs(CID);
    expect((res.data as { marker: string }).marker).toBe("stale-kv");
    expect(res.gateway).toBe("kv-cache");
  });

  it("skipCache bypasses the seeded stale KV entry and reads the gateway live", async () => {
    await seedStaleKv();
    gatewayServesLive();
    const res = await fetchPageJsonFromIpfs(CID, { skipCache: true });
    expect((res.data as { marker: string }).marker).toBe("live-gateway");
    expect(res.gateway).not.toBe("kv-cache");
  });
});
