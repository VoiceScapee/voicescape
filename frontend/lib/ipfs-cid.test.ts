/**
 * CID verification unit tests (audit M10/G1, Dec 9 2026).
 *
 * Vectors were produced by an independent one-off script (not by the
 * module under test) and cross-checked live: the danny vector is the
 * exact bytes Pinata served Dec 9 2026 for the live signed-update CID
 * QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML (fixture file, public
 * page content). A naive "hash the raw bytes" check fails that vector —
 * the raw-byte hash is QmdcCtPowrtsgW7oU57Z6pgABd3Cajckfwx4h7QfzKAnbf —
 * because Pinata stores page JSON as a single-chunk UnixFS file; the
 * module must reproduce the UnixFS wrapping to verify.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { verifyCidBytes, IPFS_UNIXFS_CHUNK_SIZE } from "./ipfs-cid";

const enc = new TextEncoder();

describe("verifyCidBytes", () => {
  it("verifies a CIDv0 page JSON (small vector)", async () => {
    const bytes = enc.encode('{"version":1,"username":"alice","blocks":[]}');
    const r = await verifyCidBytes("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1", bytes);
    expect(r).toEqual({ status: "verified" });
  });

  it("verifies the live danny page bytes against the live pinned CID", async () => {
    const bytes = readFileSync(
      new URL("./ipfs-cid-danny-fixture.json", import.meta.url),
    );
    const r = await verifyCidBytes(
      "QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML",
      bytes,
    );
    expect(r).toEqual({ status: "verified" });
  });

  it("verifies a CIDv1 dag-pb of the same bytes", async () => {
    const bytes = enc.encode('{"version":1,"username":"alice","blocks":[]}');
    const r = await verifyCidBytes(
      "bafybeicyjto7i2kxm24lgsxfhbfxi5atp3sbmjxlploquepvhdaksglfma",
      bytes,
    );
    expect(r).toEqual({ status: "verified" });
  });

  it("verifies a raw-codec CIDv1 (hash of the bytes themselves)", async () => {
    const bytes = enc.encode('{"version":1,"username":"alice","blocks":[]}');
    const r = await verifyCidBytes(
      "bafkreidgervbpe6mwgv2wtqe3zcpd72quod5fjjesdybxdtxanz5wziute",
      bytes,
    );
    expect(r).toEqual({ status: "verified" });
  });

  it("reports mismatch when the bytes name a different CID", async () => {
    // V2 bytes served under V1's CID: well-formed JSON, wrong content.
    const bytes = enc.encode('{"version":1,"blocks":[]}');
    const r = await verifyCidBytes("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1", bytes);
    expect(r.status).toBe("mismatch");
    if (r.status !== "mismatch") return;
    expect(r.expected).toBe("QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1");
    expect(r.actual).toBe("QmWYxpHQ6ijcgTgDgFfVGynSW2y2dWzczBBPMGmd2db9ye");
  });

  it("reports mismatch for a one-byte tamper of the live danny page", async () => {
    const bytes = Buffer.from(
      readFileSync(new URL("./ipfs-cid-danny-fixture.json", import.meta.url)),
    );
    bytes[10] ^= 1;
    const r = await verifyCidBytes(
      "QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML",
      bytes,
    );
    expect(r.status).toBe("mismatch");
  });

  it("reports unverifiable for a CID that does not parse (never a throw)", async () => {
    const r = await verifyCidBytes("QmTestCid", enc.encode("{}"));
    expect(r.status).toBe("unverifiable");
  });

  it("reports unverifiable for a dag-pb file over one UnixFS chunk", async () => {
    const bytes = new Uint8Array(IPFS_UNIXFS_CHUNK_SIZE + 1);
    const r = await verifyCidBytes(
      "QmUHLZvjh8yNPbrfoTP8XU5wPUivkysQKjTuoeQ7PiPjD1",
      bytes,
    );
    expect(r.status).toBe("unverifiable");
    if (r.status === "unverifiable") {
      expect(r.reason).toMatch(/over one UnixFS chunk/);
    }
  });
});
