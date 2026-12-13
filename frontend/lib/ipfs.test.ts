import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  audioGatewayUrl,
  audioGatewayUrls,
  fetchPageJson,
  ipfsGatewayPrefixes,
  MAX_PAGE_JSON_BYTES,
} from "./ipfs";

// Regression test for the /forge production hang (2026-09-16): a gateway
// that accepts the connection and then stalls must be skipped after the
// per-gateway timeout — the page must never sit on "Resolving … on-chain"
// forever with no error.

function hangingFetch(_input: string | URL | Request, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
    // Never resolves on its own — simulates a stalled gateway.
  });
}

function okFetch(body: string) {
  return async (): Promise<Response> =>
    ({ ok: true, text: async () => body }) as Response;
}

describe("fetchPageJson gateway timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("skips a stalled gateway and succeeds on the next one", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(hangingFetch)
      .mockImplementationOnce(okFetch('{"theme":{}}'));
    const pending = fetchPageJson("QmTestStalled");
    // Hedged race: second gateway starts after the 1.5s stagger.
    await vi.advanceTimersByTimeAsync(2_000);
    const text = await pending;
    expect(text).toBe('{"theme":{}}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws instead of hanging when every gateway stalls", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(hangingFetch);
    const pending = fetchPageJson("QmTestAllStalled");
    const assertion = expect(pending).rejects.toThrow(/timed out/);
    // Hedged: all launched by 3s, each times out at 10s.
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
  });

  it("still surfaces non-timeout gateway failures as the last error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 429,
    } as Response);
    await expect(fetchPageJson("QmTest429")).rejects.toThrow(/429/);
  });
});

describe("fetchPageJson CID verification", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tries pinata first (audit G2)", async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: unknown) => {
      urls.push(String(input));
      return { ok: true, headers: { get: () => null }, text: async () => '{"theme":{}}' } as unknown as Response;
    });
    await fetchPageJson("QmTestCapOk");
    expect(urls).toHaveLength(1);
    expect(urls[0].startsWith("https://gateway.pinata.cloud/ipfs/")).toBe(true);
    expect(ipfsGatewayPrefixes()[0]).toBe("https://gateway.pinata.cloud/ipfs/");
  });

  it("skips a gateway serving wrong-CID bytes and succeeds on the next one", async () => {
    // V2 bytes under V1's CID on pinata, V1 bytes on the next gateway.
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: unknown) => {
      const u = String(input);
      const body = u.startsWith("https://gateway.pinata.cloud/ipfs/")
        ? '{"version":1,"blocks":[]}'
        : '{"version":1,"username":"alice","blocks":[]}';
      return { ok: true, headers: { get: () => null }, text: async () => body } as unknown as Response;
    });
    const text = await fetchPageJson("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1");
    expect(text).toBe('{"version":1,"username":"alice","blocks":[]}');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("throws instead of rendering bytes that match no gateway's CID", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return {
        ok: true,
        headers: { get: () => null },
        text: async () => '{"version":1,"blocks":[]}',
      } as unknown as Response;
    });
    await expect(
      fetchPageJson("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
    ).rejects.toThrow(/do not match CID/);
  });

  it("serves verified bytes for a real CID", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      text: async () => '{"version":1,"username":"alice","blocks":[]}',
    } as unknown as Response);
    await expect(
      fetchPageJson("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
    ).resolves.toBe('{"version":1,"username":"alice","blocks":[]}');
  });
});

describe("audioGatewayUrl", () => {
  it("is pinata-first and lists every gateway in try order", () => {
    const urls = audioGatewayUrls("QmTestAudio");
    expect(urls[0]).toBe("https://gateway.pinata.cloud/ipfs/QmTestAudio");
    expect(urls).toEqual(ipfsGatewayPrefixes().map((gw) => `${gw}QmTestAudio`));
    expect(audioGatewayUrl("QmTestAudio")).toBe(urls[0]);
  });
});
describe("fetchPageJson response size cap", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a body whose Content-Length declares over the cap, without reading it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: {
        get: (name: string) => (name === "content-length" ? String(MAX_PAGE_JSON_BYTES + 1) : null),
      },
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapLength")).rejects.toThrow(/too large/);
    // All three gateways were tried and each refused on the header alone.
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });

  it("refuses an oversize body read via text() (no stream available)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      text: async () => "x".repeat(MAX_PAGE_JSON_BYTES + 1),
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapText")).rejects.toThrow(/too large/);
  });

  it("abandons a streaming body mid-read once it passes the cap", async () => {
    // Fresh stream per gateway attempt: a real fetch returns a new
    // Response each time, so the mock must too (a consumed stream
    // re-read on the next gateway would yield "" instead of the cap).
    const makeStream = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("x".repeat(MAX_PAGE_JSON_BYTES + 1)));
          c.close();
        },
      });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => ({
      ok: true,
      headers: { get: () => null },
      body: makeStream(),
    }) as unknown as Response);
    await expect(fetchPageJson("QmTestCapStream")).rejects.toThrow(/too large/);
  });

  it("still returns a body under the cap", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      text: async () => '{"theme":{}}',
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapOk")).resolves.toBe('{"theme":{}}');
  });

  it("skips a gateway that returns an empty body instead of serving it as JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      text: async () => "",
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapEmpty")).rejects.toThrow(/empty body/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });
});
