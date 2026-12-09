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
  pageJsonCacheKey,
} from "./ipfs-fetch";
import { getKvStore } from "./store";

const PAGE = { version: 1, blocks: [] };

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
  it("tries the configured gateway first, then the two public fallbacks", () => {
    process.env.NEXT_PUBLIC_IPFS_GATEWAY = "https://ipfs.io/ipfs/";
    expect(ipfsGateways()).toEqual([
      "https://ipfs.io/ipfs/",
      "https://cloudflare-ipfs.com/ipfs/",
      "https://gateway.pinata.cloud/ipfs/",
    ]);
  });

  it("dedupes a configured gateway that equals a fallback", () => {
    process.env.NEXT_PUBLIC_IPFS_GATEWAY = "https://cloudflare-ipfs.com/ipfs/";
    const gateways = ipfsGateways();
    expect(gateways).toHaveLength(2);
    expect(new Set(gateways).size).toBe(gateways.length);
    expect(gateways[0]).toBe("https://cloudflare-ipfs.com/ipfs/");
  });

  it("defaults the first gateway to ipfs.io when nothing is configured", () => {
    delete process.env.NEXT_PUBLIC_IPFS_GATEWAY;
    expect(ipfsGateways()[0]).toBe("https://ipfs.io/ipfs/");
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
    const f = vi.fn(async () => jsonResponse(PAGE));
    vi.stubGlobal("fetch", f);
    const first = await fetchPageJsonFromIpfs("QmTestCid");
    expect(first.data).toEqual(PAGE);
    expect(f).toHaveBeenCalledTimes(1);
    const second = await fetchPageJsonFromIpfs("QmTestCid");
    expect(second.data).toEqual(PAGE);
    expect(second.gateway).toBe("kv-cache");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a corrupt cache entry falls through to the gateways and is overwritten", async () => {
    await getKvStore().set(pageJsonCacheKey("QmTestCid"), "this is not json{", 60_000);
    const f = vi.fn(async () => jsonResponse(PAGE));
    vi.stubGlobal("fetch", f);
    const r = await fetchPageJsonFromIpfs("QmTestCid");
    expect(r.data).toEqual(PAGE);
    expect(f).toHaveBeenCalledTimes(1);
    // The good fetch overwrote the corrupt entry.
    expect(await getKvStore().get(pageJsonCacheKey("QmTestCid"))).toBe(JSON.stringify(PAGE));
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
