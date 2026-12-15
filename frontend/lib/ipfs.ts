/**
 * IPFS helpers (browser-safe).
 *
 * Pinning goes through the server-side /api/pin route (which holds the
 * Pinata JWT) — the key never reaches the browser. Fetching reads straight
 * from a public gateway.
 */
import { getAuthHeaders } from "./auth-client";
import { verifyCidBytes } from "./ipfs-cid";

/** Pinata serves our pages while the other public gateways fail cold
 * reads — it is always tried first (audit G2, Dec 9 2026). */
export const PINATA_GATEWAY = "https://gateway.pinata.cloud/ipfs/";

function getGateway(): string {
  const gw = process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? "https://ipfs.io/ipfs/";
  return gw.endsWith("/") ? gw : `${gw}/`;
}

/**
 * Gateway URL prefixes (each ending in "/"), in try order — the client
 * twin of `ipfsGateways()` in `lib/server/ipfs-fetch.ts` (keep the two
 * in sync). Pinata first (measured Dec 9: ipfs.io 403s, cloudflare
 * fails, pinata serves in ~5–6 s), then the configured gateway, then
 * cloudflare. Duplicates are removed.
 */
export function ipfsGatewayPrefixes(): string[] {
  const list = [PINATA_GATEWAY, getGateway(), "https://cloudflare-ipfs.com/ipfs/"];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const g of list) {
    const gw = g.endsWith("/") ? g : `${g}/`;
    if (seen.has(gw)) continue;
    seen.add(gw);
    out.push(gw);
  }
  return out;
}

/**
 * Pin page JSON to IPFS via the /api/pin server route.
 * Returns the resulting CID. Aborts after 60s so a stalled pin surfaces
 * as a clear error instead of hanging the publish flow forever.
 */
export async function pinPageJson(pageJson: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch("/api/pin", {
      method: "POST",
      headers: { "content-type": "application/json", ...getAuthHeaders() },
      body: pageJson,
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("Pinning timed out after 60 seconds — check your connection and try again.");
    }
    throw new Error(`Pinning failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as { cid?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Pinning failed (HTTP ${res.status}).`);
  }
  if (!data.cid) {
    throw new Error("Pinning succeeded but the server returned no CID.");
  }
  return data.cid;
}

/**
 * Pin a seller refund-promise document (plain text) via /api/pin.
 * Returns the https gateway URL serving exactly those bytes — the URL
 * the signed declaration carries. Requires a signed-in session (same
 * auth headers as page pins).
 */
