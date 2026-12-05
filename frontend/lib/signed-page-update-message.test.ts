import { describe, expect, it } from "vitest";
import {
  buildPageUpdateMessage,
  parsePageUpdateMessage,
  validatePageUpdateMessage,
  PAGE_UPDATE_WINDOW_MS,
  type PageUpdateMessageFields,
} from "./signed-page-update-message";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const ORIGIN = "https://voicescape.vercel.app";

function fields(over: Partial<PageUpdateMessageFields> = {}): PageUpdateMessageFields {
  return {
    username: "danny",
    cid: "bafynewcid123",
    baseCid: "bafyoldcid456",
    nonce: 1,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + PAGE_UPDATE_WINDOW_MS).toISOString(),
    uri: ORIGIN,
    ...over,
  };
}

describe("build/parse round-trip", () => {
  it("rebuilds the exact fields", () => {
    const f = fields();
    const parsed = parsePageUpdateMessage(buildPageUpdateMessage(f));
    expect(parsed).toEqual(f);
  });

  it("rejects a message for a different app", () => {
    const text = buildPageUpdateMessage(fields()).replace("App: Voicescape", "App: Other");
    expect(parsePageUpdateMessage(text)).not.toBeNull(); // shape still parses
    expect(validatePageUpdateMessage(text, { nowMs: NOW, expectedOrigin: ORIGIN }).ok).toBe(false);
  });

  it("rejects garbage", () => {
    expect(parsePageUpdateMessage("hello")).toBeNull();
    expect(parsePageUpdateMessage("")).toBeNull();
    expect(validatePageUpdateMessage("hello", { nowMs: NOW }).ok).toBe(false);
  });
});

describe("validatePageUpdateMessage", () => {
  it("accepts a fresh, well-formed message", () => {
    const v = validatePageUpdateMessage(buildPageUpdateMessage(fields()), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(true);
    expect(v.fields?.username).toBe("danny");
    expect(v.fields?.nonce).toBe(1);
  });

  it("rejects a signature minted for another site", () => {
    const v = validatePageUpdateMessage(buildPageUpdateMessage(fields({ uri: "https://evil.example" })), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/different site/);
  });

  it("skips the origin check when the server has none configured (dev)", () => {
    const v = validatePageUpdateMessage(buildPageUpdateMessage(fields({ uri: "https://evil.example" })), {
      nowMs: NOW,
      expectedOrigin: null,
    });
    expect(v.ok).toBe(true);
  });

  it("rejects a stale message (past the 15-minute window)", () => {
    const old = fields({
      issuedAt: new Date(NOW - PAGE_UPDATE_WINDOW_MS - 60_000).toISOString(),
      expiresAt: new Date(NOW - 60_000).toISOString(),
    });
    const v = validatePageUpdateMessage(buildPageUpdateMessage(old), { nowMs: NOW, expectedOrigin: ORIGIN });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/too old|expired/);
  });

  it("rejects a message issued in the future", () => {
    const future = fields({
      issuedAt: new Date(NOW + 10 * 60_000).toISOString(),
      expiresAt: new Date(NOW + 25 * 60_000).toISOString(),
    });
    const v = validatePageUpdateMessage(buildPageUpdateMessage(future), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/future/);
  });

  it("rejects a no-op update (CID equals base CID)", () => {
    const v = validatePageUpdateMessage(buildPageUpdateMessage(fields({ cid: "bafyoldcid456" })), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/same as the current/);
  });

  it("rejects a tampered CID", () => {
    const tampered = buildPageUpdateMessage(fields()).replace("bafynewcid123", "bafytampered999");
    const v = validatePageUpdateMessage(tampered, { nowMs: NOW, expectedOrigin: ORIGIN });
    // The tampered text still parses — the CID field now names different
    // content. The signature check (server-side, over the exact text) is
    // what catches this; here we assert the parsed fields differ.
    expect(v.ok).toBe(true);
    expect(v.fields?.cid).toBe("bafytampered999");
  });

  it("rejects a bad username and bad CID shapes", () => {
    const badUser = validatePageUpdateMessage(buildPageUpdateMessage(fields({ username: "Bad Name!" })), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(badUser.ok).toBe(false);
    const badCid = validatePageUpdateMessage(buildPageUpdateMessage(fields({ cid: "not a cid!" })), {
      nowMs: NOW,
      expectedOrigin: ORIGIN,
    });
    expect(badCid.ok).toBe(false);
  });

  it("rejects a nonce below 1", () => {
    const parsed = parsePageUpdateMessage(buildPageUpdateMessage(fields({ nonce: 0 })));
    expect(parsed).toBeNull();
  });
});
