import { describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  decodeSignatureMap,
  getEffectivePage,
  SignedUpdateSignTimeoutError,
  SignedUpdateSignUnavailableError,
  signPageUpdateMessage,
  PAGE_UPDATE_WINDOW_MS,
} from "./signed-page-updates";
import { buildPageUpdateMessage } from "./signed-page-update-message";

/** Minimal hand-encoded protobuf helpers (mirrors the decoder's format). */
function varint(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}
function lenField(field: number, bytes: number[]): number[] {
  return [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];
}
function b64(bytes: number[]): string {
  return Buffer.from(bytes).toString("base64");
}

const ED_SIG = Array.from({ length: 64 }, (_, i) => (i * 7 + 3) & 0xff);
const ECDSA_SIG = Array.from({ length: 64 }, (_, i) => (i * 11 + 5) & 0xff);

/** One SignaturePair with the signature in the given field (3 = ed25519, 7 = ECDSA). */
function pair(field: number, sig: number[]): number[] {
  // accountId "0.0.12345" as a length-delimited sub-message (field 2),
  // then the signature bytes.
  const accountId = lenField(2, [...varint(0), ...varint(0), ...varint(12345)]);
  return [...accountId, ...lenField(field, sig)];
}

describe("decodeSignatureMap", () => {
  it("decodes an ed25519 signature (field 3)", () => {
    const map = b64(lenField(1, pair(3, ED_SIG)));
    expect(bytesToHex(decodeSignatureMap(map))).toBe(bytesToHex(Uint8Array.from(ED_SIG)));
  });

  it("decodes an ECDSA signature (field 7)", () => {
    const map = b64(lenField(1, pair(7, ECDSA_SIG)));
    expect(bytesToHex(decodeSignatureMap(map))).toBe(bytesToHex(Uint8Array.from(ECDSA_SIG)));
  });

  it("picks the first 64-byte signature across multiple pairs", () => {
    const map = b64([...lenField(1, pair(3, ED_SIG)), ...lenField(1, pair(7, ECDSA_SIG))]);
    expect(bytesToHex(decodeSignatureMap(map))).toBe(bytesToHex(Uint8Array.from(ED_SIG)));
  });

  it("throws when there is no 64-byte signature", () => {
    const short = b64(lenField(1, pair(3, [1, 2, 3])));
    expect(() => decodeSignatureMap(short)).toThrow(/no 64-byte signature/);
    expect(() => decodeSignatureMap("")).toThrow();
    expect(() => decodeSignatureMap("!!!not-base64")).toThrow();
  });
});

describe("signPageUpdateMessage", () => {
  const NOW = Date.parse("2026-12-05T12:00:00.000Z");
  const fields = {
    username: "danny",
    cid: "bafynewcid123",
    baseCid: "bafyonchaincid1",
    nonce: 1,
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + PAGE_UPDATE_WINDOW_MS).toISOString(),
    uri: "https://voicescape.vercel.app",
  };

  it("builds the message and returns the decoded hex signature", async () => {
    const connector = {
      signMessage: vi
        .fn()
        .mockResolvedValue({ result: { signatureMap: b64(lenField(1, pair(3, ED_SIG))) } }),
    };
    const res = await signPageUpdateMessage({
      connector: connector as never,
      signerAccountId: "0.0.12345",
      fields,
    });
    expect(res.message).toBe(buildPageUpdateMessage(fields));
    expect(res.signatureHex).toBe(bytesToHex(Uint8Array.from(ED_SIG)));
    expect(connector.signMessage).toHaveBeenCalledWith({
      signerAccountId: "hedera:mainnet:0.0.12345",
      message: buildPageUpdateMessage(fields),
    });
  });

  it("throws a typed timeout when the wallet never answers", async () => {
    const connector = {
      signMessage: vi.fn().mockImplementation(() => new Promise(() => {})),
    };
    await expect(
      signPageUpdateMessage({
        connector: connector as never,
        signerAccountId: "0.0.12345",
        fields,
        timeoutMs: 10,
      }),
    ).rejects.toBeInstanceOf(SignedUpdateSignTimeoutError);
  });

  it("throws a typed error when the wallet cannot sign messages", async () => {
    await expect(
      signPageUpdateMessage({ connector: {} as never, signerAccountId: "0.0.12345", fields }),
    ).rejects.toBeInstanceOf(SignedUpdateSignUnavailableError);
  });

  it("lets a user rejection through unchanged", async () => {
    const connector = {
      signMessage: vi.fn().mockRejectedValue(new Error("user rejected")),
    };
    await expect(
      signPageUpdateMessage({ connector: connector as never, signerAccountId: "0.0.12345", fields }),
    ).rejects.toThrow("user rejected");
  });
});

describe("getEffectivePage", () => {
  const SUMMARY = {
    found: true,
    username: "danny",
    cid: "bafynewcid123",
    baseCid: "bafyonchaincid1",
    nonce: 3,
    updatedAtMs: 1796440000000,
    nextNonce: 4,
    source: "signed" as const,
    signerAccountId: "0.0.12345",
    signature: "ab".repeat(64),
    message: "Voicescape wants you to update your page:\n\ndanny",
  };

  function stubFetch(body: unknown, ok = true) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok, json: async () => body }) as never),
    );
  }

  it("returns the signed CID and the summary when the base CID matches", async () => {
    stubFetch(SUMMARY);
    const out = await getEffectivePage("danny", "bafyonchaincid1");
    expect(out.cid).toBe("bafynewcid123");
    expect(out.signedUpdate?.nonce).toBe(3);
    expect(out.signedUpdate?.signerAccountId).toBe("0.0.12345");
    vi.unstubAllGlobals();
  });

  it("returns the on-chain CID with no record when the base CID moved", async () => {
    stubFetch(SUMMARY);
    const out = await getEffectivePage("danny", "bafyonchaincid2");
    expect(out.cid).toBe("bafyonchaincid2");
    expect(out.signedUpdate).toBeNull();
    vi.unstubAllGlobals();
  });

  it("falls open to the on-chain CID when the record fetch throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    const out = await getEffectivePage("danny", "bafyonchaincid1");
    expect(out.cid).toBe("bafyonchaincid1");
    expect(out.signedUpdate).toBeNull();
    vi.unstubAllGlobals();
  });

  it("returns the on-chain CID with no record when no update exists", async () => {
    stubFetch({ found: false, nextNonce: 1 }, false);
    const out = await getEffectivePage("danny", "bafyonchaincid1");
    expect(out.cid).toBe("bafyonchaincid1");
    expect(out.signedUpdate).toBeNull();
    vi.unstubAllGlobals();
  });
});
