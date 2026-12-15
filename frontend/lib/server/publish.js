/**
 * @fileoverview IPFS helper module for Project Voicescape (server-side).
 *
 * Publishes a Voicescape page's JSON content to IPFS via Pinata and fetches
 * it back from an IPFS gateway. The blockchain only stores the resulting CID
 * (username -> CID registry); all page content lives on IPFS.
 *
 * Pinning strategy: Pinata-only. The web3.storage legacy token API was
 * sunset (its successor Storacha uses UCAN auth + CAR uploads, a much bigger
 * integration); shipping an unverified fallback would be worse than none.
 *
 * Plain ESM JavaScript, zero runtime dependencies — uses global `fetch`
 * (Node 18+). Imported by the Next.js `/api/pin` route; also usable
 * standalone from Node scripts.
 *
 * @module @voicescape/ipfs
 */

/**
 * A single content block on a Voicescape page.
 * @typedef {object} PageBlock
 * @property {string} type - Block type (e.g. "hero", "text", "image", "links").
 * @property {string} [title] - Optional block title.
 * @property {*} [data] - Block payload.
 */

/**
 * The canonical shape of a Voicescape page document.
 * @typedef {object} VoicescapePage
 * @property {string} version - Schema version (e.g. "1.0.0").
 * @property {string} username - Page owner's username.
 * @property {PageBlock[]} blocks - Ordered content blocks.
 * @property {string} [updatedAt] - ISO-8601 last-modified timestamp.
 * @property {*} [theme] - Optional theme/profile styling data.
 */

/**
 * Result of a successful publish.
 * @typedef {object} PublishResult
 * @property {string} cid - The IPFS content identifier of the pinned JSON.
 * @property {string} provider - Which provider pinned it ("pinata").
 * @property {number} [pinSize] - Byte size reported by the provider, when available.
 */

/**
 * Default IPFS gateway host (no protocol) used when none is configured.
 * Pinata (audit G2, Dec 9 2026): ipfs.io 403s and cloudflare fails on
 * every cold read of our pages, pinata serves in ~5–6 s.
 */
const DEFAULT_GATEWAY = "gateway.pinata.cloud";

/** Env var names used by this module. */
const ENV = {
  PINATA_JWT: "PINATA_JWT",
  IPFS_GATEWAY: "IPFS_GATEWAY",
  PIN_MAX_PAGE_JSON_BYTES: "PIN_MAX_PAGE_JSON_BYTES",
};

/** Default max pinned page JSON: 1 MB. Pages are small; this is a generous ceiling. */
export const DEFAULT_MAX_PAGE_JSON_BYTES = 1_048_576;

/**
 * Max page-JSON byte size the server will pin, from PIN_MAX_PAGE_JSON_BYTES
 * (default 1,048,576). Pinata's free tier is finite — without a cap an
 * authenticated wallet could burn the whole allowance one request at a time.
 */
