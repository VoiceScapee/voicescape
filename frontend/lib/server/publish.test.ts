/**
 * lib/server/publish.js size-cap tests: publishPageJson must throw
 * "page JSON too large" before any network call when the document exceeds
 * PIN_MAX_PAGE_JSON_BYTES (default 1,048,576). No network, no Pinata.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_PAGE_JSON_BYTES,
  fetchPageJson,
  fetchPageJsonLegacy,
  maxPageJsonBytes,
  publishPageJson,
} from "./publish.js";

const SMALL_PAGE = { version: 1, username: "brandon", blocks: [] };

function bigPage(paddingChars: number) {
  return {
    version: 1,
    username: "brandon",
    blocks: [{ type: "bio", text: "x".repeat(paddingChars) }],
  };
}

afterEach(() => {
  delete process.env.PIN_MAX_PAGE_JSON_BYTES;
});

describe("maxPageJsonBytes", () => {
  it("defaults to 1,048,576 (1 MB)", () => {
    expect(maxPageJsonBytes()).toBe(1_048_576);
    expect(DEFAULT_MAX_PAGE_JSON_BYTES).toBe(1_048_576);
  });

  it("follows PIN_MAX_PAGE_JSON_BYTES when set", () => {
    process.env.PIN_MAX_PAGE_JSON_BYTES = "2048";
    expect(maxPageJsonBytes()).toBe(2048);
  });
});

describe("fetchPageJson response size cap", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.PIN_MAX_PAGE_JSON_BYTES;
  });

  it("refuses a body whose Content-Length declares over the cap, without reading it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "2097152" },
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapLength")).rejects.toThrow(/too large/);
  });

  it("refuses an oversize body read via text()", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => "x".repeat(DEFAULT_MAX_PAGE_JSON_BYTES + 1),
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapText")).rejects.toThrow(/too large/);
  });

  it("follows PIN_MAX_PAGE_JSON_BYTES for the fetch cap too", async () => {
    process.env.PIN_MAX_PAGE_JSON_BYTES = "100";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => "x".repeat(200),
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapEnv")).rejects.toThrow(/too large/);
  });

  it("returns the parsed page for a body under the cap", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => '{"version":1,"blocks":[]}',
    } as unknown as Response);
    await expect(fetchPageJson("QmTestCapOk")).resolves.toEqual({ version: 1, blocks: [] });
  });
});

describe("publishPageJson size cap", () => {
  it("throws 'page JSON too large' for an oversized document — before any network/PINATA check", async () => {
    process.env.PIN_MAX_PAGE_JSON_BYTES = "100";
    await expect(publishPageJson(bigPage(10_000))).rejects.toThrow(/page JSON too large/);
  });

  it("throws the oversized error even when the page is otherwise valid and PINATA_JWT is missing", async () => {
    process.env.PIN_MAX_PAGE_JSON_BYTES = "100";
    const err = await publishPageJson(bigPage(10_000)).catch((e: unknown) => e);
    expect(String(err)).toMatch(/page JSON too large/);
    expect(String(err)).not.toMatch(/PINATA_JWT/);
  });

  it("passes the size check for a small page (fails later on the missing PINATA_JWT, not on size)", async () => {
    await expect(publishPageJson(SMALL_PAGE)).rejects.toThrow(/PINATA_UNAVAILABLE/);
  });

  it("a page just under the configured cap passes the size check", async () => {
    // Under the 100-byte cap: hits the PINATA_JWT check instead of size.
    const page = { version: 1, username: "b", blocks: [] };
    const bytes = Buffer.byteLength(JSON.stringify(page), "utf8");
    expect(bytes).toBeLessThan(100);
    process.env.PIN_MAX_PAGE_JSON_BYTES = "100";
    await expect(publishPageJson(page)).rejects.toThrow(/PINATA_UNAVAILABLE/);
  });
});

describe("fetchPageJsonLegacy timeout + CID verification", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("times out a stalled gateway after 15s instead of hanging forever", async () => {
    // Audit G4: the legacy path previously had NO timeout at all.
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url: unknown, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          const sig = init?.signal;
          if (!sig || sig.aborted) {
            reject(new DOMException("aborted", "AbortError"));
            return;
          }
          sig.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        }),
    );
    const pending = fetchPageJsonLegacy("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1");
    const assertion = expect(pending).rejects.toThrow(/timed out after 15s/);
    await vi.advanceTimersByTimeAsync(16_000);
    await assertion;
  });

  it("rejects bytes that do not match the CID", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => '{"version":1,"blocks":[]}',
    } as unknown as Response);
    await expect(
      fetchPageJsonLegacy("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
    ).rejects.toThrow(/do not match the CID/);
  });

  it("serves verified bytes for a real CID", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => '{"version":1,"username":"alice","blocks":[]}',
    } as unknown as Response);
    await expect(
      fetchPageJsonLegacy("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1"),
    ).resolves.toEqual({ version: 1, username: "alice", blocks: [] });
  });
});