export async function pinRefundPromiseDocument(
  documentText: string,
): Promise<{ cid: string; url: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch("/api/pin", {
      method: "POST",
      headers: { "content-type": "application/json", ...getAuthHeaders() },
      body: JSON.stringify({ kind: "refund-promise", document: documentText }),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("Pinning timed out after 60 seconds — check your connection and try again.");
    }
    throw new Error(`Pinning failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as {
    cid?: string;
    url?: string;
    error?: string;
  };
  if (!res.ok) throw new Error(data.error ?? `Pinning failed (HTTP ${res.status}).`);
  if (!data.cid || !data.url) throw new Error("Pinning succeeded but the server returned no URL.");
  return { cid: data.cid, url: data.url };
}

/**
 * Fetch page JSON from IPFS by hash/CID.
 *
 * Per-gateway timeout: a stalled gateway must never hang the page forever.
 * Without this, a gateway that accepts the connection and then stalls leaves
 * /<username> stuck on "Resolving … on-chain" with no error (seen on /forge
 * in production 2026-09-16). A timed-out gateway is skipped like any other
 * failure; if all gateways fail, the caller gets a real error to show.
 */
const IPFS_GATEWAY_TIMEOUT_MS = 10_000;
/** Hedged race stagger (Jan chaos fix): next gateway starts if the
 * previous has not answered in 1.5 s — worst case ~13 s, not 3×15 s
 * sequential. First valid (CID-checked) answer wins; losers abort. */
const IPFS_HEDGE_MS = 1_500;

/**
 * Max page-JSON body we will read from a gateway: 1 MB. The server never
 * pins a page larger than this (lib/server/publish.js
 * DEFAULT_MAX_PAGE_JSON_BYTES), so a gateway serving more than 1 MB of
 * "page JSON" is bogus or abused — and reading it unbounded (res.text())
 * lets one bad gateway pin the tab's memory. The server twin of this cap
 * lives in lib/server/publish.js (fetchPageJson, via maxPageJsonBytes())
 * — keep them in sync.
 */
export const MAX_PAGE_JSON_BYTES = 1 * 1024 * 1024;

/**
 * Read a gateway response body with a hard byte cap. Prefers a streaming
 * read so an oversize body is abandoned mid-stream; falls back to text()
 * with a post-read length check for fetch implementations without a body
 * stream (test doubles). Throws when the cap is exceeded.
 */
async function readCappedText(res: Response, ipfsHash: string): Promise<string> {
  const declared = res.headers?.get?.("content-length");
  if (declared != null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > MAX_PAGE_JSON_BYTES) {
      throw new Error(
        `IPFS response too large (${n} bytes; max ${MAX_PAGE_JSON_BYTES}) for ${ipfsHash}`,
      );
    }
  }
  const stream = (res as Response & { body?: ReadableStream<Uint8Array> | null }).body;
  if (stream && typeof stream.getReader === "function") {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_PAGE_JSON_BYTES) {
            throw new Error(
              `IPFS response too large (over ${MAX_PAGE_JSON_BYTES} bytes) for ${ipfsHash}`,
            );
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
  if (new TextEncoder().encode(text).length > MAX_PAGE_JSON_BYTES) {
    throw new Error(
      `IPFS response too large (over ${MAX_PAGE_JSON_BYTES} bytes) for ${ipfsHash}`,
    );
  }
  return text;
}

async function tryGateway(gw: string, ipfsHash: string, ctrl: AbortController): Promise<string> {
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, IPFS_GATEWAY_TIMEOUT_MS);
  try {
    const res = await fetch(`${gw}${ipfsHash}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`IPFS fetch failed (${res.status}) for ${ipfsHash}`);
    const text = await readCappedText(res, ipfsHash);
    if (!text.trim()) throw new Error(`IPFS gateway returned an empty body for ${ipfsHash}`);
    if (text.trimStart().startsWith("<")) throw new Error(`IPFS gateway returned HTML for ${ipfsHash}`);
    const check = await verifyCidBytes(ipfsHash, new TextEncoder().encode(text));
    if (check.status === "mismatch") {
      throw new Error(`IPFS gateway served bytes that do not match CID ${ipfsHash} (bytes re-derive to ${check.actual})`);
    }
    return text;
  } catch (e) {
    if (timedOut) throw new Error(`IPFS gateway timed out after ${IPFS_GATEWAY_TIMEOUT_MS / 1000}s for ${ipfsHash}`);
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPageJson(ipfsHash: string): Promise<string> {
  const gateways = ipfsGatewayPrefixes();
  return new Promise<string>((resolve, reject) => {
    let launched = 0, failed = 0, done = false;
    let lastError: Error | null = null;
    const ctrls: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const launch = () => {
      if (done || launched >= gateways.length) return;
      const gw = gateways[launched++];
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      if (launched < gateways.length) timers.push(setTimeout(launch, IPFS_HEDGE_MS));
      tryGateway(gw, ipfsHash, ctrl).then(
        (text) => {
          if (done) return;
          done = true;
          timers.forEach(clearTimeout);
          ctrls.forEach((c) => { if (c !== ctrl) c.abort(); });
          resolve(text);
        },
        (e: Error) => {
          if (done) return;
          failed++;
          if (e.name !== "AbortError") lastError = e;
          if (failed >= gateways.length) {
            done = true;
            timers.forEach(clearTimeout);
            reject(lastError ?? new Error(`IPFS fetch failed for ${ipfsHash}`));
          } else if (launched === failed) {
            launch(); // none in flight: next gateway now, not after stagger
          }
        },
      );
    };
    launch();
  });
}

/** Max audio upload size: 25 MB (keeps pins cheap and gateway-friendly). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/**
 * Gateway URLs for an audio CID pinned to IPFS, in try order (pinata
 * first — audit G2). The renderer tries them in order on playback
 * failure, so audio no longer depends on a single gateway.
 */
export function audioGatewayUrls(cid: string): string[] {
  return ipfsGatewayPrefixes().map((gw) => `${gw}${cid}`);
}

/** Gateway URL for an audio CID pinned to IPFS (pinata first). */
export function audioGatewayUrl(cid: string): string {
  return audioGatewayUrls(cid)[0];
}

/**
 * Upload the page owner's own audio file ("upload your own music").
 * Posts multipart/form-data to /api/pin, which pins via Pinata server-side
 * (the JWT never reaches the browser). Returns the audio CID.
 *
 * Client-side guardrails: must be an audio/* file under MAX_AUDIO_BYTES.
 * The server re-validates — never trust the client alone.
 */
export async function pinAudioFile(file: Blob, filename?: string): Promise<string> {
  const type = file.type || "";
  if (!type.startsWith("audio/")) {
    throw new Error(`Not an audio file (got "${type || "unknown type"}").`);
  }
  if (file.size > MAX_AUDIO_BYTES) {
    throw new Error(
      `Audio file is too large (${(file.size / 1024 / 1024).toFixed(1)} MB; max 25 MB).`,
    );
  }
  const form = new FormData();
  const name = filename || (file instanceof File ? file.name : "upload.audio") || "upload.audio";
  form.append("file", file, name);

  const res = await fetch("/api/pin", {
    method: "POST",
    headers: { ...getAuthHeaders() },
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as { cid?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Audio upload failed (HTTP ${res.status}).`);
  }
  if (!data.cid) {
    throw new Error("Upload succeeded but the server returned no CID.");
  }
  return data.cid;
}

/** Max NFT artwork upload size: 10 MB (matches the server pin cap). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Upload NFT artwork (the builder's "Create NFT drop" flow). Same
 * server-side /api/pin path as pinAudioFile — the Pinata JWT never
 * reaches the browser. Returns the image CID for create_nft_drop.
 */
export async function pinImageFile(file: Blob, filename?: string): Promise<string> {
  const type = file.type || "";
  if (!type.startsWith("image/")) {
    throw new Error(`Not an image file (got "${type || "unknown type"}").`);
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error(
      `Image file is too large (${(file.size / 1024 / 1024).toFixed(1)} MB; max 10 MB).`,
    );
  }
  const form = new FormData();
  const name = filename || (file instanceof File ? file.name : "artwork.png") || "artwork.png";
  form.append("file", file, name);

  const res = await fetch("/api/pin", {
    method: "POST",
    headers: { ...getAuthHeaders() },
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as { cid?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Image upload failed (HTTP ${res.status}).`);
  }
  if (!data.cid) {
    throw new Error("Upload succeeded but the server returned no CID.");
  }
  return data.cid;
}
