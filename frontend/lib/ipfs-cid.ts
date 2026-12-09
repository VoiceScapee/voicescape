/**
 * CID verification for IPFS fetches (audit M10/G1, Dec 9 2026).
 *
 * A gateway returning well-formed wrong JSON for a CID used to be cached
 * in KV for 7 days and served as that CID's page (`lib/server/ipfs-fetch.ts`
 * keyed the cache by CID only, with zero hash checks). This module closes
 * that hole: the bytes a gateway serves are re-derived to the requested
 * CID before anything is cached or trusted.
 *
 * How a page CID is built (proven live Dec 9 2026 against danny's page,
 * QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML, fetched from Pinata):
 * Pinata's pinJSONToIPFS stores the JSON as a UnixFS file, so the CID is
 * NOT the hash of the raw JSON bytes — it is the CIDv0 of a dag-pb node
 * wrapping one UnixFS chunk:
 *
 *   UnixFS Data  = { Type: File (2), Data: <raw bytes>, filesize: <len> }
 *   PBNode       = { Data: <UnixFS Data>, Links: [] }
 *   CID          = base58btc( sha2-256( PBNode ) )
 *
 * A naive "hash the bytes" check fails every real page (the raw-byte hash
 * of danny's page is QmdcCtPowrtsgW7oU57Z6pgABd3Cajckfwx4h7QfzKAnbf, not the
 * pinned CID). The reconstruction above reproduces the pinned CID exactly.
 * It only holds for single-chunk files (<= 262,144 bytes, the go-ipfs /
 * js-ipfs default chunk size): larger files are chunked into a linked
 * DAG the importer builds, which this module does not reconstruct —
 * those are reported `unverifiable` instead of guessed at. Real pages
 * are ~3 KB; the 1 MB pin cap is a ceiling, not a norm.
 *
 * Verification outcomes:
 * - `verified` — the bytes re-derive to the requested CID. Safe to cache.
 * - `mismatch` — the bytes are well-formed but name a different CID.
 *   The gateway is lying or confused: treat it as a failed gateway and
 *   NEVER cache the bytes.
 * - `unverifiable` — the CID cannot be checked from here (unparseable
 *   CID, a hash function other than sha2-256, a dag-pb file over one
 *   chunk, a json()-only body with no raw bytes). Serve the bytes
 *   (availability) but NEVER cache them — an unverified byte string must
 *   not become a 7-day KV entry.
 *
 * Browser-safe: `multiformats` (root import — its subpath exports carry
 * no "types" condition, so `multiformats/cid` does not type-check — the
 * root entry point does) plus `@noble/hashes` for sha256, both direct
 * dependencies. No Node imports. Used by the server page-JSON path
 * (`lib/server/ipfs-fetch.ts`), the client page-JSON path (`lib/ipfs.ts`),
 * and the `publish.js` legacy path.
 */

import { CID, digest } from "multiformats";
import { sha256 } from "@noble/hashes/sha256";

/** Multihash code for sha2-256 (multicodec table, stable). */
const SHA256_CODE = 0x12;

/** Codec numbers (multicodec table). */
const CODEC_RAW = 0x55;
const CODEC_DAG_PB = 0x70;

/**
 * Max bytes in one UnixFS chunk (go-ipfs / js-ipfs importer default,
 * 256 KiB). A file at or under this size is a single dag-pb node; above
 * it the importer builds a linked DAG this module does not reconstruct.
 */
export const IPFS_UNIXFS_CHUNK_SIZE = 262_144;

export type CidVerification =
  | { status: "verified" }
  | {
      status: "mismatch";
      /** The requested CID. */
      expected: string;
      /** The CID the served bytes actually re-derive to. */
      actual: string;
    }
  | {
      status: "unverifiable";
      /** Why the CID could not be checked (never a cacheable verdict). */
      reason: string;
    };

/** Protobuf varint encoding (non-negative integers only). */
function varint(value: number): number[] {
  const out: number[] = [];
  let n = value;
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

/** Protobuf field with a varint value. */
function fieldVarint(field: number, value: number): Uint8Array {
  return Uint8Array.from([(field << 3) | 0, ...varint(value)]);
}

/** Protobuf field with a length-delimited (bytes) value. */
function fieldBytes(field: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + varint(data.length).length + data.length);
  out[0] = (field << 3) | 2;
  out.set(varint(data.length), 1);
  out.set(data, 1 + varint(data.length).length);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * The dag-pb node bytes for a single-chunk UnixFS file holding `bytes`:
 * PBNode{ Data: UnixFS{ Type: File, Data: bytes, filesize: len } }.
 * Proven to reproduce Pinata's pinJSONToIPFS CIDs (see module doc).
 */
function singleChunkUnixfsNode(bytes: Uint8Array): Uint8Array {
  const unixfsData = concat([
    fieldVarint(1, 2), // UnixFS Data.Type = File
    fieldBytes(2, bytes), // UnixFS Data.Data = raw file bytes
    fieldVarint(3, bytes.length), // UnixFS Data.filesize
  ]);
  return fieldBytes(1, unixfsData); // PBNode.Data
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Re-derive the requested CID from the served `bytes` and compare.
 * Never throws: anything that cannot be checked is `unverifiable`.
 */
export async function verifyCidBytes(
  cid: string,
  bytes: Uint8Array,
): Promise<CidVerification> {
  let parsed: CID;
  try {
    parsed = CID.parse(cid);
  } catch {
    return { status: "unverifiable", reason: `not a parseable CID: ${cid}` };
  }
  if (parsed.multihash.code !== SHA256_CODE) {
    return {
      status: "unverifiable",
      reason: `unsupported multihash 0x${parsed.multihash.code.toString(16)} (only sha2-256 is verified)`,
    };
  }

  let derived: ReturnType<typeof digest.create>;
  try {
    if (parsed.code === CODEC_RAW) {
      // Raw codec: the CID is the hash of the bytes themselves.
      derived = digest.create(SHA256_CODE, sha256(bytes));
    } else if (parsed.code === CODEC_DAG_PB) {
      if (bytes.length > IPFS_UNIXFS_CHUNK_SIZE) {
        return {
          status: "unverifiable",
          reason: `dag-pb file over one UnixFS chunk (${bytes.length} bytes; multi-chunk DAGs are not reconstructed)`,
        };
      }
      derived = digest.create(SHA256_CODE, sha256(singleChunkUnixfsNode(bytes)));
    } else {
      // dag-cbor, dag-json and friends store the bytes directly: the
      // CID is the hash of the raw bytes under that codec.
      derived = digest.create(SHA256_CODE, sha256(bytes));
    }
  } catch (e) {
    return {
      status: "unverifiable",
      reason: `could not re-derive CID: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (bytesEqual(derived.digest, parsed.multihash.digest)) {
    return { status: "verified" };
  }
  let actual: string;
  try {
    actual = CID.create(parsed.version, parsed.code, derived).toString();
  } catch {
    actual = "(could not render derived CID)";
  }
  return { status: "mismatch", expected: parsed.toString(), actual };
}