export function maxPageJsonBytes() {
  const raw = process.env[ENV.PIN_MAX_PAGE_JSON_BYTES];
  if (raw && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return DEFAULT_MAX_PAGE_JSON_BYTES;
}

/**
 * Validate that an object looks like a Voicescape page document.
 * Throws a descriptive Error on the first problem found.
 *
 * @param {*} pageObj - The candidate page object.
 * @returns {VoicescapePage} The same object, typed as a VoicescapePage.
 * @throws {Error} If the object is not a valid Voicescape page.
 */
export function validatePageJson(pageObj) {
  if (pageObj === null || typeof pageObj !== "object" || Array.isArray(pageObj)) {
    throw new Error(
      "Invalid Voicescape page: expected a plain object, got " +
        (Array.isArray(pageObj) ? "array" : typeof pageObj),
    );
  }
  if (pageObj.version !== 1 && pageObj.version !== "1" && pageObj.version !== "1.0.0") {
    throw new Error(
      'Invalid Voicescape page: "version" must be 1 (number) or "1"/"1.0.0" (string).',
    );
  }
  if (typeof pageObj.username !== "string" || pageObj.username.trim() === "") {
    throw new Error(
      'Invalid Voicescape page: missing or empty "username" (string).',
    );
  }
  if (!Array.isArray(pageObj.blocks)) {
    throw new Error(
      'Invalid Voicescape page: "blocks" must be an array of content blocks.',
    );
  }
  return /** @type {VoicescapePage} */ (pageObj);
}

/**
 * Very light CID sanity check: non-empty string without path separators or
 * whitespace. This only guards against obvious garbage being interpolated
 * into the gateway URL — full CID validation happens server-side.
 *
 * @param {string} cid
 * @returns {boolean}
 */
function looksLikeCid(cid) {
  return (
    typeof cid === "string" &&
    cid.length > 0 &&
    /^[A-Za-z0-9]+$/.test(cid)
  );
}

/**
 * Pin the page JSON to IPFS via Pinata's pinJSONToIPFS REST endpoint.
 *
 * Verified endpoint shape (Pinata docs):
 *   POST https://api.pinata.cloud/pinning/pinJSONToIPFS
 *   Headers: Authorization: Bearer <JWT>, Content-Type: application/json
 *   Body: { pinataContent, pinataMetadata: { name }, pinataOptions }
 *   Success: 200 + { IpfsHash, PinSize, Timestamp }
 *
 * @param {VoicescapePage} page - Validated page object.
 * @param {string} jwt - Pinata JWT (from PINATA_JWT).
 * @returns {Promise<PublishResult>}
 * @throws {Error} On non-2xx responses or network failure.
 */
async function pinViaPinata(page, jwt) {
  const body = {
    pinataContent: page,
    pinataMetadata: {
      name: `voicescape-${page.username}`,
    },
  };

  let res;
  try {
    res = await fetch("https://api.pinata.cloud/pinning/pinJSONToIPFS", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Pinata upload failed (network error): ${err.message}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Pinata upload failed (HTTP ${res.status}): ${text.slice(0, 300)}`,
    );
  }

  /** @type {{ IpfsHash?: string, PinSize?: number }} */
  const data = await res.json().catch(() => ({}));
  if (!data.IpfsHash) {
    throw new Error(
      "Pinata upload succeeded but the response had no IpfsHash.",
    );
  }
  return { cid: data.IpfsHash, provider: "pinata", pinSize: data.PinSize };
}

/**
 * Publish a Voicescape page's JSON to IPFS via Pinata.
 *
 * The object is validated before any network call. Requires PINATA_JWT.
 *
 * @param {*} pageObj - The page document to publish.
 * @returns {Promise<PublishResult>} `{ cid, provider }`.
 * @throws {Error} If validation fails, PINATA_JWT is unset, or Pinata errors.
 */
export async function publishPageJson(pageObj) {
  const page = validatePageJson(pageObj);

  // Size cap: measure the actual JSON before any network call. Keeps one
  // wallet from burning the Pinata free allowance with giant pins.
  const json = JSON.stringify(page);
  const max = maxPageJsonBytes();
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > max) {
    throw new Error(
      `page JSON too large (${bytes} bytes; max ${max} bytes) — shrink the page before publishing`,
    );
  }

  const pinataJwt = process.env[ENV.PINATA_JWT];
  if (!pinataJwt) {
    // User-facing copy is set by the /api/pin route — this marker is
    // matched there to return human guidance instead of config jargon.
    // Server logs get the full detail via console.error in the route.
    throw new Error("PINATA_UNAVAILABLE");
  }

  return pinViaPinata(page, pinataJwt);
}

/**
 * Pin a raw file (e.g. the page owner's own audio upload) to IPFS via
 * Pinata's pinFileToIPFS REST endpoint.
 *
 * Verified endpoint shape (Pinata docs):
 *   POST https://api.pinata.cloud/pinning/pinFileToIPFS
 *   Headers: Authorization: Bearer <JWT> (Content-Type set by FormData)
 *   Body: multipart/form-data with a "file" field (+ optional pinataMetadata)
 *   Success: 200 + { IpfsHash, PinSize, Timestamp }
 *
 * @param {Buffer|Uint8Array} data - File bytes.
 * @param {string} filename - Original filename (sent as the multipart filename).
 * @param {string} contentType - MIME type, e.g. "audio/mpeg".
 * @param {string} jwt - Pinata JWT (from PINATA_JWT).
 * @returns {Promise<PublishResult>}
 * @throws {Error} On non-2xx responses or network failure.
 */
async function pinFileViaPinata(data, filename, contentType, jwt) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([data], { type: contentType || "application/octet-stream" }),
    filename || "upload.bin",
  );
  form.append(
    "pinataMetadata",
    JSON.stringify({ name: `voicescape-${filename || "upload"}` }),
  );

  let res;
  try {
    res = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
      },
      body: form,
    });
  } catch (err) {
    throw new Error(`Pinata file upload failed (network error): ${err.message}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Pinata file upload failed (HTTP ${res.status}): ${text.slice(0, 300)}`,
    );
  }

  /** @type {{ IpfsHash?: string, PinSize?: number }} */
  const out = await res.json().catch(() => ({}));
  if (!out.IpfsHash) {
    throw new Error("Pinata file upload succeeded but the response had no IpfsHash.");
  }
  return { cid: out.IpfsHash, provider: "pinata", pinSize: out.PinSize };
}

/** Max audio upload: 25 MB. The browser checks too; the server is the authority. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/**
 * Pin a user-uploaded audio file to IPFS via Pinata.
 * Requires PINATA_JWT. Re-validates MIME + size server-side.
 *
 * @param {Buffer|Uint8Array} data - File bytes.
 * @param {string} filename - Original filename.
 * @param {string} contentType - MIME type; must start with "audio/".
 * @returns {Promise<PublishResult>} `{ cid, provider }`.
 * @throws {Error} If validation fails, PINATA_JWT is unset, or Pinata errors.
 */
export async function publishAudioFile(data, filename, contentType) {
  if (!contentType || !contentType.startsWith("audio/")) {
    throw new Error(
      `Refusing to pin non-audio upload (content-type "${contentType || "missing"}").`,
    );
  }
  if (!data || data.byteLength > MAX_AUDIO_BYTES) {
    throw new Error(
      `Audio upload too large (max ${(MAX_AUDIO_BYTES / 1024 / 1024).toFixed(0)} MB).`,
    );
  }
  const pinataJwt = process.env[ENV.PINATA_JWT];
  if (!pinataJwt) {
    throw new Error("PINATA_UNAVAILABLE");
  }
  return pinFileViaPinata(data, filename, contentType, pinataJwt);
}

/** Max Buddy-generated image: 5 MB. Keeps pins cheap and gateway-friendly. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Pin a Buddy-generated image to IPFS via Pinata.
 * Requires PINATA_JWT. Re-validates MIME + size server-side.
 *
 * @param {Buffer|Uint8Array} data - Image bytes.
 * @param {string} filename - Neutral filename (never user-controlled).
 * @param {string} contentType - MIME type; must start with "image/".
 * @returns {Promise<PublishResult>} `{ cid, provider }`.
 * @throws {Error} If validation fails, PINATA_JWT is unset, or Pinata errors.
 */
export async function publishImageFile(data, filename, contentType) {
  if (!contentType || !contentType.startsWith("image/")) {
    throw new Error(
      `Refusing to pin non-image upload (content-type "${contentType || "missing"}").`,
    );
  }
  if (!data || data.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(
      `Image too large (max ${(MAX_IMAGE_BYTES / 1024 / 1024).toFixed(0)} MB).`,
    );
  }
  const pinataJwt = process.env[ENV.PINATA_JWT];
  if (!pinataJwt) {
    throw new Error("PINATA_UNAVAILABLE");
  }
  return pinFileViaPinata(data, filename, contentType, pinataJwt);
}

/** Max marketplace digital-good upload: 10 MB. Keeps pins cheap and gateway-friendly. */
export const MAX_DIGITAL_GOOD_BYTES = 10 * 1024 * 1024;

/**
 * Pin a marketplace digital-good file to IPFS via Pinata.
 * Requires PINATA_JWT. The caller must validate the file kind (magic bytes)
 * before calling — this only enforces the size cap.
 *
 * @param {Buffer|Uint8Array} data - File bytes.
 * @param {string} filename - Neutral filename (never user-controlled).
 * @param {string} contentType - MIME type.
 * @returns {Promise<PublishResult>} `{ cid, provider }`.
 * @throws {Error} If validation fails, PINATA_JWT is unset, or Pinata errors.
 */
export async function publishDigitalGood(data, filename, contentType) {
  if (!data || data.byteLength === 0) {
    throw new Error("Refusing to pin an empty file.");
  }
  if (data.byteLength > MAX_DIGITAL_GOOD_BYTES) {
    throw new Error(
      `File too large (max ${(MAX_DIGITAL_GOOD_BYTES / 1024 / 1024).toFixed(0)} MB).`,
    );
  }
  const pinataJwt = process.env[ENV.PINATA_JWT];
  if (!pinataJwt) {
    throw new Error("PINATA_UNAVAILABLE");
  }
  return pinFileViaPinata(data, filename, contentType || "application/octet-stream", pinataJwt);
}

/** Max seller refund-promise document: 16 KB of plain text. */
export const MAX_REFUND_PROMISE_BYTES = 16 * 1024;

/**
 * Pin a seller refund-promise document (plain text) to IPFS via
 * Pinata. The document bytes are exactly what the seller digests
 * (sha256) and signs over, so the gateway URL must serve them
 * unchanged — IPFS content addressing gives that. Caller validates
 * content; this enforces type + size only.
 *
 * @param {Buffer|Uint8Array} data - UTF-8 document bytes.
 * @returns {Promise<PublishResult>} `{ cid, provider }`.
 */
export async function publishRefundPromiseDocument(data) {
  if (!data || data.byteLength === 0) {
    throw new Error("Refusing to pin an empty refund promise.");
  }
  if (data.byteLength > MAX_REFUND_PROMISE_BYTES) {
    throw new Error(
      `Refund promise too large (max ${(MAX_REFUND_PROMISE_BYTES / 1024).toFixed(0)} KB).`,
    );
  }
  const pinataJwt = process.env[ENV.PINATA_JWT];
  if (!pinataJwt) {
    throw new Error("PINATA_UNAVAILABLE");
  }
  return pinFileViaPinata(data, "refund-promise.txt", "text/plain; charset=utf-8", pinataJwt);
}

/**
 * Read a gateway response body with a hard byte cap. Prefers a streaming
 * read so an oversize body is abandoned mid-stream; falls back to text()
 * with a post-read length check for fetch implementations without a body
 * stream (test doubles). Throws when the cap is exceeded.
 *
 * @param {Response} res - The gateway response.
 * @param {string} cid - CID, for the error message.
 * @param {number} maxBytes - Hard byte cap (fetch cap = the pin cap:
 *   the server never pins a page larger than maxPageJsonBytes()).
 */
async function readCappedText(res, cid, maxBytes) {
  const declared = res.headers?.get?.("content-length");
  if (declared != null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new Error(`IPFS response too large (${n} bytes; max ${maxBytes}) for ${cid}`);
    }
  }
  const stream = res.body;
  if (stream && typeof stream.getReader === "function") {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            throw new Error(`IPFS response too large (over ${maxBytes} bytes) for ${cid}`);
          }
          chunks.push(value);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already closed — ignore */
      }
    }
    const all = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.byteLength;
    }
    return new TextDecoder().decode(all);
  }
  const text = await res.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new Error(`IPFS response too large (over ${maxBytes} bytes) for ${cid}`);
  }
  return text;
}

/**
 * Lazy load of the CID verification helper (lib/ipfs-cid.ts). Same
 * pattern as loadIpfsFetchHelper: dynamic import so this plain-JS module
 * keeps working standalone from Node scripts — if it cannot load, the
 * legacy fetch proceeds unverified (the shared-helper path always
 * verifies; the legacy path only runs when the helper cannot load).
 */
let ipfsCidHelperPromise = null;
function loadIpfsCidHelper() {
  if (!ipfsCidHelperPromise) {
    ipfsCidHelperPromise = import("../ipfs-cid").catch(() => null);
  }
  return ipfsCidHelperPromise;
}

/** Per-fetch timeout for the legacy path: a stalled gateway must never
 * hang the caller (audit G4 — this path previously had NO timeout at
 * all). Matches the shared helper's 15 s per-gateway timeout. */
const LEGACY_FETCH_TIMEOUT_MS = 15_000;

/**
 * Lazy load of the shared server-side multi-gateway IPFS helper
 * (lib/server/ipfs-fetch.ts). Dynamic import so this plain-JS module
 * keeps working standalone from Node scripts (where a .ts import cannot
 * resolve): if the helper cannot load, the caller falls back to the
 * legacy single-gateway fetch below. Under Next.js / Vitest the helper
 * always loads.
 */
let ipfsFetchHelperPromise = null;
function loadIpfsFetchHelper() {
  if (!ipfsFetchHelperPromise) {
    ipfsFetchHelperPromise = import("./ipfs-fetch").catch(() => null);
  }
  return ipfsFetchHelperPromise;
}

/**
 * Fetch a published page JSON from IPFS, trying gateways in order until
 * one serves valid JSON under the byte cap (shared helper in
 * lib/server/ipfs-fetch.ts — the same gateway list the client
 * page-render path and the directory builder use). The optional
 * `gateway` host is tried FIRST, then the standard gateways, so a
 * configured `IPFS_GATEWAY` keeps its precedence without being a
 * single point of failure.
 *
 * @param {string} cid - The IPFS CID of the page document.
 * @param {string} [gateway] - Gateway host (e.g. "gateway.pinata.cloud").
 *   Defaults to the IPFS_GATEWAY env var, then pinata.
 * @returns {Promise<VoicescapePage>} The parsed page document.
 * @throws {Error} On malformed CID, when every gateway fails, or on
 *   invalid JSON.
 */
export async function fetchPageJson(cid, gateway) {
  if (!looksLikeCid(cid)) {
    throw new Error(
      "Invalid CID: expected a non-empty base58/base32 string without slashes or spaces.",
    );
  }
  const helper = await loadIpfsFetchHelper();
  if (helper && typeof helper.fetchPageJsonFromIpfs === "function") {
    const host = gateway || process.env[ENV.IPFS_GATEWAY] || DEFAULT_GATEWAY;
    const { data } = await helper.fetchPageJsonFromIpfs(cid, {
      maxBytes: maxPageJsonBytes(),
      firstGateway: `https://${host}/ipfs/`,
    });
    return /** @type {VoicescapePage} */ (data);
  }
  return fetchPageJsonLegacy(cid, gateway);
}

/**
 * Legacy single-gateway fetch, used only when the shared helper cannot
 * load (standalone Node use of this module). Same behavior as before:
 * one gateway, byte cap from maxPageJsonBytes() — plus the Dec 9 2026
 * fixes: a 15 s timeout (audit G4 — this path previously had NO timeout
 * at all, so a stalled gateway hung the caller forever) and best-effort
 * CID verification when the ipfs-cid helper loads (a mismatch throws;
 * when the helper cannot load, the fetch proceeds unverified, as before).
 * Exported for tests and standalone use.
 */
export async function fetchPageJsonLegacy(cid, gateway) {
  const host = gateway || process.env[ENV.IPFS_GATEWAY] || DEFAULT_GATEWAY;
  const url = `https://${host}/ipfs/${cid}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LEGACY_FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(
        `Failed to fetch CID ${cid} from ${host}: timed out after ${LEGACY_FETCH_TIMEOUT_MS / 1000}s`,
      );
    }
    throw new Error(`Failed to fetch CID ${cid} from ${host}: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(
      `Failed to fetch CID ${cid} from ${host}: HTTP ${res.status} ${res.statusText}`,
    );
  }

  const text = await readCappedText(res, cid, maxPageJsonBytes());
  // Best-effort CID verification (audit M10/G1): the served bytes must
  // re-derive to the requested CID. A mismatch is a hard failure — the
  // bytes must never be served as this CID's page.
  const cidHelper = await loadIpfsCidHelper();
  if (cidHelper && typeof cidHelper.verifyCidBytes === "function") {
    const check = await cidHelper.verifyCidBytes(cid, new TextEncoder().encode(text));
    if (check.status === "mismatch") {
      throw new Error(
        `Failed to fetch CID ${cid} from ${host}: gateway served bytes that do not match the CID (bytes re-derive to ${check.actual})`,
      );
    }
  }
  try {
    return /** @type {VoicescapePage} */ (JSON.parse(text));
  } catch {
    throw new Error(
      `Failed to parse JSON for CID ${cid} from ${host}: response was not valid JSON.`,
    );
  }
}
